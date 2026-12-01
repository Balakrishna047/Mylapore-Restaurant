/**
 * Tests the REAL PaymentsService + StripeAdapter against an in-memory database, with Stripe's network
 * calls stubbed. Focus: money only moves / is claimed when Stripe accepts it.
 */
import { ServiceUnavailableException } from '@nestjs/common';
import { PaymentsService } from './payments.service';
import { StripeAdapter } from './stripe.adapter';
import { createFakePrisma } from '../../test/support/fake-prisma';

async function setup(opts: { key?: string } = {}) {
  const saved = { ...process.env };
  process.env.STRIPE_SECRET_KEY = opts.key ?? 'sk_test_unit_dummy';
  const adapter = new StripeAdapter();
  const prisma = createFakePrisma();
  const outbox: any = { emitEvent: jest.fn().mockResolvedValue({}) };
  const service = new PaymentsService(prisma as any, adapter, outbox);
  const order = await prisma.order.create({
    data: { orderNumber: 'MYL-1', subtotal: 20, total: 21.65, status: 'PENDING_PAYMENT', deliverySlot: 'Today', guestEmail: 'a@b.test' }
  });
  const payment = await prisma.payment.create({
    data: { orderId: order.id, stripePaymentIntentId: 'pi_real_1', amount: 21.65, currency: 'USD', status: 'REQUIRES_PAYMENT_METHOD' }
  });
  await prisma.order.update({ where: { id: order.id }, data: { stripePaymentIntentId: 'pi_real_1' } });
  return { prisma, adapter, service, order, payment, outbox, restore: () => (process.env = saved) };
}

describe('PaymentsService (real service)', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  describe('confirmOrderPayment', () => {
    it('confirms a pending order exactly once', async () => {
      const t = await setup();
      await t.service.confirmOrderPayment('pi_real_1', 'evt_1', { amountReceivedCents: 2165, currency: 'usd' });
      await t.service.confirmOrderPayment('pi_real_1', 'evt_1', { amountReceivedCents: 2165, currency: 'usd' });
      const o = await t.prisma.order.findUnique({ where: { id: t.order.id }, include: { history: true } });
      expect(o.status).toBe('CONFIRMED');
      expect(o.paymentStatus).toBe('SUCCEEDED');
      expect(o.history.filter((h: any) => h.status === 'CONFIRMED')).toHaveLength(1);
    });

    it('does not confirm when amount or currency differ from our record', async () => {
      const t = await setup();
      await t.service.confirmOrderPayment('pi_real_1', 'e', { amountReceivedCents: 100, currency: 'usd' });
      await t.service.confirmOrderPayment('pi_real_1', 'e', { amountReceivedCents: 2165, currency: 'eur' });
      expect((await t.prisma.order.findUnique({ where: { id: t.order.id } })).status).toBe('PENDING_PAYMENT');
    });

    it('refunds in full when the money arrives after the order was cancelled', async () => {
      const t = await setup();
      await t.prisma.order.update({ where: { id: t.order.id }, data: { status: 'CANCELLED' } });
      const refund = jest.spyOn(t.adapter, 'processRefund').mockResolvedValue({ refundId: 're_late', status: 'succeeded', simulated: false });
      await t.service.confirmOrderPayment('pi_real_1', 'e', { amountReceivedCents: 2165, currency: 'usd' });
      expect(refund).toHaveBeenCalledWith(expect.objectContaining({ paymentIntentId: 'pi_real_1', amountInCents: 2165 }));
      const o = await t.prisma.order.findUnique({ where: { id: t.order.id } });
      expect(o.status).toBe('REFUNDED');
    });
  });

  describe('executeRefund', () => {
    const paid = async () => {
      const t = await setup();
      await t.service.confirmOrderPayment('pi_real_1', 'e', { amountReceivedCents: 2165, currency: 'usd' });
      return t;
    };

    it('calls Stripe with an idempotency key and records a SUCCEEDED Refund row', async () => {
      const t = await paid();
      const stripe = jest.spyOn(t.adapter, 'processRefund').mockResolvedValue({ refundId: 're_1', status: 'succeeded', simulated: false });
      const out = await t.service.executeRefund(t.order.id, 21.65, 'because');
      expect(out).toMatchObject({ accepted: true, status: 'SUCCEEDED', amount: 21.65, refundId: 're_1' });
      expect(stripe).toHaveBeenCalledWith(expect.objectContaining({ paymentIntentId: 'pi_real_1', amountInCents: 2165, idempotencyKey: expect.stringMatching(/^refund-/) }));
      const o = await t.prisma.order.findUnique({ where: { id: t.order.id }, include: { refunds: true } });
      expect(o.refunds).toHaveLength(1);
      expect(o.refunds[0]).toMatchObject({ status: 'SUCCEEDED', stripeRefundId: 're_1' });
    });

    it('records FAILED (never SUCCEEDED) when Stripe rejects the refund', async () => {
      const t = await paid();
      jest.spyOn(t.adapter, 'processRefund').mockRejectedValue(new Error('card_declined'));
      const out = await t.service.executeRefund(t.order.id, 21.65, 'because');
      expect(out).toMatchObject({ accepted: false, status: 'FAILED' });
      const o = await t.prisma.order.findUnique({ where: { id: t.order.id }, include: { refunds: true } });
      expect(o.refunds[0].status).toBe('FAILED');
      expect(o.paymentStatus).toBe('REFUND_PENDING');
    });

    it('a partial refund leaves the order partially refunded; refunds never exceed what was paid', async () => {
      const t = await paid();
      jest.spyOn(t.adapter, 'processRefund').mockResolvedValue({ refundId: 're_p', status: 'succeeded', simulated: false });
      await t.service.executeRefund(t.order.id, 10, 'half');
      expect((await t.prisma.order.findUnique({ where: { id: t.order.id } })).paymentStatus).toBe('PARTIALLY_REFUNDED');
      const second = await t.service.executeRefund(t.order.id, 100, 'too much');
      expect(second.amount).toBe(11.65);
      expect((await t.service.executeRefund(t.order.id, 5, 'nothing left')).status).toBe('NONE');
    });

    it('retryUnfinishedRefunds completes failed refunds later', async () => {
      const t = await paid();
      jest.spyOn(t.adapter, 'processRefund').mockRejectedValueOnce(new Error('down'));
      await t.service.executeRefund(t.order.id, 21.65, 'because');
      // make the failed row old enough for the sweep
      t.prisma.__tables.refund[0].createdAt = new Date(Date.now() - 10 * 60 * 1000);
      jest.spyOn(t.adapter, 'processRefund').mockResolvedValue({ refundId: 're_retry', status: 'succeeded', simulated: false });
      expect(await t.service.retryUnfinishedRefunds()).toBe(1);
      expect((await t.prisma.order.findUnique({ where: { id: t.order.id } })).paymentStatus).toBe('REFUNDED');
    });

    it('returns NONE when nothing was paid', async () => {
      const t = await setup();
      expect((await t.service.executeRefund(t.order.id, 5, 'x')).status).toBe('NONE');
    });
  });

  describe('StripeAdapter modes', () => {
    it('is simulated only when no key is set; a configured key is always real', () => {
      process.env.STRIPE_SECRET_KEY = '';
      expect(new StripeAdapter().isSimulated()).toBe(true);
      process.env.STRIPE_SECRET_KEY = 'sk_test_mock_anything';
      expect(new StripeAdapter().isSimulated()).toBe(false); // no more "mock" key special case
    });

    it('refuses demo checkout in production unless PAYMENTS_DEMO_MODE=true', async () => {
      process.env.STRIPE_SECRET_KEY = '';
      process.env.NODE_ENV = 'production';
      delete process.env.PAYMENTS_DEMO_MODE;
      const adapter = new StripeAdapter();
      await expect(adapter.createPaymentIntent({ amountInCents: 100, orderNumber: 'x' })).rejects.toThrow(ServiceUnavailableException);
      process.env.PAYMENTS_DEMO_MODE = 'true';
      expect((await adapter.createPaymentIntent({ amountInCents: 100, orderNumber: 'x' })).paymentIntentId).toMatch(/^pi_sim_/);
    });

    it('never moves money for pi_sim_* intents and never confirms real intents without Stripe', async () => {
      process.env.STRIPE_SECRET_KEY = '';
      const adapter = new StripeAdapter();
      expect((await adapter.processRefund({ paymentIntentId: 'pi_sim_1_2', amountInCents: 1 })).simulated).toBe(true);
      await expect(adapter.processRefund({ paymentIntentId: 'pi_real', amountInCents: 1 })).rejects.toThrow(/not configured/);
    });
  });
});
