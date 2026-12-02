import { BadRequestException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { AgentService } from './agent.service';
import { PolicyService } from '../policy/policy.service';

describe('Agentforce Action Gateway & Restricted Actions', () => {
  let agentService: AgentService;
  let mockPrisma: any;
  let mockOrdersService: any;
  let mockSupportService: any;
  let store: Map<string, any>;
  const EMAIL = 'customer@example.com';

  const confirmedOrder = (over: any = {}) => ({
    id: 'order-101',
    orderNumber: 'MYL-2026-1001',
    status: 'CONFIRMED',
    paymentStatus: 'SUCCEEDED',
    guestEmail: EMAIL,
    total: 40.0,
    updatedAt: new Date(),
    deliverySlot: 'Today',
    items: [{ quantity: 2 }],
    history: [],
    ...over
  });

  beforeEach(() => {
    store = new Map();
    mockPrisma = {
      menuItem: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'item-1', name: 'Potato Kara Kari', description: 'Crispy roasted potato curry', image: '/i.jpg', basePrice: 8.99, isAvailable: true, dietaryTags: JSON.stringify(['VEGETARIAN', 'VEGAN']), spiceLevel: 'MEDIUM', category: { name: 'Curries' } },
          { id: 'item-2', name: 'Potato Masala', description: 'Dairy based', image: '/i2.jpg', basePrice: 7.5, isAvailable: true, dietaryTags: JSON.stringify(['VEGETARIAN']), spiceLevel: 'MILD', category: { name: 'Curries' } }
        ]),
        findUnique: jest.fn().mockResolvedValue({
          id: 'item-1', name: 'Potato Kara Kari', description: 'x', image: '/i.jpg', basePrice: 8.99, isAvailable: true,
          dietaryTags: '[]', allergens: '[]', spiceLevel: 'MEDIUM', nutritionServing: '1', reheatingInstructions: 'r',
          category: { name: 'Curries' }, variants: []
        })
      },
      order: { findFirst: jest.fn() },
      policySetting: { findMany: jest.fn().mockResolvedValue([]) },
      idempotencyRecord: {
        findUnique: jest.fn().mockImplementation(async ({ where }) => store.get(where.key) || null),
        create: jest.fn().mockImplementation(async ({ data }) => {
          store.set(data.key, data);
          return data;
        }),
        deleteMany: jest.fn().mockImplementation(async ({ where }) => {
          store.delete(where.key);
          return { count: 1 };
        })
      },
      menuCategory: { findMany: jest.fn().mockResolvedValue([]) }
    };
    mockOrdersService = {
      cancelOrder: jest.fn().mockResolvedValue({ status: 'CANCELLED', refundOutcome: { accepted: true, status: 'SUCCEEDED', amount: 40 } })
    };
    mockSupportService = {
      createSupportTicket: jest.fn().mockResolvedValue({ id: 'ticket-123', salesforceCaseId: null })
    };
    agentService = new AgentService(mockPrisma, mockOrdersService, mockSupportService, { emitEvent: jest.fn() } as any, new PolicyService(mockPrisma));
  });

  describe('Menu', () => {
    it('filters by dietary tag BEFORE applying the limit and returns minor-unit prices', async () => {
      const result = await agentService.searchMenu({ query: 'Potato', dietaryTags: ['vegan'], limit: 1 });
      expect(result.items).toHaveLength(1);
      expect(result.items[0].name).toBe('Potato Kara Kari');
      expect(result.items[0].price).toEqual({ amountMinor: 899, currency: 'USD' });
    });

    it('item details say "not reviewed" for an empty allergen list, never "allergen-free"', async () => {
      const d: any = await agentService.getMenuItemDetails('item-1');
      expect(d.allergensReviewed).toBe(false);
      expect(d.allergenNotice).toMatch(/not been reviewed/i);
      expect(d.allergenNotice).toMatch(/do not treat it as allergen-free/i);
      expect(d.allergens).toEqual([]);
    });
  });

  describe('Order actions are scoped to the customer email', () => {
    it('requires an email, and 404s on a mismatch (status)', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(confirmedOrder());
      await expect(agentService.getOrderStatus('MYL-2026-1001')).rejects.toThrow(BadRequestException);
      await expect(agentService.getOrderStatus('MYL-2026-1001', 'not-an-email')).rejects.toThrow(BadRequestException);
      await expect(agentService.getOrderStatus('MYL-2026-1001', 'other@example.com')).rejects.toThrow(NotFoundException);
      const ok = await agentService.getOrderStatus('MYL-2026-1001', ' Customer@Example.com ');
      expect(ok.orderNumber).toBe('MYL-2026-1001');
      expect(ok.itemCount).toBe(2);
    });

    it('a missing order is indistinguishable from a mismatch', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(null);
      await expect(agentService.getOrderStatus('nope', EMAIL)).rejects.toThrow(NotFoundException);
    });
  });

  describe('Cancellation preview & confirmation', () => {
    it('previews 100% for CONFIRMED, stored in the database', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(confirmedOrder());
      const p = await agentService.previewCancellation('order-101', EMAIL);
      expect(p).toMatchObject({ eligible: true, refundPercentage: 100, refundAmount: 40 });
      expect(store.has(`agent-cancel-preview:${p.previewId}`)).toBe(true);
    });

    it('previews no refund when nothing was paid', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(confirmedOrder({ status: 'PENDING_PAYMENT', paymentStatus: 'REQUIRES_PAYMENT_METHOD' }));
      const p = await agentService.previewCancellation('order-101', EMAIL);
      expect(p.refundAmount).toBe(0);
      expect(p.explanation).toMatch(/nothing to refund/);
    });

    it('is ineligible once preparation started', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(confirmedOrder({ status: 'PREPARING' }));
      const p = await agentService.previewCancellation('order-101', EMAIL);
      expect(p.eligible).toBe(false);
    });

    it('cancels with a valid preview and reports the refund only because it was accepted', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(confirmedOrder());
      const p = await agentService.previewCancellation('order-101', EMAIL);
      const res: any = await agentService.submitCancellation('order-101', { previewId: p.previewId, confirmation: true, reasonCode: 'CONFLICT', customerEmail: EMAIL });
      expect(mockOrdersService.cancelOrder).toHaveBeenCalledWith('order-101', 'CONFLICT', { createdBy: 'AGENTFORCE' });
      expect(res).toMatchObject({ success: true, status: 'CANCELLED', refundStatus: 'REFUNDED', refundAmount: 40 });
      // replay with the same preview is idempotent and does not cancel twice
      await agentService.submitCancellation('order-101', { previewId: p.previewId, confirmation: true, customerEmail: EMAIL });
      expect(mockOrdersService.cancelOrder).toHaveBeenCalledTimes(1);
    });

    it('does not claim a refund when the payment provider did not accept it', async () => {
      mockOrdersService.cancelOrder.mockResolvedValue({ refundOutcome: { accepted: false, status: 'FAILED', amount: 40 } });
      mockPrisma.order.findFirst.mockResolvedValue(confirmedOrder());
      const p = await agentService.previewCancellation('order-101', EMAIL);
      const res: any = await agentService.submitCancellation('order-101', { previewId: p.previewId, confirmation: true, customerEmail: EMAIL });
      expect(res.refundStatus).toBe('REFUND_PENDING');
      expect(res.refundAmount).toBe(0);
      expect(res.message).toMatch(/no refund has been issued/i);
    });

    it('rejects a wrong email, a missing confirmation, and a preview for another order', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(confirmedOrder());
      const p = await agentService.previewCancellation('order-101', EMAIL);
      await expect(agentService.submitCancellation('order-101', { previewId: p.previewId, confirmation: true, customerEmail: 'x@y.com' })).rejects.toThrow(NotFoundException);
      await expect(agentService.submitCancellation('order-101', { previewId: p.previewId, confirmation: false, customerEmail: EMAIL })).rejects.toThrow('Confirmation boolean must be explicitly true');
      mockPrisma.order.findFirst.mockResolvedValue(confirmedOrder({ id: 'order-202', orderNumber: 'MYL-2026-1002' }));
      await expect(agentService.submitCancellation('order-202', { previewId: p.previewId, confirmation: true, customerEmail: EMAIL })).rejects.toThrow(/expired or is invalid/);
      expect(mockOrdersService.cancelOrder).not.toHaveBeenCalled();
    });
  });

  describe('Support cases', () => {
    const valid = { category: 'MISSING_ITEM', summary: 'Rasam was missing from the package.', customerEmail: EMAIL, customerName: 'Ananya S.' };

    it('validates input', async () => {
      await expect(agentService.createSupportCase({ ...valid, summary: 'short' })).rejects.toThrow(BadRequestException);
      await expect(agentService.createSupportCase({ ...valid, category: '' })).rejects.toThrow(BadRequestException);
      await expect(agentService.createSupportCase({ ...valid, category: '<b>x</b>' })).rejects.toThrow(BadRequestException);
      await expect(agentService.createSupportCase({ ...valid, customerEmail: undefined })).rejects.toThrow(BadRequestException);
      await expect(agentService.createSupportCase({ ...valid, preferredContactChannel: 'FAX' })).rejects.toThrow(BadRequestException);
      expect(mockSupportService.createSupportTicket).not.toHaveBeenCalled();
    });

    it('never fabricates a case number and does not default the customer email', async () => {
      const res = await agentService.createSupportCase(valid);
      expect(res.caseNumber).toBeNull();
      expect(res.syncedToServiceCloud).toBe(false);
      expect(res.ticketReference).toBe('ticket-123');
      expect(mockSupportService.createSupportTicket).toHaveBeenCalledWith(expect.objectContaining({ customerEmail: EMAIL }));
    });

    it('passes through a real Service Cloud id only when one exists', async () => {
      mockSupportService.createSupportTicket.mockResolvedValue({ id: 't2', salesforceCaseId: '500REAL' });
      const res = await agentService.createSupportCase(valid);
      expect(res).toMatchObject({ caseNumber: '500REAL', syncedToServiceCloud: true });
    });

    it('only links an order that belongs to the same email', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(confirmedOrder({ guestEmail: 'someone-else@example.com' }));
      await expect(agentService.createSupportCase({ ...valid, orderId: 'order-101' })).rejects.toThrow(NotFoundException);
    });
  });

  describe('Turn-bound Cart and Authenticated Order Lifecycle (v15)', () => {
    const authTurn = {
      turnId: 'turn-1',
      sessionId: 'sess-1',
      userId: 'user-1',
      customerEmail: EMAIL,
      customerName: 'Ananya',
      cartToken: null
    };
    const guestTurn = {
      turnId: 'turn-2',
      sessionId: 'sess-2',
      userId: null,
      customerEmail: null,
      customerName: null,
      cartToken: 'guest_00000000-0000-0000-0000-000000000000'
    };

    it('adds menu items to cart and returns updated subtotal and /checkout URL', async () => {
      mockPrisma.menuItem.findFirst = jest.fn().mockResolvedValue({
        id: 'item-lassi',
        name: 'Mango Lassi',
        basePrice: 6.49,
        isAvailable: true
      });
      const cartMock: any = {
        addItem: jest.fn().mockResolvedValue({
          itemCount: 2,
          subtotal: 12.98,
          items: [{ id: 'ci-1', menuItemId: 'item-lassi', name: 'Mango Lassi', quantity: 2, unitPrice: 6.49, lineTotal: 12.98 }]
        })
      };
      const svc = new AgentService(mockPrisma, mockOrdersService, mockSupportService, { emitEvent: jest.fn() } as any, new PolicyService(mockPrisma), cartMock);
      const res = await svc.addItemToCart(authTurn, { itemName: 'Mango Lassi', quantity: 2 });

      expect(res.success).toBe(true);
      expect(res.itemCount).toBe(2);
      expect(res.subtotal).toBe(12.98);
      expect(res.checkoutUrl).toBe('/checkout');
      expect(cartMock.addItem).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1', menuItemId: 'item-lassi', quantity: 2 }));
    });

    it('fails closed on active orders, reschedule, and cancel when guest or missing turn token', async () => {
      await expect(agentService.getActiveOrdersForTurn(undefined)).rejects.toThrow(UnauthorizedException);
      await expect(agentService.getActiveOrdersForTurn(guestTurn)).rejects.toThrow(UnauthorizedException);
      await expect(agentService.rescheduleOrderForTurn(guestTurn, 'MYL-2026-1001', { newDeliverySlot: 'Tomorrow 6 PM' })).rejects.toThrow(UnauthorizedException);
      await expect(agentService.cancelOrderForTurn(guestTurn, 'MYL-2026-1001', { confirmation: true })).rejects.toThrow(UnauthorizedException);
    });

    it('lists active orders, reschedules, and enforces confirmation + policy tiers on cancel for authenticated users', async () => {
      mockPrisma.order.findMany = jest.fn().mockResolvedValue([
        confirmedOrder({ userId: 'user-1', status: 'CONFIRMED', items: [{ name: 'Mango Lassi', quantity: 2, unitPrice: 6.49 }] })
      ]);
      const active = await agentService.getActiveOrdersForTurn(authTurn);
      expect(active.orders).toHaveLength(1);
      expect(active.orders[0]).toMatchObject({ orderNumber: 'MYL-2026-1001', status: 'CONFIRMED', refundPercentage: 100, canCancel: true });

      mockOrdersService.rescheduleOrder = jest.fn().mockResolvedValue({ id: 'order-101', orderNumber: 'MYL-2026-1001', status: 'CONFIRMED', deliverySlot: 'Tomorrow 5 PM' });
      mockPrisma.order.findFirst.mockResolvedValue(confirmedOrder({ userId: 'user-1' }));
      const resched = await agentService.rescheduleOrderForTurn(authTurn, 'MYL-2026-1001', { newDeliverySlot: 'Tomorrow 5 PM' });
      expect(resched.deliverySlot).toBe('Tomorrow 5 PM');

      await expect(agentService.cancelOrderForTurn(authTurn, 'MYL-2026-1001', { confirmation: false })).rejects.toThrow(BadRequestException);
      const cancelled = await agentService.cancelOrderForTurn(authTurn, 'MYL-2026-1001', { confirmation: true });
      expect(cancelled).toMatchObject({ success: true, orderNumber: 'MYL-2026-1001', status: 'CANCELLED', refundPercentage: 100, refundAmount: 40 });
    });
  });
});
