/**
 * Tests the REAL OrdersService (pricing, state machine, cancellation/refund rules, timeouts).
 * Collaborators are mocked; the policy service is the real one reading a stub policy table.
 */
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { OrdersService } from './orders.service';
import { PolicyService } from '../policy/policy.service';

function setup(opts: { policyRows?: Array<{ key: string; value: string }>; cartSubtotal?: number } = {}) {
  const prisma: any = {
    order: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockImplementation(async ({ data }) => ({ id: 'o1', orderNumber: 'MYL-1', items: [], history: [], ...data })),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn()
    },
    orderStatusHistory: { create: jest.fn().mockResolvedValue({}) },
    restaurant: { findFirst: jest.fn().mockResolvedValue(null) },
    user: { findUnique: jest.fn() },
    policySetting: { findMany: jest.fn().mockResolvedValue(opts.policyRows || []) }
  };
  const cart = {
    getOrCreateCart: jest.fn().mockResolvedValue({
      id: 'c1',
      items: [{ menuItemId: 'm1', name: 'Dish', quantity: 1, unitPrice: 30, totalPrice: 30 }],
      subtotal: opts.cartSubtotal ?? 30,
      itemCount: 1
    })
  };
  const coupons = { validateCoupon: jest.fn() };
  const payments = {
    executeRefund: jest.fn().mockResolvedValue({ accepted: true, status: 'SUCCEEDED', amount: 0 }),
    cancelUnpaidIntent: jest.fn().mockResolvedValue(undefined),
    retryUnfinishedRefunds: jest.fn().mockResolvedValue(0),
    assertAvailable: jest.fn(),
    isSimulatedMode: jest.fn().mockReturnValue(false),
    createIntentForOrder: jest.fn()
  };
  const outbox = { emitEvent: jest.fn().mockResolvedValue({}) };
  const policy = new PolicyService(prisma);
  const service = new OrdersService(prisma, cart as any, coupons as any, payments as any, outbox as any, policy);
  return { service, prisma, cart, coupons, payments, outbox };
}

const order = (over: any = {}) => ({
  id: 'o1',
  orderNumber: 'MYL-2026-1001',
  status: 'CONFIRMED',
  total: 40,
  paymentStatus: 'SUCCEEDED',
  guestEmail: 'a@b.test',
  deliverySlot: 'Today',
  stripePaymentIntentId: 'pi_1',
  payments: [],
  items: [],
  history: [],
  refunds: [],
  ...over
});

describe('OrdersService (real service)', () => {
  describe('quoteCheckout', () => {
    it('computes tax and the delivery fee under the free-delivery threshold', async () => {
      const { service } = setup({ cartSubtotal: 30 });
      const q = await service.quoteCheckout({ sessionToken: 't', orderType: 'DELIVERY', tip: 3 });
      expect(q).toMatchObject({ subtotal: 30, tax: 2.48, deliveryFee: 4.99, tip: 3, total: 40.47, minimumMet: true });
    });

    it('waives delivery above the threshold and charges nothing for pickup', async () => {
      const big = setup({ cartSubtotal: 50 });
      expect((await big.service.quoteCheckout({ sessionToken: 't', orderType: 'DELIVERY' })).deliveryFee).toBe(0);
      const pick = setup({ cartSubtotal: 20 });
      const q = await pick.service.quoteCheckout({ sessionToken: 't', orderType: 'PICKUP' });
      expect(q.deliveryFee).toBe(0);
      expect(q.total).toBe(21.65);
    });

    it('applies a validated coupon discount before tax', async () => {
      const { service, coupons } = setup({ cartSubtotal: 50 });
      coupons.validateCoupon.mockResolvedValue({ code: 'X', discount: 5 });
      const q = await service.quoteCheckout({ sessionToken: 't', orderType: 'PICKUP', couponCode: 'X' });
      expect(q.discount).toBe(5);
      expect(q.tax).toBe(3.71);
      expect(q.total).toBe(48.71);
    });

    it('rejects an empty cart', async () => {
      const { service, cart } = setup();
      cart.getOrCreateCart.mockResolvedValue({ id: 'c', items: [], subtotal: 0, itemCount: 0 });
      await expect(service.quoteCheckout({ sessionToken: 't', orderType: 'PICKUP' })).rejects.toThrow(BadRequestException);
    });
  });

  describe('createOrder', () => {
    it('requires an email from guests (no invented contact details) and checks payments are available first', async () => {
      const { service, payments, prisma } = setup();
      await expect(
        service.createOrder({ sessionToken: 't', orderType: 'PICKUP', deliverySlot: 'Today' })
      ).rejects.toThrow(/email address is required/);
      expect(payments.assertAvailable).toHaveBeenCalled();
      expect(prisma.order.create).not.toHaveBeenCalled();
    });
  });

  describe('advanceStatus (state machine)', () => {
    it('allows the forward path and rejects skips and reversals', async () => {
      const { service, prisma } = setup();
      prisma.order.findUnique.mockResolvedValue(order({ status: 'CONFIRMED' }));
      await expect(service.advanceStatus('o1', 'ACCEPTED')).resolves.toBeDefined();
      await expect(service.advanceStatus('o1', 'READY')).rejects.toThrow(ConflictException);

      prisma.order.findUnique.mockResolvedValue(order({ status: 'READY' }));
      await expect(service.advanceStatus('o1', 'PREPARING')).rejects.toThrow(ConflictException);
      prisma.order.findUnique.mockResolvedValue(order({ status: 'COMPLETED' }));
      await expect(service.advanceStatus('o1', 'CONFIRMED')).rejects.toThrow(ConflictException);
    });

    it('404s for an unknown order', async () => {
      const { service, prisma } = setup();
      prisma.order.findUnique.mockResolvedValue(null);
      await expect(service.advanceStatus('nope', 'ACCEPTED')).rejects.toThrow(NotFoundException);
    });
  });

  describe('cancelOrder (policy-driven refunds)', () => {
    const run = async (s: ReturnType<typeof setup>, o: any, reason = 'changed my mind', opts?: any) => {
      s.prisma.order.findUnique.mockResolvedValue(o);
      s.prisma.order.findFirst.mockResolvedValue(order({ ...o, status: 'CANCELLED', items: [], history: [], payments: [], refunds: [] }));
      return s.service.cancelOrder(o.id, reason, opts);
    };

    it('refunds 100% before the kitchen accepts, through PaymentsService', async () => {
      const s = setup();
      s.payments.executeRefund.mockResolvedValue({ accepted: true, status: 'SUCCEEDED', amount: 40 });
      const res: any = await run(s, order({ status: 'CONFIRMED' }));
      expect(s.payments.executeRefund).toHaveBeenCalledWith('o1', 40, 'changed my mind');
      expect(res.refundOutcome).toMatchObject({ accepted: true });
    });

    it('refunds the configured percentage once accepted (default 50%)', async () => {
      const s = setup();
      await run(s, order({ status: 'ACCEPTED' }));
      expect(s.payments.executeRefund).toHaveBeenCalledWith('o1', 20, 'changed my mind');
    });

    it('uses the operator-configured tiers instead of fixed numbers', async () => {
      const s = setup({ policyRows: [{ key: 'refund.percent.accepted', value: '25' }, { key: 'refund.percent.beforeKitchen', value: '90' }] });
      await run(s, order({ status: 'ACCEPTED' }));
      expect(s.payments.executeRefund).toHaveBeenLastCalledWith('o1', 10, expect.any(String));
      await run(s, order({ status: 'PAID' }));
      expect(s.payments.executeRefund).toHaveBeenLastCalledWith('o1', 36, expect.any(String));
    });

    it('refuses once preparation has started and changes nothing', async () => {
      const s = setup();
      s.prisma.order.findUnique.mockResolvedValue(order({ status: 'PREPARING' }));
      await expect(s.service.cancelOrder('o1', 'too late')).rejects.toThrow(/no longer possible/);
      expect(s.prisma.order.updateMany).not.toHaveBeenCalled();
      expect(s.payments.executeRefund).not.toHaveBeenCalled();
    });

    it('refuses terminal states', async () => {
      const s = setup();
      s.prisma.order.findUnique.mockResolvedValue(order({ status: 'CANCELLED' }));
      await expect(s.service.cancelOrder('o1', 'again')).rejects.toThrow(BadRequestException);
    });

    it('loses the race cleanly: no refund when another caller already changed the status', async () => {
      const s = setup();
      s.prisma.order.updateMany.mockResolvedValue({ count: 0 });
      s.prisma.order.findUnique.mockResolvedValue(order({ status: 'CONFIRMED' }));
      await expect(s.service.cancelOrder('o1', 'x')).rejects.toThrow(ConflictException);
      expect(s.payments.executeRefund).not.toHaveBeenCalled();
    });

    it('an unpaid order moves no money and its payment intent is cancelled', async () => {
      const s = setup();
      await run(s, order({ status: 'PENDING_PAYMENT', paymentStatus: 'REQUIRES_PAYMENT_METHOD' }));
      expect(s.payments.executeRefund).not.toHaveBeenCalled();
      expect(s.payments.cancelUnpaidIntent).toHaveBeenCalledWith(expect.objectContaining({ stripePaymentIntentId: 'pi_1' }));
    });

    it('passes a failed refund through honestly', async () => {
      const s = setup();
      s.payments.executeRefund.mockResolvedValue({ accepted: false, status: 'FAILED', amount: 40, error: 'x' });
      const res: any = await run(s, order({ status: 'CONFIRMED' }));
      expect(res.refundOutcome.accepted).toBe(false);
    });
  });

  describe('resolveDeliverySlot & rescheduleOrder', () => {
    it('resolves relative slot requests ("next slot", "next available slot") to concrete delivery windows', () => {
      expect(OrdersService.resolveDeliverySlot('next slot', 'Today, 12:30 PM - 1:30 PM')).toBe('Today, 6:00 PM - 7:00 PM');
      expect(OrdersService.resolveDeliverySlot('Next available slot', 'Today, 6:00 PM - 7:00 PM')).toBe('Tomorrow, 12:30 PM - 1:30 PM');
      expect(OrdersService.resolveDeliverySlot('next available slot', 'Tomorrow, 12:30 PM - 1:30 PM')).toBe('Tomorrow, 6:00 PM - 7:00 PM');
      expect(OrdersService.resolveDeliverySlot('next slot', 'Next available slot')).toBe('Tomorrow, 12:30 PM - 1:30 PM');
      expect(OrdersService.resolveDeliverySlot('tomorrow evening', 'Today, 6:00 PM - 7:00 PM')).toBe('Tomorrow, 6:00 PM - 7:00 PM');
      expect(OrdersService.resolveDeliverySlot('Friday, 7:00 PM - 8:00 PM')).toBe('Friday, 7:00 PM - 8:00 PM');
      expect(() => OrdersService.resolveDeliverySlot('sometime soon')).toThrow(BadRequestException);
    });

    it('stores the resolved concrete delivery window when rescheduling an eligible order', async () => {
      const s = setup();
      s.prisma.order.findUnique.mockResolvedValue(order({ status: 'PENDING_PAYMENT', deliverySlot: 'Today, 6:00 PM - 7:00 PM' }));
      await s.service.rescheduleOrder('o1', 'Next available slot', 'Customer asked for next slot');
      expect(s.prisma.order.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'o1' },
          data: { deliverySlot: 'Tomorrow, 12:30 PM - 1:30 PM' }
        })
      );
    });
  });

  describe('checkKitchenTimeouts', () => {
    it('auto-cancels stale CONFIRMED orders with a forced full refund and retries unfinished refunds', async () => {
      const s = setup();
      s.prisma.order.findMany.mockResolvedValue([order({ id: 'o9', status: 'CONFIRMED' })]);
      const spy = jest.spyOn(s.service, 'cancelOrder').mockResolvedValue({} as any);
      const res = await s.service.checkKitchenTimeouts();
      expect(res.timedOutCount).toBe(1);
      expect(s.payments.retryUnfinishedRefunds).toHaveBeenCalled();
      expect(spy).toHaveBeenCalledWith('o9', expect.stringContaining('SLA timeout'), { forceFullRefund: true, createdBy: 'SYSTEM' });
    });
  });
});
