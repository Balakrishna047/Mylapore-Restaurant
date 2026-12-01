/**
 * Regression tests for the 2026-11-24 security audit fixes.
 * They exercise the REAL classes (not re-implemented copies of their logic).
 */
import { ForbiddenException, BadRequestException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { AgentforceApiKeyGuard } from '../common/agentforce-api-key.guard';
import { OrdersService, STAFF_ROLES } from '../orders/orders.service';
import { PaymentsController } from '../payments/payments.controller';
import { StripeAdapter } from '../payments/stripe.adapter';
import { ChatService } from '../chat/chat.service';
import { DisplayBlockService } from '../chat/display-block.service';
import { SalesforceAgentService } from '../chat/salesforce-agent.service';
import { SalesforceAdapter } from '../integrations/salesforce.adapter';
import { AllExceptionsFilter } from '../common/http-exception.filter';

const policyMock: any = {
  getText: jest.fn().mockResolvedValue(null),
  refundPolicyText: jest.fn().mockResolvedValue('• tiers from config'),
  contactLine: jest.fn().mockResolvedValue('please email **help@example.test**')
};
const agentMock: any = { isConfigured: () => false, sendTurn: jest.fn() };
const adapterMock: any = { createServiceCase: jest.fn().mockResolvedValue({ salesforceCaseId: null }) };
const makeChat = (prisma: any) => new ChatService(prisma, new DisplayBlockService(prisma), policyMock, agentMock, adapterMock);

const ctxWithHeaders = (headers: Record<string, string>) =>
  ({ switchToHttp: () => ({ getRequest: () => ({ headers }) }) }) as any;

describe('Security fixes', () => {
  const savedEnv = { ...process.env };
  afterEach(() => {
    process.env = { ...savedEnv };
  });

  describe('AgentforceApiKeyGuard (/agent/*)', () => {
    const guard = new AgentforceApiKeyGuard();
    const OLD_PUBLIC_DEFAULT = 'mylapore-agentforce-secret-key-2026';

    it('rejects every call when no key is configured (fail closed)', () => {
      delete process.env.AGENTFORCE_API_KEY;
      delete process.env.X_GATEWAY_AUTH;
      expect(() => guard.canActivate(ctxWithHeaders({ 'x-agentforce-api-key': OLD_PUBLIC_DEFAULT }))).toThrow(UnauthorizedException);
    });

    it('no longer accepts the key that was published in the repository', () => {
      process.env.AGENTFORCE_API_KEY = 'k'.repeat(32);
      expect(() => guard.canActivate(ctxWithHeaders({ 'x-agentforce-api-key': OLD_PUBLIC_DEFAULT }))).toThrow(UnauthorizedException);
    });

    it('accepts the configured key', () => {
      process.env.AGENTFORCE_API_KEY = 'k'.repeat(32);
      expect(guard.canActivate(ctxWithHeaders({ 'x-agentforce-api-key': 'k'.repeat(32) }))).toBe(true);
    });
  });

  describe('Order access control', () => {
    const findFirst = jest.fn();
    const findMany = jest.fn();
    const prisma: any = { order: { findFirst, findMany } };
    const service = new OrdersService(prisma, {} as any, {} as any, {} as any, {} as any, {} as any);
    const guestOrder = { id: 'o-guest', userId: null, guestEmail: 'Guest@Example.com', orderNumber: 'MYL-2026-1001' };
    const memberOrder = { id: 'o-member', userId: 'u-1', guestEmail: 'member@example.com', orderNumber: 'MYL-2026-1002' };

    beforeEach(() => {
      process.env.JWT_SECRET = 'test-secret-for-order-tokens';
      jest.clearAllMocks();
    });

    it('lets staff (including CUSTOMER_SUPPORT), the owner, the checkout token and the guest email through; nobody else', async () => {
      expect(STAFF_ROLES).toContain('CUSTOMER_SUPPORT');
      expect(STAFF_ROLES).not.toContain('SUPPORT_AGENT');
      expect(service.canAccessOrder(memberOrder, { user: { id: 'staff', role: 'CUSTOMER_SUPPORT' } })).toBe(true);
      expect(service.canAccessOrder(memberOrder, { user: { id: 'staff', role: 'KITCHEN_MANAGER' } })).toBe(true);
      expect(service.canAccessOrder(memberOrder, { user: { id: 'u-1', role: 'CUSTOMER' } })).toBe(true);
      expect(service.canAccessOrder(memberOrder, { user: { id: 'u-2', role: 'CUSTOMER' } })).toBe(false);
      expect(service.canAccessOrder(memberOrder, {})).toBe(false);

      const token = service.issueOrderAccessToken(guestOrder.id);
      expect(service.canAccessOrder(guestOrder, { accessToken: token })).toBe(true);
      expect(service.canAccessOrder(guestOrder, { accessToken: service.issueOrderAccessToken('other-order') })).toBe(false);
      expect(service.canAccessOrder(guestOrder, { email: ' guest@example.com ' })).toBe(true);
      expect(service.canAccessOrder(guestOrder, { email: 'someone@else.com' })).toBe(false);

      // GET /orders/:idOrNumber?email= must NOT mint a 30-day mutation accessToken
      findFirst.mockResolvedValue({ ...guestOrder, status: 'CONFIRMED', payments: [], items: [], history: [], refunds: [] });
      const fetched: any = await service.getOrderForRequester(guestOrder.orderNumber, { email: 'guest@example.com' });
      expect(fetched.accessToken).toBeUndefined();
    });

    it('does not let a guest email unlock an order that belongs to an account', () => {
      expect(service.canAccessOrder(memberOrder, { email: 'member@example.com' })).toBe(false);
    });

    it('returns no orders to anonymous callers and never queries the database', async () => {
      await expect(service.listOrdersForRequester({})).resolves.toEqual([]);
      expect(findMany).not.toHaveBeenCalled();
    });

    it('answers "not found" (no existence oracle) when cancelling an order you do not own', async () => {
      findFirst.mockResolvedValue(memberOrder);
      await expect(service.cancelOrderForRequester('o-member', { user: { id: 'u-2', role: 'CUSTOMER' } }, 'x')).rejects.toThrow(NotFoundException);
    });
  });

  describe('Payments', () => {
    it('refuses demo confirmation once Stripe is configured', async () => {
      const confirm = jest.fn();
      const ctrl = new PaymentsController({ confirmOrderPayment: confirm } as any, { isSimulated: () => false } as any);
      await expect(ctrl.testConfirm('pi_sim_1_2')).rejects.toThrow(ForbiddenException);
      expect(confirm).not.toHaveBeenCalled();
    });

    it('in demo mode only confirms simulated intents', async () => {
      const confirm = jest.fn();
      const ctrl = new PaymentsController({ confirmOrderPayment: confirm } as any, { isSimulated: () => true } as any);
      await expect(ctrl.testConfirm('pi_3Real123')).rejects.toThrow(BadRequestException);
      await ctrl.testConfirm('pi_sim_1732420000000_42');
      expect(confirm).toHaveBeenCalledWith('pi_sim_1732420000000_42');
    });

    it('never trusts a webhook while Stripe is not configured', () => {
      delete process.env.STRIPE_SECRET_KEY;
      const adapter = new StripeAdapter();
      expect(() => adapter.verifyWebhookSignature(Buffer.from('{"type":"payment_intent.succeeded"}'), 'sig')).toThrow();
    });
  });

  describe('Chat never reads or changes orders', () => {
    const orderSpy = { findUnique: jest.fn(), update: jest.fn(), findFirst: jest.fn() };
    const prisma: any = { order: orderSpy, supportTicket: { create: jest.fn() } };
    const chat = makeChat(prisma);

    it.each(['cancel my order MYL-2026-1001', 'where is my order MYL-2026-1001', 'track order ORD-MYL-101'])(
      '"%s" is redirected to the order page',
      async (q) => {
        const res = await (chat as any).processTurnIntent('sess', 'turn', 'req', q);
        expect(res.agentText).toMatch(/can't (cancel|look up)/);
        expect(res.agentText).not.toMatch(/Cancelled Successfully|Refund Entitlement/);
        expect(orderSpy.findUnique).not.toHaveBeenCalled();
        expect(orderSpy.update).not.toHaveBeenCalled();
      }
    );

    it('does not claim a Service Cloud case exists', async () => {
      prisma.supportTicket.create.mockResolvedValue({ id: 't1' });
      const res = await (chat as any).processTurnIntent('sess', 'turn', 'req', 'my food arrived damaged, I want to speak with someone');
      expect(res.agentText).not.toMatch(/Registered in Service Cloud/);
      expect(prisma.supportTicket.create.mock.calls[0][0].data.customerEmail).not.toBe('support@mylaporeexpress.com');
      expect(res.agentText).not.toMatch(/\(925\)/);
      expect(res.agentText).toContain('help@example.test');
    });
  });

  describe('Step 6B Resilience & Error Sanitation', () => {
    const originalFetch = global.fetch;
    afterEach(() => {
      global.fetch = originalFetch;
    });

    it('AllExceptionsFilter strips query strings (?email= & ?t=) from response path', () => {
      const json = jest.fn();
      const res = { status: jest.fn().mockReturnValue({ json }) };
      const host: any = {
        switchToHttp: () => ({
          getResponse: () => res,
          getRequest: () => ({ url: '/api/v1/orders/MYL-2026-1001?email=secret@user.test&t=tok123', method: 'GET' })
        })
      };
      new AllExceptionsFilter().catch(new Error('db oops'), host);
      expect(json.mock.calls[0][0].path).toBe('/api/v1/orders/MYL-2026-1001');
      expect(JSON.stringify(json.mock.calls[0][0])).not.toContain('secret@user.test');
      expect(JSON.stringify(json.mock.calls[0][0])).not.toContain('tok123');
    });

    it('SalesforceAgentService invalidates OAuth token and retries once on 401, passing AbortSignal', async () => {
      process.env.SALESFORCE_ENABLED = 'true';
      process.env.SALESFORCE_INSTANCE_URL = 'https://sf.example.test';
      process.env.SALESFORCE_CLIENT_ID = 'cid';
      process.env.SALESFORCE_CLIENT_SECRET = 'csec';
      process.env.SALESFORCE_AGENT_ID = 'agent-1';

      const updateSpy = jest.fn().mockResolvedValue({ agentSequence: 1 });
      const prisma: any = {
        chatSession: {
          findUnique: jest.fn().mockResolvedValue({
            sessionToken: 's-tok',
            agentSessionId: 'sf-sess-1',
            agentSessionStartedAt: new Date()
          }),
          update: updateSpy
        }
      };

      let oauthCount = 0;
      const seenAuths: string[] = [];
      let seenSignal: AbortSignal | undefined;
      global.fetch = jest.fn().mockImplementation(async (url: string, init: any) => {
        if (url.includes('/services/oauth2/token')) {
          oauthCount += 1;
          return new Response(JSON.stringify({ access_token: `tok-${oauthCount}`, expires_in: 3600 }), { status: 200 });
        }
        seenAuths.push(init?.headers?.Authorization);
        seenSignal = init?.signal;
        if (seenAuths.length === 1) {
          return new Response('Unauthorized', { status: 401 });
        }
        return new Response(JSON.stringify({ messages: [{ message: 'Hello from Agentforce' }] }), { status: 200 });
      }) as any;

      const svc = new SalesforceAgentService(prisma);
      const controller = new AbortController();
      const reply = await svc.sendTurn(
        { sessionToken: 's-tok', sessionRef: 'sref_1', turnToken: 'a'.repeat(64), signal: controller.signal },
        'Hi'
      );

      expect(reply?.text).toBe('Hello from Agentforce');
      expect(oauthCount).toBe(2);
      expect(seenAuths).toEqual(['Bearer tok-1', 'Bearer tok-2']);
      expect(seenSignal).toBe(controller.signal);
    });

    it('SalesforceAgentService clears agentSessionId when agent response text is empty', async () => {
      process.env.SALESFORCE_ENABLED = 'true';
      process.env.SALESFORCE_INSTANCE_URL = 'https://sf.example.test';
      process.env.SALESFORCE_CLIENT_ID = 'cid';
      process.env.SALESFORCE_CLIENT_SECRET = 'csec';
      process.env.SALESFORCE_AGENT_ID = 'agent-1';

      const updateSpy = jest.fn().mockResolvedValue({ agentSequence: 2 });
      const prisma: any = {
        chatSession: {
          findUnique: jest.fn().mockResolvedValue({
            sessionToken: 's-tok',
            agentSessionId: 'sf-sess-1',
            agentSessionStartedAt: new Date()
          }),
          update: updateSpy
        }
      };

      global.fetch = jest.fn().mockImplementation(async (url: string) => {
        if (url.includes('/services/oauth2/token')) {
          return new Response(JSON.stringify({ access_token: 'tok-1' }), { status: 200 });
        }
        return new Response(JSON.stringify({ messages: [{ message: '   ' }] }), { status: 200 });
      }) as any;

      const svc = new SalesforceAgentService(prisma);
      const reply = await svc.sendTurn(
        { sessionToken: 's-tok', sessionRef: 'sref_1', turnToken: 'a'.repeat(64) },
        'Hi'
      );
      expect(reply).toBeNull();
      expect(updateSpy).toHaveBeenLastCalledWith({
        where: { sessionToken: 's-tok' },
        data: { agentSessionId: null, agentSequence: 0, agentSessionStartedAt: null }
      });
    });

    it('SalesforceAdapter invalidates OAuth token and retries once on 401 during Case creation', async () => {
      process.env.SALESFORCE_ENABLED = 'true';
      process.env.SALESFORCE_INSTANCE_URL = 'https://sf.example.test';
      process.env.SALESFORCE_CLIENT_ID = 'cid';
      process.env.SALESFORCE_CLIENT_SECRET = 'csec';

      let oauthCount = 0;
      const seenAuths: string[] = [];
      global.fetch = jest.fn().mockImplementation(async (url: string, init: any) => {
        if (url.includes('/services/oauth2/token')) {
          oauthCount += 1;
          return new Response(JSON.stringify({ access_token: `case-tok-${oauthCount}` }), { status: 200 });
        }
        seenAuths.push(init?.headers?.Authorization);
        if (seenAuths.length === 1) {
          return new Response('Invalid Session', { status: 401 });
        }
        return new Response(JSON.stringify({ id: '500xx000001ABC' }), { status: 201 });
      }) as any;

      const adapter = new SalesforceAdapter();
      const res = await adapter.createServiceCase({
        subject: 'Help',
        description: 'Desc',
        customerEmail: 'a@b.test',
        customerName: 'Guest'
      });

      expect(res.salesforceCaseId).toBe('500xx000001ABC');
      expect(oauthCount).toBe(2);
      expect(seenAuths).toEqual(['Bearer case-tok-1', 'Bearer case-tok-2']);
    });
  });
});
