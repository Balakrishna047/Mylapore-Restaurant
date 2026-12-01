/**
 * Regression tests for the architecture-review fixes: expiring order tokens, outbox claiming across
 * instances, Stripe dispute recording, and Salesforce webhook signatures over the raw request bytes.
 */
import * as crypto from 'crypto';
import { UnauthorizedException } from '@nestjs/common';
import { OrdersService } from '../orders/orders.service';
import { OutboxService } from '../integrations/outbox.service';
import { PaymentsService } from '../payments/payments.service';
import { StripeAdapter } from '../payments/stripe.adapter';
import { SalesforceWebhookController } from '../integrations/salesforce-webhook.controller';
import { createFakePrisma } from '../../test/support/fake-prisma';

describe('Architecture review fixes', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
    jest.useRealTimers();
  });

  describe('order access token expiry', () => {
    const svc = () => new OrdersService({} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    const order = { id: 'o1', userId: null, guestEmail: 'a@b.test' };

    beforeEach(() => {
      process.env.JWT_SECRET = 'test-secret-for-order-tokens';
    });

    it('accepts a fresh token and rejects it after it expires', () => {
      jest.useFakeTimers({ now: new Date('2026-11-24T00:00:00Z') });
      const s = svc();
      const token = s.issueOrderAccessToken('o1');
      expect(s.canAccessOrder(order, { accessToken: token })).toBe(true);
      jest.setSystemTime(new Date('2026-12-30T00:00:00Z')); // > 30 days later
      expect(s.canAccessOrder(order, { accessToken: token })).toBe(false);
    });

    it('rejects a tampered expiry, a legacy token and garbage', () => {
      const s = svc();
      const token = s.issueOrderAccessToken('o1');
      const sig = token.split('.')[1];
      const forged = `${Math.floor(Date.now() / 1000) + 10 * 365 * 24 * 3600}.${sig}`;
      expect(s.canAccessOrder(order, { accessToken: forged })).toBe(false);
      expect(s.canAccessOrder(order, { accessToken: sig })).toBe(false);
      expect(s.canAccessOrder(order, { accessToken: 'x.y' })).toBe(false);
      expect(s.canAccessOrder({ ...order, id: 'o2' }, { accessToken: token })).toBe(false);
    });

    it('honours ORDER_ACCESS_TTL_DAYS', () => {
      process.env.ORDER_ACCESS_TTL_DAYS = '1';
      jest.useFakeTimers({ now: new Date('2026-11-24T00:00:00Z') });
      const s = svc();
      const token = s.issueOrderAccessToken('o1');
      jest.setSystemTime(new Date('2026-11-25T01:00:00Z'));
      expect(s.canAccessOrder(order, { accessToken: token })).toBe(false);
    });
  });

  describe('outbox claiming', () => {
    it('lets only one instance deliver an event', async () => {
      const prisma = createFakePrisma();
      await prisma.integrationEvent.create({
        data: { eventType: 'ORDER_CREATED', aggregateType: 'ORDER', aggregateId: 'o1', payload: JSON.stringify({ id: 'o1', orderNumber: 'MYL-1' }), status: 'PENDING', nextRetryAt: new Date(Date.now() - 1000) }
      });
      const syncOrder = jest.fn().mockResolvedValue(undefined);
      const adapter: any = { syncOrder };
      const a = new OutboxService(prisma as any, adapter);
      const b = new OutboxService(prisma as any, adapter);
      const [na, nb] = await Promise.all([a.processPendingEvents(), b.processPendingEvents()]);
      expect(syncOrder).toHaveBeenCalledTimes(1);
      expect(na + nb).toBe(1);
      expect((await prisma.integrationEvent.findMany({}))[0].status).toBe('PUBLISHED');
    });

    it('retries later when delivery fails, and does not hand the event to another instance meanwhile', async () => {
      const prisma = createFakePrisma();
      await prisma.integrationEvent.create({
        data: { eventType: 'ORDER_CREATED', aggregateType: 'ORDER', aggregateId: 'o1', payload: '{}', status: 'PENDING', nextRetryAt: new Date(Date.now() - 1000) }
      });
      const adapter: any = { syncOrder: jest.fn().mockRejectedValue(new Error('sf down')) };
      const o = new OutboxService(prisma as any, adapter);
      expect(await o.processPendingEvents()).toBe(1);
      const row = (await prisma.integrationEvent.findMany({}))[0];
      expect(row).toMatchObject({ status: 'PENDING', retryCount: 1 });
      expect(row.nextRetryAt.getTime()).toBeGreaterThan(Date.now());
      expect(await o.processPendingEvents()).toBe(0);
    });
  });

  describe('Stripe disputes', () => {
    it('records a dispute once for staff and refunds nothing automatically', async () => {
      process.env.STRIPE_SECRET_KEY = 'sk_test_unit_dummy';
      const prisma = createFakePrisma();
      const adapter = new StripeAdapter();
      const service = new PaymentsService(prisma as any, adapter, { emitEvent: jest.fn() } as any);
      const order = await prisma.order.create({ data: { orderNumber: 'MYL-9', subtotal: 20, total: 20, status: 'CONFIRMED', deliverySlot: 'Today', guestEmail: 'a@b.test' } });
      await prisma.payment.create({ data: { orderId: order.id, stripePaymentIntentId: 'pi_d', amount: 20, currency: 'USD', status: 'SUCCEEDED' } });
      const refund = jest.spyOn(adapter, 'processRefund');
      jest.spyOn(adapter, 'verifyWebhookSignature').mockReturnValue({
        id: 'evt_d', type: 'charge.dispute.created',
        data: { object: { id: 'dp_1', payment_intent: 'pi_d', amount: 2000, reason: 'fraudulent' } }
      });
      await service.handleWebhook(Buffer.from('{}'), 'sig');
      await service.handleWebhook(Buffer.from('{}'), 'sig'); // Stripe redelivery
      const o = await prisma.order.findUnique({ where: { id: order.id }, include: { history: true } });
      expect(o.history.filter((h: any) => /dispute dp_1 opened/.test(h.note))).toHaveLength(1);
      expect((await prisma.auditLog.findMany({ where: { action: 'STRIPE_DISPUTE' } }))).toHaveLength(1);
      expect(refund).not.toHaveBeenCalled();
      expect(o.status).toBe('CONFIRMED');
    });
  });

  describe('Salesforce webhook signature', () => {
    const body = { eventId: 'e1', eventType: 'CASE_UPDATED', timestamp: 'now', data: { caseId: 'c1', status: 'Working' } };
    const make = () => {
      const prisma: any = {
        integrationEvent: { create: jest.fn().mockResolvedValue({}) },
        supportTicket: { findFirst: jest.fn().mockResolvedValue(null), updateMany: jest.fn().mockResolvedValue({ count: 0 }), update: jest.fn() },
        order: { findFirst: jest.fn().mockResolvedValue(null) },
        orderStatusHistory: { create: jest.fn() }
      };
      return new SalesforceWebhookController(prisma);
    };
    const sign = (raw: Buffer | string) => crypto.createHmac('sha256', 'whsec').update(raw).digest('hex');

    beforeEach(() => {
      process.env.SALESFORCE_WEBHOOK_SECRET = 'whsec';
      process.env.NODE_ENV = 'production';
    });

    it('verifies the exact bytes received, even when they are not canonical JSON', async () => {
      const raw = Buffer.from(JSON.stringify(body, null, 2)); // pretty-printed: JSON.stringify(parsed) would differ
      await expect(make().handleWebhook(body as any, { rawBody: raw } as any, sign(raw))).resolves.toBeDefined();
    });

    it('rejects a signature made over re-serialised JSON when the raw bytes differ', async () => {
      const raw = Buffer.from(JSON.stringify(body, null, 2));
      await expect(make().handleWebhook(body as any, { rawBody: raw } as any, sign(JSON.stringify(body)))).rejects.toThrow(UnauthorizedException);
    });

    it('rejects a bad signature', async () => {
      const raw = Buffer.from(JSON.stringify(body));
      await expect(make().handleWebhook(body as any, { rawBody: raw } as any, 'a'.repeat(64))).rejects.toThrow(UnauthorizedException);
    });
  });
});
