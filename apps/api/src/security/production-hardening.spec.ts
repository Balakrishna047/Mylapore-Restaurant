/**
 * Regression tests for the production-risk gaps fixed on 2026-11-24:
 *  1. order numbers no longer come from count + 1 (race / collide after deletes);
 *  2. Stripe refund + payment-intent-cancel webhooks, and "pending" refunds are not reported as refunded;
 *  3. /agent/* verifies the per-turn token when Salesforce forwards it.
 * They run the REAL services against the in-memory Prisma fake; Stripe network calls are stubbed.
 */
import { UnauthorizedException } from '@nestjs/common';
import { OrdersService } from '../orders/orders.service';
import { PaymentsService } from '../payments/payments.service';
import { StripeAdapter } from '../payments/stripe.adapter';
import { AgentTurnTokenGuard, TURN_TOKEN_TTL_MS } from '../common/agent-turn-token.guard';
import { PolicyService } from '../policy/policy.service';
import { ChatService } from '../chat/chat.service';
import { AllExceptionsFilter } from '../common/http-exception.filter';
import { createFakePrisma } from '../../test/support/fake-prisma';

const YEAR = new Date().getFullYear();

describe('Production hardening', () => {
  const savedEnv = { ...process.env };
  afterEach(() => {
    process.env = { ...savedEnv };
    jest.restoreAllMocks();
  });

  describe('Order numbers', () => {
    const makeService = (prisma: any, extra: any = {}) =>
      new OrdersService(
        prisma,
        { getOrCreateCart: jest.fn().mockResolvedValue({ id: 'c1', items: [{ menuItemId: 'm1', name: 'Dish', quantity: 1, unitPrice: 30, totalPrice: 30 }], subtotal: 30, itemCount: 1 }) } as any,
        {} as any,
        {
          assertAvailable: jest.fn(),
          isSimulatedMode: () => true,
          createIntentForOrder: jest.fn().mockResolvedValue({ paymentIntentId: 'pi_sim_1_1', clientSecret: 'x' }),
          ...extra
        } as any,
        { emitEvent: jest.fn().mockResolvedValue({}) } as any,
        new PolicyService(prisma)
      );

    it('continues from the highest number issued this year, not from the row count', async () => {
      const prisma = createFakePrisma();
      // 3 rows, but numbers up to 1007 (orders were deleted): count + 1 would reissue 1004 and collide forever.
      for (const n of [1005, 1007, 1006]) {
        await prisma.order.create({ data: { orderNumber: `MYL-${YEAR}-${n}`, subtotal: 1, total: 1, deliverySlot: 'x' } });
      }
      await prisma.order.create({ data: { orderNumber: `MYL-${YEAR - 1}-9999`, subtotal: 1, total: 1, deliverySlot: 'x' } });
      const service = makeService(prisma);
      expect(await service.nextOrderNumber()).toBe(`MYL-${YEAR}-1008`);
      expect(await service.nextOrderNumber(2)).toBe(`MYL-${YEAR}-1010`);
    });

    it('starts at 1001 in a new year', async () => {
      expect(await makeService(createFakePrisma()).nextOrderNumber()).toBe(`MYL-${YEAR}-1001`);
    });

    it('only treats a unique conflict on orderNumber as retryable', () => {
      expect(OrdersService.isOrderNumberConflict({ code: 'P2002', meta: { target: ['orderNumber'] } })).toBe(true);
      expect(OrdersService.isOrderNumberConflict({ code: 'P2002', meta: { target: ['email'] } })).toBe(false);
      expect(OrdersService.isOrderNumberConflict({ code: 'P2025' })).toBe(false);
    });

    it('two checkouts that pick the same number both succeed with different numbers (no 500)', async () => {
      const prisma = createFakePrisma();
      const service = makeService(prisma);
      // Both checkouts read "next = 1001" before either inserts.
      jest.spyOn(service, 'nextOrderNumber').mockImplementation(async (bump = 0) => `MYL-${YEAR}-${1001 + bump}`);
      const params = { sessionToken: 't', orderType: 'PICKUP', deliverySlot: 'Today', guestEmail: 'a@b.test' };
      const [a, b] = await Promise.all([service.createOrder(params), service.createOrder(params)]);
      expect(new Set([a.order.orderNumber, b.order.orderNumber])).toEqual(new Set([`MYL-${YEAR}-1001`, `MYL-${YEAR}-1002`]));
    });

    it('gives up after a bounded number of conflicts and does not swallow other errors', async () => {
      const prisma: any = createFakePrisma();
      const service = makeService(prisma);
      jest.spyOn(service, 'nextOrderNumber').mockResolvedValue(`MYL-${YEAR}-1001`);
      const create = jest.spyOn(prisma.order, 'create').mockRejectedValue(Object.assign(new Error('Unique constraint failed on order.orderNumber'), { code: 'P2002', meta: { target: ['orderNumber'] } }));
      const params = { sessionToken: 't', orderType: 'PICKUP', deliverySlot: 'Today', guestEmail: 'a@b.test' };
      await expect(service.createOrder(params)).rejects.toMatchObject({ code: 'P2002' });
      expect(create).toHaveBeenCalledTimes(OrdersService.ORDER_NUMBER_ATTEMPTS);

      create.mockReset().mockRejectedValue(new Error('connection lost'));
      await expect(service.createOrder(params)).rejects.toThrow('connection lost');
      expect(create).toHaveBeenCalledTimes(1);
    });
  });

  describe('Stripe refunds and cancellations', () => {
    async function paidOrder() {
      process.env.STRIPE_SECRET_KEY = 'sk_test_unit_dummy';
      process.env.STRIPE_WEBHOOK_SECRET = 'whsec_unit';
      const adapter = new StripeAdapter();
      const prisma: any = createFakePrisma();
      const service = new PaymentsService(prisma, adapter, { emitEvent: jest.fn().mockResolvedValue({}) } as any);
      const order = await prisma.order.create({ data: { orderNumber: 'MYL-1', subtotal: 20, total: 21.65, deliverySlot: 'Today', guestEmail: 'a@b.test' } });
      await prisma.payment.create({ data: { orderId: order.id, stripePaymentIntentId: 'pi_real_1', amount: 21.65, currency: 'USD', status: 'REQUIRES_PAYMENT_METHOD' } });
      await service.confirmOrderPayment('pi_real_1', 'evt_paid', { amountReceivedCents: 2165, currency: 'usd' });
      await prisma.order.update({ where: { id: order.id }, data: { status: 'CANCELLED' } });
      const webhook = (type: string, object: any) => {
        jest.spyOn(adapter, 'verifyWebhookSignature').mockReturnValue({ id: `evt_${type}`, type, data: { object } });
        return service.handleWebhook(Buffer.from('{}'), 'sig');
      };
      const get = () => prisma.order.findUnique({ where: { id: order.id }, include: { refunds: true, history: true } });
      return { adapter, prisma, service, order, webhook, get };
    }

    it('a refund Stripe returns as "pending" is not reported or recorded as refunded', async () => {
      const t = await paidOrder();
      jest.spyOn(t.adapter, 'processRefund').mockResolvedValue({ refundId: 're_p', status: 'pending', simulated: false });
      const out = await t.service.executeRefund(t.order.id, 21.65, 'cancel');
      expect(out).toMatchObject({ accepted: true, status: 'PENDING' });
      const o = await t.get();
      expect(o.refunds[0]).toMatchObject({ status: 'PENDING', stripeRefundId: 're_p' });
      expect(o.paymentStatus).toBe('REFUND_PENDING');
      expect(o.status).toBe('CANCELLED');
    });

    it('sends our refund row id to Stripe so webhooks can be matched', async () => {
      const t = await paidOrder();
      const spy = jest.spyOn(t.adapter, 'processRefund').mockResolvedValue({ refundId: 're_m', status: 'pending', simulated: false });
      await t.service.executeRefund(t.order.id, 5, 'x');
      const rowId = (await t.get()).refunds[0].id;
      expect(spy).toHaveBeenCalledWith(expect.objectContaining({ refundRowId: rowId, idempotencyKey: `refund-${rowId}` }));
    });

    it('refund.updated succeeded settles the pending refund', async () => {
      const t = await paidOrder();
      jest.spyOn(t.adapter, 'processRefund').mockResolvedValue({ refundId: 're_p', status: 'pending', simulated: false });
      await t.service.executeRefund(t.order.id, 21.65, 'cancel');
      await t.webhook('refund.updated', { id: 're_p', status: 'succeeded', amount: 2165, payment_intent: 'pi_real_1' });
      const o = await t.get();
      expect(o.refunds[0].status).toBe('SUCCEEDED');
      expect(o.paymentStatus).toBe('REFUNDED');
      expect(o.status).toBe('REFUNDED');
    });

    it('a refund that later fails is flagged for staff, never shown as refunded, and never auto-resubmitted', async () => {
      const t = await paidOrder();
      const stripe = jest.spyOn(t.adapter, 'processRefund').mockResolvedValue({ refundId: 're_p', status: 'pending', simulated: false });
      await t.service.executeRefund(t.order.id, 21.65, 'cancel');
      await t.webhook('charge.refund.updated', { id: 're_p', status: 'failed', failure_reason: 'expired_or_canceled_card', amount: 2165, payment_intent: 'pi_real_1' });
      const o = await t.get();
      expect(o.refunds[0].status).toBe('DECLINED');
      expect(o.paymentStatus).toBe('REFUND_PENDING');
      expect(o.history.some((h: any) => /has NOT been refunded/.test(h.note))).toBe(true);

      t.prisma.__tables.refund[0].createdAt = new Date(Date.now() - 10 * 60 * 1000);
      stripe.mockClear();
      await t.service.retryUnfinishedRefunds();
      expect(stripe).not.toHaveBeenCalled();
    });

    it('pending refunds Stripe already holds are not resubmitted by the retry sweep', async () => {
      const t = await paidOrder();
      const stripe = jest.spyOn(t.adapter, 'processRefund').mockResolvedValue({ refundId: 're_p', status: 'pending', simulated: false });
      await t.service.executeRefund(t.order.id, 21.65, 'cancel');
      t.prisma.__tables.refund[0].createdAt = new Date(Date.now() - 10 * 60 * 1000);
      stripe.mockClear();
      await t.service.retryUnfinishedRefunds();
      expect(stripe).not.toHaveBeenCalled();
    });

    it('a pending refund counts against the refundable amount (no double refund)', async () => {
      const t = await paidOrder();
      jest.spyOn(t.adapter, 'processRefund').mockResolvedValue({ refundId: 're_p', status: 'pending', simulated: false });
      await t.service.executeRefund(t.order.id, 21.65, 'first');
      expect((await t.service.executeRefund(t.order.id, 21.65, 'again')).status).toBe('NONE');
    });

    it('records a refund made in the Stripe dashboard (charge.refunded / refund.created)', async () => {
      const t = await paidOrder();
      await t.webhook('refund.created', { id: 're_dash', status: 'succeeded', amount: 500, payment_intent: 'pi_real_1' });
      await t.webhook('refund.updated', { id: 're_dash', status: 'succeeded', amount: 500, payment_intent: 'pi_real_1' });
      const o = await t.get();
      expect(o.refunds).toHaveLength(1);
      expect(o.refunds[0]).toMatchObject({ amount: 5, status: 'SUCCEEDED', stripeRefundId: 're_dash' });
      expect(o.paymentStatus).toBe('PARTIALLY_REFUNDED');
    });

    it('ignores refunds for payments we do not know', async () => {
      const t = await paidOrder();
      await t.webhook('refund.updated', { id: 're_x', status: 'succeeded', amount: 100, payment_intent: 'pi_other' });
      expect((await t.get()).refunds).toHaveLength(0);
    });

    it('payment_intent.canceled cancels an order still waiting for payment, and nothing else', async () => {
      const t = await paidOrder();
      const unpaid = await t.prisma.order.create({ data: { orderNumber: 'MYL-2', subtotal: 5, total: 5, deliverySlot: 'Today', status: 'PENDING_PAYMENT' } });
      await t.prisma.payment.create({ data: { orderId: unpaid.id, stripePaymentIntentId: 'pi_unpaid', amount: 5, currency: 'USD', status: 'REQUIRES_PAYMENT_METHOD' } });
      await t.webhook('payment_intent.canceled', { id: 'pi_unpaid', cancellation_reason: 'abandoned' });
      const o = await t.prisma.order.findUnique({ where: { id: unpaid.id }, include: { payments: true } });
      expect(o).toMatchObject({ status: 'CANCELLED', paymentStatus: 'CANCELED' });
      expect(o.payments[0].status).toBe('CANCELED');

      // A paid intent is never downgraded.
      await t.webhook('payment_intent.canceled', { id: 'pi_real_1' });
      const paid = await t.prisma.payment.findUnique({ where: { stripePaymentIntentId: 'pi_real_1' } });
      expect(paid.status).toBe('SUCCEEDED');
    });
  });

  describe('/agent/* turn token', () => {
    const TOKEN = 'a'.repeat(64);
    const ctx = (headers: Record<string, string>, isWrite = false) => {
      const request: any = { headers };
      return {
        request,
        context: { switchToHttp: () => ({ getRequest: () => request }), getHandler: () => null, getClass: () => null } as any,
        reflector: { getAllAndOverride: () => isWrite } as any
      };
    };
    async function withTurn(status = 'PROCESSING', ageMs = 0) {
      const prisma: any = createFakePrisma();
      const session = await prisma.chatSession.create({ data: { sessionToken: 's1' } });
      await prisma.chatTurn.create({ data: { sessionId: session.id, turnNumber: 1, userQuery: 'q', status, turnToken: TOKEN } });
      prisma.__tables.chatTurn[0].createdAt = new Date(Date.now() - ageMs);
      return { prisma, session };
    }

    it('accepts the token of an active turn and exposes which turn called', async () => {
      const { prisma, session } = await withTurn();
      const c = ctx({ 'x-turn-token': TOKEN });
      await expect(new AgentTurnTokenGuard(prisma, c.reflector).canActivate(c.context)).resolves.toBe(true);
      expect(c.request.agentTurn).toMatchObject({ sessionId: session.id });
    });

    it.each([
      ['a finished turn', 'COMPLETED', 0],
      ['an expired turn', 'PROCESSING', TURN_TOKEN_TTL_MS + 1000]
    ])('rejects the token of %s', async (_label, status, age) => {
      const { prisma } = await withTurn(status as string, age as number);
      const c = ctx({ 'x-turn-token': TOKEN });
      await expect(new AgentTurnTokenGuard(prisma, c.reflector).canActivate(c.context)).rejects.toThrow(UnauthorizedException);
    });

    it('rejects unknown or malformed tokens', async () => {
      const { prisma } = await withTurn();
      for (const bad of ['b'.repeat(64), "' OR 1=1 --", 'short']) {
        const c = ctx({ 'x-turn-token': bad });
        await expect(new AgentTurnTokenGuard(prisma, c.reflector).canActivate(c.context)).rejects.toThrow(UnauthorizedException);
      }
    });

    it('missing token: allowed by default, required for writes in "writes" mode, always in "required" mode', async () => {
      const prisma: any = createFakePrisma();
      const run = (isWrite: boolean) => {
        const c = ctx({}, isWrite);
        return new AgentTurnTokenGuard(prisma, c.reflector).canActivate(c.context);
      };
      delete process.env.AGENT_TURN_TOKEN_MODE;
      await expect(run(true)).resolves.toBe(true);

      process.env.AGENT_TURN_TOKEN_MODE = 'writes';
      await expect(run(false)).resolves.toBe(true);
      await expect(run(true)).rejects.toThrow(UnauthorizedException);

      process.env.AGENT_TURN_TOKEN_MODE = 'required';
      await expect(run(false)).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('Found by the live Postgres run', () => {
    it('a chat turn that fails after it starts is marked FAILED, so its turn token stops working', async () => {
      const prisma: any = createFakePrisma();
      await prisma.chatSession.create({ data: { sessionToken: 'sess-1' } });
      const display = { persistDisplayBlocks: jest.fn().mockRejectedValue(new Error('character has no equivalent in encoding')) };
      const policy = { getText: jest.fn().mockResolvedValue(null), contactLine: jest.fn().mockResolvedValue('email us') };
      const chat = new ChatService(prisma, display as any, policy as any, { isConfigured: () => false } as any, {} as any);
      jest.spyOn(chat as any, 'processTurnIntent').mockResolvedValue({ agentText: 'hi', blocks: [], executionMode: 'SIMPLE_MENU' });
      await expect(chat.executeTurn('sess-1', 'hello')).rejects.toThrow();
      expect(prisma.__tables.chatTurn).toHaveLength(1);
      expect(prisma.__tables.chatTurn[0].status).toBe('FAILED');
    });

    it('internal errors reach the client as a generic message with an error id, never the raw error', () => {
      const json = jest.fn();
      const res = { status: jest.fn().mockReturnValue({ json }) };
      const host: any = { switchToHttp: () => ({ getResponse: () => res, getRequest: () => ({ url: '/api/v1/chat/turn', method: 'POST' }) }) };
      new AllExceptionsFilter().catch(new Error('Invalid `prisma.chatTurn.update()` invocation: PostgresError 22P05'), host);
      expect(res.status).toHaveBeenCalledWith(500);
      const body = json.mock.calls[0][0];
      expect(JSON.stringify(body)).not.toMatch(/prisma|Postgres/i);
      expect(body.errorId).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('request validation errors are 400 with the field, not 500', () => {
      const json = jest.fn();
      const res = { status: jest.fn().mockReturnValue({ json }) };
      const host: any = { switchToHttp: () => ({ getResponse: () => res, getRequest: () => ({ url: '/x', method: 'POST' }) }) };
      const zod = Object.assign(new Error('bad'), { name: 'ZodError', issues: [{ path: ['guestEmail'], message: 'Invalid email' }] });
      new AllExceptionsFilter().catch(zod, host);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(json.mock.calls[0][0].message).toEqual(['guestEmail: Invalid email']);
    });
  });
});
