/**
 * API end-to-end tests (supertest against the real AppModule, wired to an in-memory database).
 * Stripe network calls are stubbed; signature verification uses real Stripe-signed payloads.
 */
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'e2e-jwt-secret-value';
process.env.ORDER_ACCESS_SECRET = 'e2e-order-access-secret';
process.env.CHAT_HMAC_SECRET = 'e2e-chat-hmac-secret';
process.env.STRIPE_SECRET_KEY = 'sk_test_e2e_dummy_key';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_e2e_secret';
process.env.AGENTFORCE_API_KEY = 'agentforce-e2e-key-0123456789abcdef';
// @prisma/client auto-loads apps/api/.env on import (without overriding variables that are already defined).
// Defining every integration variable here, as empty, guarantees these tests can never reach Salesforce,
// Stripe or a real database with credentials from a developer's .env file.
for (const k of ['X_GATEWAY_AUTH', 'SALESFORCE_LOGIN_URL', 'SALESFORCE_INSTANCE_URL', 'SALESFORCE_AGENT_ID', 'SALESFORCE_CLIENT_ID', 'SALESFORCE_CLIENT_SECRET', 'SALESFORCE_RUN_AS_USER', 'SALESFORCE_PASSWORD', 'SALESFORCE_USERNAME', 'SALESFORCE_WEBHOOK_SECRET', 'STRIPE_PUBLISHABLE_KEY', 'DATABASE_URL']) {
  process.env[k] = '';
}
process.env.CORS_ORIGINS = 'https://shop.example.test';
process.env.SALESFORCE_ENABLED = 'false';

import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ThrottlerGuard } from '@nestjs/throttler';
import Stripe from 'stripe';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PrismaService } from '../src/prisma/prisma.service';
import { StripeAdapter } from '../src/payments/stripe.adapter';
import { PaymentsService } from '../src/payments/payments.service';
import { AdminController } from '../src/admin/admin.controller';
import { createFakePrisma } from './support/fake-prisma';

const request = require('supertest');

const API = '/api/v1';
const AGENT_KEY = process.env.AGENTFORCE_API_KEY!;

describe('Mylapore API (e2e)', () => {
  let app: INestApplication;
  let fake: any;
  let http: any;
  let jwt: JwtService;
  let stripe: StripeAdapter;
  let payments: PaymentsService;
  let item: any;
  let intentCounter = 0;
  const stripeSigner = new Stripe('sk_test_signer_only');

  const createIntentSpy = () =>
    jest.spyOn(stripe, 'createPaymentIntent').mockImplementation(async (p: any) => ({
      paymentIntentId: `pi_e2e_${++intentCounter}`,
      clientSecret: 'cs_e2e',
      amount: p.amountInCents / 100,
      currency: 'usd'
    }));

  beforeAll(async () => {
    fake = createFakePrisma();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(fake)
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    configureApp(app);
    await app.init();
    http = app.getHttpServer();
    jwt = app.get(JwtService);
    stripe = app.get(StripeAdapter);
    payments = app.get(PaymentsService);

    const cat = await fake.menuCategory.create({ data: { name: 'Curries', slug: 'curries', icon: 'x', displayOrder: 1 } });
    item = await fake.menuItem.create({
      data: {
        slug: 'test-kurma', name: 'Test Kurma', description: 'A test dish', categoryId: cat.id, basePrice: 20, image: '/x.jpg',
        dietaryTags: '["VEGAN"]', allergens: '[]', ingredients: '[]', nutritionServing: '1', reheatingInstructions: 'heat'
      }
    });
    await fake.policySetting.create({ data: { key: 'policy.reheating', value: 'Reheat to 165F.' } });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.restoreAllMocks();
    createIntentSpy();
  });

  const tokenFor = async (role: string, email: string) => {
    const user = await fake.user.create({ data: { email, passwordHash: 'x', name: email, role } });
    return { user, token: jwt.sign({ sub: user.id, email, role }) };
  };

  const webhook = (type: string, intentId: string, cents: number, eventId = `evt_${Math.random()}`) => {
    const payload = JSON.stringify({ id: eventId, type, data: { object: { id: intentId, amount: cents, amount_received: cents, currency: 'usd' } } });
    const sig = stripeSigner.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET! });
    return request(http).post(`${API}/payments/stripe-webhook`).set('stripe-signature', sig).set('Content-Type', 'application/json').send(payload);
  };

  /** Guest checkout of one $20 dish for pickup (total 21.65). */
  async function placeGuestOrder(email = 'guest@example.test', bearer?: string) {
    const guestToken = `guest_${require('crypto').randomUUID()}`;
    const add = request(http).post(`${API}/cart/items`).set('x-session-token', guestToken);
    if (bearer) add.set('Authorization', `Bearer ${bearer}`);
    await add.send({ menuItemId: item.id, quantity: 1 }).expect(201);
    const req = request(http).post(`${API}/checkout/create-intent`).set('x-session-token', guestToken);
    if (bearer) req.set('Authorization', `Bearer ${bearer}`);
    const res = await req.send({ orderType: 'PICKUP', deliverySlot: 'Today, 6pm', guestName: 'Guest One', guestEmail: email, tip: 0 });
    return { res, guestToken };
  }

  async function placePaidOrder(email = 'paid@example.test') {
    const { res } = await placeGuestOrder(email);
    expect(res.status).toBe(201);
    const pi = res.body.paymentIntent.paymentIntentId;
    await webhook('payment_intent.succeeded', pi, 2165).expect(200);
    return { order: res.body.order, accessToken: res.body.accessToken, pi };
  }

  // ---------------------------------------------------------------------------------------------
  describe('order access control', () => {
    let order: any;
    let accessToken: string;

    beforeAll(async () => {
      jest.restoreAllMocks();
      createIntentSpy();
      const placed = await placeGuestOrder('owner-guest@example.test');
      order = placed.res.body.order;
      accessToken = placed.res.body.accessToken;
    });

    it('anonymous callers cannot read an order (404, no existence oracle)', async () => {
      await request(http).get(`${API}/orders/${order.orderNumber}`).expect(404);
      await request(http).get(`${API}/orders/does-not-exist`).expect(404);
    });

    it('the checkout access token opens the order', async () => {
      const res = await request(http).get(`${API}/orders/${order.orderNumber}`).set('x-order-access-token', accessToken).expect(200);
      expect(res.body.orderNumber).toBe(order.orderNumber);
    });

    it('a guest can look the order up with the checkout email, but not with another email', async () => {
      await request(http).get(`${API}/orders/${order.orderNumber}`).query({ email: 'OWNER-guest@example.test' }).expect(200);
      await request(http).get(`${API}/orders/${order.orderNumber}`).query({ email: 'someone@else.test' }).expect(404);
    });

    it('a token for a different order is rejected', async () => {
      const other = await placeGuestOrder('other-guest@example.test');
      await request(http).get(`${API}/orders/${order.orderNumber}`).set('x-order-access-token', other.res.body.accessToken).expect(404);
    });

    it('the signed-in owner and staff can read it; another customer cannot', async () => {
      const owner = await tokenFor('CUSTOMER', 'member-owner@example.test');
      const { res } = await placeGuestOrder('member-owner@example.test', owner.token);
      const memberOrder = res.body.order;
      expect(memberOrder.userId).toBe(owner.user.id);

      await request(http).get(`${API}/orders/${memberOrder.orderNumber}`).set('Authorization', `Bearer ${owner.token}`).expect(200);

      const stranger = await tokenFor('CUSTOMER', 'stranger@example.test');
      await request(http).get(`${API}/orders/${memberOrder.orderNumber}`).set('Authorization', `Bearer ${stranger.token}`).expect(404);
      // an account order cannot be unlocked with just its email
      await request(http).get(`${API}/orders/${memberOrder.orderNumber}`).query({ email: 'member-owner@example.test' }).expect(404);

      const staff = await tokenFor('KITCHEN_MANAGER', 'kitchen@example.test');
      await request(http).get(`${API}/orders/${memberOrder.orderNumber}`).set('Authorization', `Bearer ${staff.token}`).expect(200);
    });

    it('listing orders: anonymous gets nothing, a customer sees only their own', async () => {
      const anon = await request(http).get(`${API}/orders`).expect(200);
      expect(anon.body).toEqual([]);
      const lonely = await tokenFor('CUSTOMER', 'no-orders@example.test');
      const mine = await request(http).get(`${API}/orders`).set('Authorization', `Bearer ${lonely.token}`).expect(200);
      expect(mine.body).toEqual([]);
    });

    it('cancel and reschedule also enforce ownership', async () => {
      await request(http).post(`${API}/orders/${order.id}/cancel`).send({ reason: 'not mine' }).expect(404);
      await request(http).post(`${API}/orders/${order.id}/reschedule`).send({ newDeliverySlot: 'Tomorrow' }).expect(404);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('checkout -> Stripe webhook -> paid', () => {
    it('creates a PENDING_PAYMENT order and never pays it without the webhook', async () => {
      const { res } = await placeGuestOrder('pending@example.test');
      expect(res.status).toBe(201);
      expect(res.body.order.status).toBe('PENDING_PAYMENT');
      expect(res.body.paymentMode).toBe('STRIPE');
      expect(res.body.paymentIntent.clientSecret).toBe('cs_e2e');
      expect(res.body.order.total).toBe(21.65);

      // the demo confirm endpoint is closed once Stripe is configured
      await request(http).post(`${API}/payments/test-confirm`).send({ paymentIntentId: res.body.paymentIntent.paymentIntentId }).expect(403);
      const still = await request(http).get(`${API}/orders/${res.body.order.orderNumber}`).set('x-order-access-token', res.body.accessToken).expect(200);
      expect(still.body.status).toBe('PENDING_PAYMENT');
    });

    it('rejects webhooks with a missing or wrong signature', async () => {
      const payload = JSON.stringify({ id: 'evt_x', type: 'payment_intent.succeeded', data: { object: { id: 'pi_x', amount: 1 } } });
      await request(http).post(`${API}/payments/stripe-webhook`).set('Content-Type', 'application/json').send(payload).expect(400);
      await request(http).post(`${API}/payments/stripe-webhook`).set('stripe-signature', 't=1,v1=deadbeef').set('Content-Type', 'application/json').send(payload).expect(400);
    });

    it('a verified payment_intent.succeeded confirms the order (idempotently)', async () => {
      const { res } = await placeGuestOrder('webhook@example.test');
      const pi = res.body.paymentIntent.paymentIntentId;
      const evt = `evt_${Math.random()}`;
      await webhook('payment_intent.succeeded', pi, 2165, evt).expect(200);
      await webhook('payment_intent.succeeded', pi, 2165, evt).expect(200); // Stripe retry

      const got = await request(http).get(`${API}/orders/${res.body.order.orderNumber}`).set('x-order-access-token', res.body.accessToken).expect(200);
      expect(got.body.status).toBe('CONFIRMED');
      expect(got.body.paymentStatus).toBe('SUCCEEDED');
      expect(got.body.payments).toHaveLength(1);
      expect(got.body.history.filter((h: any) => h.status === 'CONFIRMED')).toHaveLength(1);
    });

    it('does not confirm when the paid amount differs from the order total', async () => {
      const { res } = await placeGuestOrder('mismatch@example.test');
      await webhook('payment_intent.succeeded', res.body.paymentIntent.paymentIntentId, 100).expect(200);
      const got = await request(http).get(`${API}/orders/${res.body.order.orderNumber}`).set('x-order-access-token', res.body.accessToken).expect(200);
      expect(got.body.status).toBe('PENDING_PAYMENT');
    });

    it('a guest must provide an email and a cart session', async () => {
      const guestToken = `guest_${require('crypto').randomUUID()}`;
      await request(http).post(`${API}/cart/items`).set('x-session-token', guestToken).send({ menuItemId: item.id, quantity: 1 }).expect(201);
      await request(http).post(`${API}/checkout/create-intent`).set('x-session-token', guestToken).send({ orderType: 'PICKUP', deliverySlot: 'Today' }).expect(400);
      await request(http).post(`${API}/checkout/create-intent`).send({ orderType: 'PICKUP', deliverySlot: 'Today', guestEmail: 'a@b.test' }).expect(400);
    });

    it('GET /payments/config exposes the mode but never the secret key', async () => {
      const res = await request(http).get(`${API}/payments/config`).expect(200);
      expect(res.body.mode).toBe('STRIPE');
      expect(JSON.stringify(res.body)).not.toContain('sk_test');
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('refunds are real or not claimed', () => {
    it('customer cancel calls Stripe for the real intent and records the Refund row', async () => {
      const refundSpy = jest.spyOn(stripe, 'processRefund').mockResolvedValue({ refundId: 're_e2e_1', status: 'succeeded', simulated: false });
      const { order, accessToken, pi } = await placePaidOrder('refund-ok@example.test');

      const res = await request(http).post(`${API}/orders/${order.id}/cancel`).set('x-order-access-token', accessToken).send({ reason: 'changed my mind' }).expect(201);
      expect(refundSpy).toHaveBeenCalledWith(expect.objectContaining({ paymentIntentId: pi, amountInCents: 2165, idempotencyKey: expect.any(String) }));
      expect(res.body.refundOutcome).toMatchObject({ accepted: true, status: 'SUCCEEDED', amount: 21.65 });
      expect(res.body.status).toBe('REFUNDED');
      expect(res.body.refunds).toHaveLength(1);
      expect(res.body.refunds[0]).toMatchObject({ status: 'SUCCEEDED', stripeRefundId: 're_e2e_1', amount: 21.65 });
    });

    it('when Stripe rejects the refund it is recorded as FAILED and never reported as refunded', async () => {
      jest.spyOn(stripe, 'processRefund').mockRejectedValue(new Error('Stripe down'));
      const { order, accessToken } = await placePaidOrder('refund-fail@example.test');

      const res = await request(http).post(`${API}/orders/${order.id}/cancel`).set('x-order-access-token', accessToken).send({ reason: 'changed my mind' }).expect(201);
      expect(res.body.refundOutcome).toMatchObject({ accepted: false, status: 'FAILED' });
      expect(res.body.status).toBe('CANCELLED');
      expect(res.body.paymentStatus).toBe('REFUND_PENDING');
      expect(res.body.refunds[0].status).toBe('FAILED');

      // a later retry (same Refund row / idempotency key) can complete it
      jest.spyOn(stripe, 'processRefund').mockResolvedValue({ refundId: 're_e2e_retry', status: 'succeeded', simulated: false });
      const retried = await payments.attemptRefund(res.body.refunds[0].id);
      expect(retried.accepted).toBe(true);
      const after = await request(http).get(`${API}/orders/${order.orderNumber}`).set('x-order-access-token', accessToken).expect(200);
      expect(after.body.paymentStatus).toBe('REFUNDED');
    });

    it('cancelling an unpaid order moves no money', async () => {
      const refundSpy = jest.spyOn(stripe, 'processRefund');
      const { res } = await placeGuestOrder('unpaid-cancel@example.test');
      const out = await request(http).post(`${API}/orders/${res.body.order.id}/cancel`).set('x-order-access-token', res.body.accessToken).send({ reason: 'oops' }).expect(201);
      expect(out.body.status).toBe('CANCELLED');
      expect(out.body.refundOutcome).toBeNull();
      expect(refundSpy).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('/agent/* gateway', () => {
    it('rejects calls without or with the wrong key', async () => {
      await request(http).get(`${API}/agent/menu/categories`).expect(401);
      await request(http).get(`${API}/agent/menu/categories`).set('x-agentforce-api-key', 'mylapore-agentforce-secret-key-2026').expect(401);
      await request(http).get(`${API}/agent/menu/categories`).set('x-agentforce-api-key', 'x'.repeat(40)).expect(401);
    });

    it('accepts the configured key', async () => {
      const res = await request(http).get(`${API}/agent/menu/categories`).set('x-agentforce-api-key', AGENT_KEY).expect(200);
      expect(res.body.success).toBe(true);
    });

    it('item details never present an unreviewed dish as allergen-free', async () => {
      const res = await request(http).get(`${API}/agent/menu/items/${item.id}`).set('x-agentforce-api-key', AGENT_KEY).expect(200);
      expect(res.body.allergensReviewed).toBe(false);
      expect(res.body.allergenNotice).toMatch(/not been reviewed/i);
    });

    it('order status requires the customer email and 404s on mismatch', async () => {
      jest.spyOn(stripe, 'processRefund').mockResolvedValue({ refundId: 're_agent_1', status: 'succeeded', simulated: false });
      const { order } = await placePaidOrder('agent-cust@example.test');
      const get = (q: any) => request(http).get(`${API}/agent/orders/${order.orderNumber}`).set('x-agentforce-api-key', AGENT_KEY).query(q);

      await get({}).expect(400);
      await get({ customerEmail: 'not-an-email' }).expect(400);
      await get({ customerEmail: 'someone@else.test' }).expect(404);
      const ok = await get({ customerEmail: 'AGENT-CUST@example.test' }).expect(200);
      expect(ok.body.orderNumber).toBe(order.orderNumber);

      // cancellation: wrong email never previews or cancels
      const post = (path: string, body: any) => request(http).post(`${API}/agent/orders/${order.orderNumber}/${path}`).set('x-agentforce-api-key', AGENT_KEY).send(body);
      await post('cancellation-preview', {}).expect(400);
      await post('cancellation-preview', { customerEmail: 'someone@else.test' }).expect(404);

      const preview = await post('cancellation-preview', { customerEmail: 'agent-cust@example.test' }).expect(201);
      expect(preview.body.eligible).toBe(true);
      expect(preview.body.refundAmount).toBe(21.65);

      await post('cancellation', { previewId: preview.body.previewId, confirmation: true, customerEmail: 'someone@else.test' }).expect(404);
      const stillOpen = await get({ customerEmail: 'agent-cust@example.test' }).expect(200);
      expect(stillOpen.body.status).toBe('CONFIRMED');

      const done = await post('cancellation', { previewId: preview.body.previewId, confirmation: true, customerEmail: 'agent-cust@example.test' }).expect(201);
      expect(done.body).toMatchObject({ success: true, status: 'CANCELLED', refundStatus: 'REFUNDED', refundAmount: 21.65 });
    });

    it('a preview issued for one order cannot cancel another', async () => {
      const a = await placePaidOrder('pa@example.test');
      const b = await placePaidOrder('pa@example.test');
      const post = (id: string, path: string, body: any) => request(http).post(`${API}/agent/orders/${id}/${path}`).set('x-agentforce-api-key', AGENT_KEY).send(body);
      const preview = await post(a.order.orderNumber, 'cancellation-preview', { customerEmail: 'pa@example.test' }).expect(201);
      await post(b.order.orderNumber, 'cancellation', { previewId: preview.body.previewId, confirmation: true, customerEmail: 'pa@example.test' }).expect(400);
    });

    it('support cases are validated and never get a fabricated case number', async () => {
      const post = (body: any) => request(http).post(`${API}/agent/support/cases`).set('x-agentforce-api-key', AGENT_KEY).send(body);
      await post({ category: 'MISSING_ITEM', summary: 'short' }).expect(400);
      await post({ category: 'MISSING_ITEM', summary: 'Rasam was missing from my package.' }).expect(400); // no email
      await post({ category: '<script>', summary: 'Rasam was missing from my package.', customerEmail: 'a@b.test' }).expect(400);
      const ok = await post({ category: 'MISSING_ITEM', summary: 'Rasam was missing from my package.', customerEmail: 'a@b.test' }).expect(201);
      expect(ok.body.caseNumber).toBeNull();
      expect(ok.body.syncedToServiceCloud).toBe(false);
      expect(ok.body.ticketReference).toBeDefined();
      expect(JSON.stringify(ok.body)).not.toMatch(/500_(LOC|SF)_/);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('CORS allowlist', () => {
    const preflight = (origin: string) =>
      request(http).options(`${API}/health`).set('Origin', origin).set('Access-Control-Request-Method', 'GET');

    it('echoes an allowlisted origin with credentials', async () => {
      const res = await preflight('https://shop.example.test');
      expect(res.headers['access-control-allow-origin']).toBe('https://shop.example.test');
      expect(res.headers['access-control-allow-credentials']).toBe('true');
    });

    it('does not grant any CORS header to other origins', async () => {
      const res = await preflight('https://evil.example.test');
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('carts are private to their holder', () => {
    it("one guest cannot change or remove another guest's items", async () => {
      const a = `guest_${require('crypto').randomUUID()}`;
      const b = `guest_${require('crypto').randomUUID()}`;
      const cart = await request(http).post(`${API}/cart/items`).set('x-session-token', a).send({ menuItemId: item.id, quantity: 1 }).expect(201);
      const itemId = cart.body.items[0].id;

      await request(http).put(`${API}/cart/items/${itemId}`).set('x-session-token', b).send({ quantity: 9 }).expect(404);
      await request(http).delete(`${API}/cart/items/${itemId}`).set('x-session-token', b).expect(404);
      await request(http).put(`${API}/cart/items/${itemId}`).send({ quantity: 9 }).expect(404);

      const mine = await request(http).get(`${API}/cart`).set('x-session-token', a).expect(200);
      expect(mine.body.items[0].quantity).toBe(1);
      const theirs = await request(http).get(`${API}/cart`).set('x-session-token', b).expect(200);
      expect(theirs.body.items).toHaveLength(0);
    });

    it('weak or reserved guest tokens are not accepted as a cart identity', async () => {
      const add = await request(http).post(`${API}/cart/items`).set('x-session-token', 'guest_default').send({ menuItemId: item.id, quantity: 1 }).expect(201);
      const again = await request(http).get(`${API}/cart`).set('x-session-token', 'guest_default').expect(200);
      expect(again.body.id).not.toBe(add.body.id);
      const spoof = await tokenFor('CUSTOMER', 'cart-victim@example.test');
      const spoofAdd = await request(http).post(`${API}/cart/items`).set('x-session-token', `user_session_${spoof.user.id}`).send({ menuItemId: item.id, quantity: 1 }).expect(201);
      const victimCart = await request(http).get(`${API}/cart`).set('Authorization', `Bearer ${spoof.token}`).expect(200);
      expect(victimCart.body.id).not.toBe(spoofAdd.body.id);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('chat session isolation', () => {
    it("display blocks are readable only by the session that owns the turn", async () => {
      const s1 = (await request(http).post(`${API}/chat/session`).send({}).expect(201)).body;
      const s2 = (await request(http).post(`${API}/chat/session`).send({}).expect(201)).body;

      const turn = await request(http).post(`${API}/chat/turn`).set('x-chat-session-token', s1.sessionToken).send({ message: 'show menu categories' }).expect(201);
      expect(JSON.stringify(turn.body)).not.toMatch(/turnToken/i);
      expect(turn.body.executionMode).toBe('SIMPLE_MENU');

      await request(http).get(`${API}/chat/display/${turn.body.turnId}`).expect(400);
      await request(http).get(`${API}/chat/display/${turn.body.turnId}`).set('x-chat-session-token', s2.sessionToken).expect(404);
      const own = await request(http).get(`${API}/chat/display/${turn.body.turnId}`).set('x-chat-session-token', s1.sessionToken).expect(200);
      expect(own.body.length).toBeGreaterThan(0);
    });

    it('the session lock lives in the database: a second turn gets 423 and the lock is released afterwards', async () => {
      const s = (await request(http).post(`${API}/chat/session`).send({}).expect(201)).body;
      const row = fake.__tables.chatSession.find((r: any) => r.sessionToken === s.sessionToken);
      row.lockedUntil = new Date(Date.now() + 20000); // another instance is mid-turn
      await request(http).post(`${API}/chat/turn`).set('x-chat-session-token', s.sessionToken).send({ message: 'hello' }).expect(423);

      row.lockedUntil = new Date(Date.now() - 1000); // expired lock
      await request(http).post(`${API}/chat/turn`).set('x-chat-session-token', s.sessionToken).send({ message: 'hello' }).expect(201);
      expect(row.lockedUntil).toBeNull();
    });

    it('policy answers come from configuration and say so when nothing is configured', async () => {
      const s = (await request(http).post(`${API}/chat/session`).send({}).expect(201)).body;
      const say = async (message: string) =>
        (await request(http).post(`${API}/chat/turn`).set('x-chat-session-token', s.sessionToken).send({ message }).expect(201)).body.agentText as string;

      expect(await say('how do I reheat the food?')).toContain('Reheat to 165F.');
      expect(await say('what is your delivery radius?')).toMatch(/don't have our delivery area/i);
    });

    it('chat does not read or cancel orders', async () => {
      const s = (await request(http).post(`${API}/chat/session`).send({}).expect(201)).body;
      const res = await request(http).post(`${API}/chat/turn`).set('x-chat-session-token', s.sessionToken).send({ message: 'cancel my order MYL-2026-1001' }).expect(201);
      expect(res.body.agentText).toMatch(/can't cancel/);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('admin and legacy routes', () => {
    it('every admin route is behind JwtAuthGuard + RolesGuard', () => {
      const guards: any[] = Reflect.getMetadata('__guards__', AdminController) || [];
      expect(guards.map((g) => g.name)).toEqual(expect.arrayContaining(['JwtAuthGuard', 'RolesGuard']));
    });

    it('anonymous 401, customer 403, kitchen allowed; policy edits need an admin', async () => {
      await request(http).get(`${API}/admin/dashboard`).expect(401);
      const customer = await tokenFor('CUSTOMER', 'plain@example.test');
      await request(http).get(`${API}/admin/dashboard`).set('Authorization', `Bearer ${customer.token}`).expect(403);
      const kitchen = await tokenFor('KITCHEN_MANAGER', 'k2@example.test');
      await request(http).get(`${API}/admin/dashboard`).set('Authorization', `Bearer ${kitchen.token}`).expect(200);
      await request(http).put(`${API}/admin/policies/policy.catering`).set('Authorization', `Bearer ${kitchen.token}`).send({ value: 'x' }).expect(403);
      const admin = await tokenFor('RESTAURANT_ADMIN', 'ra@example.test');
      await request(http).put(`${API}/admin/policies/policy.catering`).set('Authorization', `Bearer ${admin.token}`).send({ value: '48h notice' }).expect(200);
      await request(http).put(`${API}/admin/policies/refund.percent.accepted`).set('Authorization', `Bearer ${admin.token}`).send({ value: '150' }).expect(400);
    });

    it('new dishes get no invented ratings, review counts or order badges', async () => {
      const admin = await tokenFor('SUPER_ADMIN', 'sa@example.test');
      const cat = fake.__tables.menuCategory[0];
      const res = await request(http).post(`${API}/admin/menu/items`).set('Authorization', `Bearer ${admin.token}`)
        .send({ name: 'Brand New Dish', categoryId: cat.id, basePrice: 9.5, image: '/x.jpg' }).expect(201);
      expect(res.body.rating).toBeNull();
      expect(res.body.reviewCount).toBe(0);
      expect(res.body.orderCountBadge).toBeNull();
      const audit = fake.__tables.auditLog.find((l: any) => l.action === 'CREATED_MENU_ITEM');
      expect(audit.userId).toBe(admin.user.id);
    });

    it('the unauthenticated session-token minting endpoint is gone', async () => {
      await request(http).post(`${API}/auth/session-token`).send({ userId: 'anyone' }).expect(404);
    });

    it('the legacy /support/chat no longer discloses order details', async () => {
      const { order } = await placePaidOrder('legacy@example.test');
      const res = await request(http).post(`${API}/support/chat`).send({ message: `status of ${order.orderNumber}` }).expect(201);
      expect(JSON.stringify(res.body)).not.toContain(order.orderNumber);
      expect(JSON.stringify(res.body)).not.toMatch(/Current Stage/);
    });
  });
});
