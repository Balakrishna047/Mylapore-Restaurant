import { ChatService } from './chat.service';
import { DisplayBlockService } from './display-block.service';
import { SalesforceEnhancedChatService } from './salesforce-enhanced-chat.service';
import { SupportService } from '../support/support.service';
import { SalesforceAdapter } from '../integrations/salesforce.adapter';

const policyMock: any = {
  getText: jest.fn().mockResolvedValue(null),
  refundPolicyText: jest.fn().mockResolvedValue('• tiers from config'),
  contactLine: jest.fn().mockResolvedValue('please email **help@example.test**')
};
const agentMock: any = { isConfigured: () => false, sendTurn: jest.fn() };
const adapterMock: any = {
  createServiceCase: jest.fn().mockResolvedValue({ salesforceCaseId: null }),
  linkMessagingSessionToCase: jest.fn().mockResolvedValue(true)
};
const makeChat = (prisma: any) => new ChatService(prisma, new DisplayBlockService(prisma), policyMock, agentMock, adapterMock);

describe('ChatService (Chat BFF)', () => {
  let chatService: ChatService;
  let mockPrisma: any;
  let displayBlockService: DisplayBlockService;

  beforeEach(() => {
    mockPrisma = {
      chatSession: {
        findUnique: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockImplementation((args) => Promise.resolve({
          id: 'sess-123',
          sessionToken: args.data.sessionToken,
          outletId: args.data.outletId,
          status: 'ACTIVE',
          turns: []
        }))
      },
      chatTurn: {
        create: jest.fn().mockImplementation((args) => Promise.resolve({
          id: 'turn-123',
          ...args.data
        })),
        update: jest.fn().mockResolvedValue({ id: 'turn-123', status: 'COMPLETED' }),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      chatDisplayBlock: {
        create: jest.fn().mockImplementation((args) => Promise.resolve({
          id: 'block-123',
          ...args.data,
          createdAt: new Date(),
          expiresAt: new Date()
        })),
        findMany: jest.fn().mockResolvedValue([])
      },
      menuCategory: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'cat-1',
            name: 'Breakfast Tiffins',
            slug: 'breakfast-tiffins',
            icon: '🥞',
            _count: { menuItems: 3 }
          }
        ]),
        findUnique: jest.fn()
      },
      menuItem: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'item-1',
            slug: 'mysore-masala-dosa',
            name: 'Mysore Masala Dosa',
            description: 'Crispy fermented crepe with spicy red chutney',
            basePrice: 12.99,
            image: '/images/dishes/dosa.jpg',
            dietaryTags: JSON.stringify(['VEGETARIAN', 'VEGAN']),
            spiceLevel: 'MEDIUM',
            allergens: JSON.stringify([]),
            ingredients: JSON.stringify(['Rice', 'Lentils', 'Potato', 'Ghee']),
            nutritionServing: '1 dosa',
            reheatingInstructions: 'Heat on skillet for 2 mins',
            isBlastChilled: true,
            category: { name: 'Breakfast Tiffins' }
          }
        ]),
        findUnique: jest.fn()
      }
    };

    displayBlockService = new DisplayBlockService(mockPrisma);
    chatService = makeChat(mockPrisma);
    process.env.SALESFORCE_ENABLED = 'false';
  });

  it('should initialize a new guest session with deterministic welcome message and categories', async () => {
    const session = await chatService.createOrResumeSession();

    expect(session.sessionToken).toBeDefined();
    expect(session.welcomeMessage).toContain('Namaskaram');
    expect(session.displayBlocks).toHaveLength(1);
    expect(session.displayBlocks[0].type).toBe('category_buttons');
  });

  it('should execute a turn for dish detail inquiry and return verified display blocks', async () => {
    mockPrisma.chatSession.findUnique.mockResolvedValue({
      id: 'sess-123',
      sessionToken: 'test-token',
      status: 'ACTIVE',
      turns: []
    });

    const turn = await chatService.executeTurn('test-token', 'Tell me about Mysore Masala Dosa ingredients and details');

    expect(turn.turnId).toBe('turn-123');
    expect(turn.agentText).toContain('Mysore Masala Dosa');
    expect(turn.displayBlocks).toHaveLength(1);
    expect(turn.displayBlocks[0].type).toBe('menu_item_detail');
    expect(turn.displayBlocks[0].payload.name).toBe('Mysore Masala Dosa');
    expect(turn.displayBlocks[0].payload.priceFormatted).toBe('$12.99');
  });

  it('should search dishes on dietary filter inquiry (vegan)', async () => {
    mockPrisma.chatSession.findUnique.mockResolvedValue({
      id: 'sess-123',
      sessionToken: 'test-token',
      status: 'ACTIVE',
      turns: []
    });

    const turn = await chatService.executeTurn('test-token', 'Show me vegan options');

    expect(turn.agentText).toContain('VEGAN');
    expect(turn.displayBlocks).toHaveLength(1);
    expect(turn.displayBlocks[0].type).toBe('menu_item_list');
    expect(turn.displayBlocks[0].payload.items).toHaveLength(1);
  });

  it('returns actual executionMode on initSession when Agentforce is configured', async () => {
    const sfAgent: any = { isConfigured: () => true, sendTurn: jest.fn() };
    const chatWithSf = new ChatService(mockPrisma, displayBlockService, policyMock, sfAgent, adapterMock);
    const session = await chatWithSf.createOrResumeSession();
    expect(session.executionMode).toBe('AGENTFORCE');
  });

  it('filters out unavailable dishes and does not trigger Support Case for "are you an AI agent?"', async () => {
    mockPrisma.chatSession.findUnique.mockResolvedValue({
      id: 'sess-123',
      sessionToken: 'test-token',
      status: 'ACTIVE',
      turns: []
    });
    mockPrisma.supportTicket = { create: jest.fn() };

    const turn = await chatService.executeTurn('test-token', 'are you an AI agent?');
    expect(mockPrisma.supportTicket.create).not.toHaveBeenCalled();
    expect(mockPrisma.menuItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { isAvailable: true } })
    );
    expect(turn.executionMode).toBe('SIMPLE_MENU');
  });

  it('builds menu_item_detail block in AGENTFORCE mode for single-dish allergen/detail inquiries', async () => {
    mockPrisma.chatSession.findUnique.mockResolvedValue({
      id: 'sess-123',
      sessionToken: 'test-token',
      status: 'ACTIVE',
      turns: []
    });
    const sfAgent: any = {
      isConfigured: () => true,
      sendTurn: jest.fn().mockResolvedValue({
        text: 'Allergens for Mysore Masala Dosa have not been reviewed.',
        actionResults: [{ itemDetails: 'ALLERGENS_NOT_REVIEWED', slug: 'mysore-masala-dosa' }]
      })
    };
    const chatWithSf = new ChatService(mockPrisma, displayBlockService, policyMock, sfAgent, adapterMock);
    const turn = await chatWithSf.executeTurn('test-token', 'What allergens are in Mysore Masala Dosa?');

    expect(turn.executionMode).toBe('AGENTFORCE');
    expect(turn.displayBlocks).toHaveLength(1);
    expect(turn.displayBlocks[0].type).toBe('menu_item_detail');
    expect(turn.displayBlocks[0].payload.name).toBe('Mysore Masala Dosa');
    expect(turn.displayBlocks[0].payload.allergensReviewed).toBe(false);
    expect(turn.displayBlocks[0].catalogVersion).not.toBe('v1.0.0-pilot');
  });

  it('derives catalogVersion dynamically in persistDisplayBlocks (never v1.0.0-pilot)', async () => {
    mockPrisma.menuItem.findFirst = jest.fn().mockResolvedValue({ updatedAt: new Date('2026-11-28T10:00:00Z') });
    const persisted = await displayBlockService.persistDisplayBlocks('sess-1', 'turn-1', 'req-1', [
      { type: 'category_buttons', payload: { categories: [] } }
    ]);
    expect(persisted[0].catalogVersion).toBe('live-2026-11-28');
  });

  it('greets authenticated users by name with isAuthenticated=true and passes identity into Agentforce turns', async () => {
    mockPrisma.user = {
      findUnique: jest.fn().mockResolvedValue({ id: 'user-1', name: 'Ananya', email: 'ananya@example.com' })
    };
    mockPrisma.chatSession.findUnique.mockResolvedValue(null);

    const sendTurn = jest.fn().mockResolvedValue({
      text: 'Your active order MYL-2026-1001 is CONFIRMED.',
      actionResults: []
    });
    const sfAgent: any = { isConfigured: () => true, sendTurn };
    const chatWithSf = new ChatService(mockPrisma, displayBlockService, policyMock, sfAgent, adapterMock);

    const session = await chatWithSf.createOrResumeSession(undefined, 'outlet-mylapore-001', {
      id: 'user-1',
      name: 'Ananya',
      email: 'ananya@example.com'
    });
    expect(session.isAuthenticated).toBe(true);
    expect(session.customerName).toBe('Ananya');
    expect(session.customerEmail).toBe('ananya@example.com');
    expect(session.welcomeMessage).toContain('Vanakkam, Ananya!');

    const guestSession = await chatWithSf.createOrResumeSession();
    expect(guestSession.isAuthenticated).toBe(false);
    expect(guestSession.customerName).toBeNull();
    expect(guestSession.welcomeMessage).toContain('Namaskaram!');

    mockPrisma.chatSession.findUnique.mockResolvedValue({
      id: 'sess-123',
      sessionToken: 'auth-token',
      userId: 'user-1',
      user: { id: 'user-1', name: 'Ananya', email: 'ananya@example.com' },
      status: 'ACTIVE',
      turns: []
    });

    const policyTurn = await chatWithSf.executeTurn('auth-token', 'What are your kitchen hours and cancellation policy?');
    expect(policyTurn.executionMode).toBe('AGENTFORCE');
    expect(sendTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        isAuthenticated: true,
        customerName: 'Ananya',
        customerEmail: 'ananya@example.com'
      }),
      'What are your kitchen hours and cancellation policy?'
    );
  });

  it('falls back to PolicyService and cancel deflection in SIMPLE_MENU when Salesforce is disabled or returns null', async () => {
    mockPrisma.chatSession.findUnique.mockResolvedValue({
      id: 'sess-123',
      sessionToken: 'test-token',
      status: 'ACTIVE',
      turns: []
    });

    const disabledTurn = await chatService.executeTurn('test-token', 'What are your kitchen hours and cancellation policy?');
    expect(disabledTurn.executionMode).toBe('SIMPLE_MENU');
    expect(disabledTurn.agentText).toContain('Cancellation & Refund Policy');
    expect(disabledTurn.agentText).toContain('tiers from config');

    const disabledCancelTurn = await chatService.executeTurn('test-token', 'Please cancel my order ORD-12345');
    expect(disabledCancelTurn.executionMode).toBe('SIMPLE_MENU');
    expect(disabledCancelTurn.agentText).toContain("can't cancel orders in chat");

    const failingAgent: any = { isConfigured: () => true, sendTurn: jest.fn().mockResolvedValue(null) };
    const chatWithFailingSf = new ChatService(mockPrisma, displayBlockService, policyMock, failingAgent, adapterMock);
    const fallbackTurn = await chatWithFailingSf.executeTurn('test-token', 'What are your kitchen hours and cancellation policy?');
    expect(fallbackTurn.executionMode).toBe('SIMPLE_MENU');
    expect(fallbackTurn.agentText).toContain('Cancellation & Refund Policy');
    expect(failingAgent.sendTurn).toHaveBeenCalledTimes(1);
  });

  it('auto-connects Enhanced Chat executive session when Agentforce escalates after creating a case', async () => {
    mockPrisma.chatSession.findUnique.mockResolvedValue({
      id: 'sess-123',
      sessionToken: 'test-token',
      status: 'ACTIVE',
      userId: 'user-1',
      user: { id: 'user-1', name: 'Ananya', email: 'ananya@example.com' },
      turns: []
    });

    const escalatingAgent: any = {
      isConfigured: () => true,
      sendTurn: jest.fn().mockResolvedValue({
        text: 'I have logged Case 00001045 and am transferring you to a customer executive now.',
        actionResults: [],
        escalateRequested: true
      })
    };
    const enhancedChatMock: any = {
      isConfigured: () => true,
      startExecutiveSession: jest.fn().mockResolvedValue({
        connected: true,
        conversationId: 'conv-miaw-001',
        channel: 'Mylapore_Enhanced_Chat',
        queue: 'Mylapore_Support_Queue'
      })
    };

    const service = new ChatService(
      mockPrisma,
      displayBlockService,
      policyMock,
      escalatingAgent,
      adapterMock,
      enhancedChatMock
    );
    const turn = await service.executeTurn('test-token', 'Create a case and connect me to a customer executive');

    expect(turn.executionMode).toBe('AGENTFORCE');
    expect(turn.executiveConnected).toBe(true);
    expect(turn.executiveConversationId).toBe('conv-miaw-001');
    expect(enhancedChatMock.startExecutiveSession).toHaveBeenCalledWith(
      'sess-123',
      expect.objectContaining({
        customerName: 'Ananya',
        customerEmail: 'ananya@example.com',
        caseNumber: '00001045'
      })
    );
  });

  it('connects live customer executive explicitly with recent conversation summary', async () => {
    mockPrisma.chatSession.findUnique.mockResolvedValue({
      id: 'sess-123',
      sessionToken: 'test-token',
      status: 'ACTIVE',
      user: { id: 'user-1', name: 'Bala', email: 'bala@example.com' },
      turns: [{ userQuery: 'My sambar spilled', agentText: 'Logged Case 00001046' }]
    });

    const enhancedChatMock: any = {
      isConfigured: () => true,
      startExecutiveSession: jest.fn().mockResolvedValue({
        connected: true,
        conversationId: 'conv-miaw-002',
        channel: 'Mylapore_Enhanced_Chat',
        queue: 'Mylapore_Support_Queue'
      })
    };

    const service = new ChatService(mockPrisma, displayBlockService, policyMock, agentMock, adapterMock, enhancedChatMock);
    const result = await service.connectExecutive('test-token', {
      reason: 'Customer requested live executive'
    });

    expect(result.connected).toBe(true);
    expect(result.conversationId).toBe('conv-miaw-002');
    expect(adapterMock.linkMessagingSessionToCase).toHaveBeenCalledWith('conv-miaw-002', '00001046');
    expect(enhancedChatMock.startExecutiveSession).toHaveBeenCalledWith(
      'sess-123',
      expect.objectContaining({
        customerName: 'Bala',
        customerEmail: 'bala@example.com',
        caseNumber: '00001046',
        reason: 'Customer requested live executive',
        summary: expect.stringContaining('My sambar spilled')
      })
    );
  });

  it('auto-connects Enhanced Chat when Agentforce logs a CaseNumber on a compound executive-connect prompt', async () => {
    mockPrisma.chatSession.findUnique.mockResolvedValue({
      id: 'sess-123',
      sessionToken: 'test-token',
      status: 'ACTIVE',
      userId: 'user-1',
      user: { id: 'user-1', name: 'Meera', email: 'meera@example.com' },
      turns: []
    });

    const caseOnlyAgent: any = {
      isConfigured: () => true,
      sendTurn: jest.fn().mockResolvedValue({
        text: 'Your support case 00001047 has been created. Connecting you now.',
        actionResults: [],
        escalateRequested: false
      })
    };
    const enhancedChatMock: any = {
      isConfigured: () => true,
      startExecutiveSession: jest.fn().mockResolvedValue({
        connected: true,
        conversationId: 'conv-miaw-003',
        channel: 'Mylapore_Enhanced_Chat',
        queue: 'Mylapore_Support_Queue'
      })
    };

    const service = new ChatService(mockPrisma, displayBlockService, policyMock, caseOnlyAgent, adapterMock, enhancedChatMock);
    const turn = await service.executeTurn('test-token', 'Please create a support case and connect me with a customer executive.');

    expect(turn.agentText).toContain('00001047');
    expect(turn.executiveConnected).toBe(true);
    expect(turn.executiveConversationId).toBe('conv-miaw-003');
    expect(adapterMock.linkMessagingSessionToCase).toHaveBeenCalledWith('conv-miaw-003', '00001047');
    expect(enhancedChatMock.startExecutiveSession).toHaveBeenCalledWith(
      'sess-123',
      expect.objectContaining({
        customerName: 'Meera',
        customerEmail: 'meera@example.com',
        caseNumber: '00001047'
      })
    );
  });

  it('requires explicit SALESFORCE_MIAW_* env vars and never falls back to hardcoded org values', () => {
    const prev = {
      enabled: process.env.SALESFORCE_MIAW_ENABLED,
      scrt: process.env.SALESFORCE_MIAW_SCRT_URL,
      org: process.env.SALESFORCE_MIAW_ORG_ID,
      dep: process.env.SALESFORCE_MIAW_DEPLOYMENT_NAME
    };
    try {
      process.env.SALESFORCE_MIAW_ENABLED = 'true';
      delete process.env.SALESFORCE_MIAW_SCRT_URL;
      delete process.env.SALESFORCE_MIAW_ORG_ID;
      delete process.env.SALESFORCE_MIAW_DEPLOYMENT_NAME;

      const miaw = new SalesforceEnhancedChatService();
      expect(miaw.isConfigured()).toBe(false);

      process.env.SALESFORCE_MIAW_SCRT_URL = 'https://example.my.salesforce-scrt.com';
      process.env.SALESFORCE_MIAW_ORG_ID = '00D000000000001AAA';
      process.env.SALESFORCE_MIAW_DEPLOYMENT_NAME = 'Example_Deployment';
      expect(miaw.isConfigured()).toBe(true);
    } finally {
      if (prev.enabled === undefined) delete process.env.SALESFORCE_MIAW_ENABLED;
      else process.env.SALESFORCE_MIAW_ENABLED = prev.enabled;
      if (prev.scrt === undefined) delete process.env.SALESFORCE_MIAW_SCRT_URL;
      else process.env.SALESFORCE_MIAW_SCRT_URL = prev.scrt;
      if (prev.org === undefined) delete process.env.SALESFORCE_MIAW_ORG_ID;
      else process.env.SALESFORCE_MIAW_ORG_ID = prev.org;
      if (prev.dep === undefined) delete process.env.SALESFORCE_MIAW_DEPLOYMENT_NAME;
      else process.env.SALESFORCE_MIAW_DEPLOYMENT_NAME = prev.dep;
    }
  });

  it('persists encrypted MIAW executive tokens in Prisma and resumes on a fresh service instance', async () => {
    const prev = {
      enabled: process.env.SALESFORCE_MIAW_ENABLED,
      scrt: process.env.SALESFORCE_MIAW_SCRT_URL,
      org: process.env.SALESFORCE_MIAW_ORG_ID,
      dep: process.env.SALESFORCE_MIAW_DEPLOYMENT_NAME,
      hmac: process.env.CHAT_HMAC_SECRET
    };
    const origFetch = global.fetch;
    try {
      process.env.SALESFORCE_MIAW_ENABLED = 'true';
      process.env.SALESFORCE_MIAW_SCRT_URL = 'https://example.my.salesforce-scrt.com';
      process.env.SALESFORCE_MIAW_ORG_ID = '00D000000000001AAA';
      process.env.SALESFORCE_MIAW_DEPLOYMENT_NAME = 'Example_Deployment';
      process.env.CHAT_HMAC_SECRET = 'test-hmac-secret-for-encryption-0123456789';

      let storedRow: any = null;
      const sharedPrisma: any = {
        chatSession: {
          update: jest.fn().mockImplementation(async ({ data }) => {
            storedRow = { ...data };
            return storedRow;
          }),
          findUnique: jest.fn().mockImplementation(async () => storedRow)
        }
      };

      const fetchMock = jest
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ accessToken: 'secret-miaw-jwt-token' })
        })
        .mockResolvedValueOnce({ ok: true, json: async () => ({}) })
        .mockResolvedValueOnce({ ok: true, json: async () => ({}) })
        .mockResolvedValueOnce({ ok: true, json: async () => ({}) });
      global.fetch = fetchMock as any;

      const writerService = new SalesforceEnhancedChatService(sharedPrisma);
      const started = await writerService.startExecutiveSession('sess-db-1', {
        customerName: 'Asha',
        customerEmail: 'asha@example.com'
      });

      expect(started.connected).toBe(true);
      expect(started.conversationId).toBeTruthy();
      expect(storedRow?.execAccessToken).toMatch(/^enc:v1:/);
      expect(storedRow?.execAccessToken).not.toContain('secret-miaw-jwt-token');

      // Simulate cold instance / different replica with empty in-memory Map
      const readerService = new SalesforceEnhancedChatService(sharedPrisma);
      const resumedConvId = await readerService.getActiveConversationId('sess-db-1');
      expect(resumedConvId).toBe(started.conversationId);

      const sent = await readerService.sendCustomerMessage('sess-db-1', 'Hello after reload');
      expect(sent.sent).toBe(true);
      expect(sent.conversationId).toBe(started.conversationId);
    } finally {
      global.fetch = origFetch;
      if (prev.enabled === undefined) delete process.env.SALESFORCE_MIAW_ENABLED;
      else process.env.SALESFORCE_MIAW_ENABLED = prev.enabled;
      if (prev.scrt === undefined) delete process.env.SALESFORCE_MIAW_SCRT_URL;
      else process.env.SALESFORCE_MIAW_SCRT_URL = prev.scrt;
      if (prev.org === undefined) delete process.env.SALESFORCE_MIAW_ORG_ID;
      else process.env.SALESFORCE_MIAW_ORG_ID = prev.org;
      if (prev.dep === undefined) delete process.env.SALESFORCE_MIAW_DEPLOYMENT_NAME;
      else process.env.SALESFORCE_MIAW_DEPLOYMENT_NAME = prev.dep;
      if (prev.hmac === undefined) delete process.env.CHAT_HMAC_SECRET;
      else process.env.CHAT_HMAC_SECRET = prev.hmac;
    }
  });

  it('returns executiveConnected and executiveConversationId when resuming an active executive chat session', async () => {
    mockPrisma.chatSession.findUnique.mockResolvedValue({
      id: 'sess-exec-1',
      sessionToken: 'resume-exec-token',
      outletId: 'outlet-mylapore-001',
      status: 'ACTIVE',
      userId: null,
      user: null,
      cartToken: 'guest_valid_token_1234567890123456'
    });
    const enhancedChatMock: any = {
      getActiveConversationId: jest.fn().mockResolvedValue('conv-miaw-db-1')
    };

    const service = new ChatService(mockPrisma, displayBlockService, policyMock, agentMock, adapterMock, enhancedChatMock);
    const resumed = await service.createOrResumeSession('resume-exec-token');

    expect(resumed.executiveConnected).toBe(true);
    expect(resumed.executiveConversationId).toBe('conv-miaw-db-1');
  });

  it('returns friendly salesforceCaseNumber on SupportService.createSupportTicket when Case creation succeeds', async () => {
    const prismaSupport: any = {
      supportTicket: {
        create: jest.fn().mockImplementation(async ({ data }) => ({ id: 'tkt-1', ...data }))
      }
    };
    const sfSupportAdapter: any = {
      createServiceCase: jest.fn().mockResolvedValue({ salesforceCaseId: '500gK00000ABC123QAQ' }),
      getCaseNumberById: jest.fn().mockResolvedValue('00001055')
    };
    const outboxMock: any = { emitEvent: jest.fn().mockResolvedValue(undefined) };

    const support = new SupportService(prismaSupport, sfSupportAdapter, outboxMock);
    const created = await support.createSupportTicket({
      customerName: 'Bala',
      customerEmail: 'bala@example.com',
      subject: 'Missing Chutney',
      description: 'Please send extra chutney'
    });

    expect(created.salesforceCaseId).toBe('500gK00000ABC123QAQ');
    expect(created.salesforceCaseNumber).toBe('00001055');
  });

  it('responds instantaneously via fast-path for greetings and category clicks and streams Agentforce deltas on AI queries', async () => {
    mockPrisma.chatSession.findUnique.mockResolvedValue({
      id: 'sess-fast-1',
      sessionToken: 'fast-token',
      status: 'ACTIVE',
      userId: null,
      user: null,
      turns: []
    });

    const sfAgentStream: any = {
      isConfigured: () => true,
      prewarmSession: jest.fn().mockResolvedValue('sf-sess-1'),
      sendTurn: jest.fn(),
      sendTurnStream: jest.fn().mockImplementation(async (_ctx, _query, onDelta) => {
        onDelta?.('Spicy ');
        onDelta?.('dishes include Vathal Kuzhambu.');
        return {
          text: 'Spicy dishes include Vathal Kuzhambu.',
          actionResults: []
        };
      })
    };

    const fastChat = new ChatService(mockPrisma, displayBlockService, policyMock, sfAgentStream, adapterMock);

    // 1. Greeting bypasses LLM round-trip completely
    const hiTurn = await fastChat.executeTurn('fast-token', 'Hi!');
    expect(hiTurn.executionMode).toBe('SIMPLE_MENU');
    expect(hiTurn.agentText).toContain('Namaskaram!');
    expect(hiTurn.displayBlocks[0].type).toBe('category_buttons');
    expect(sfAgentStream.sendTurnStream).not.toHaveBeenCalled();

    // 2. Category selection bypasses LLM round-trip completely
    const catTurn = await fastChat.executeTurn('fast-token', 'Show dishes in Breakfast Tiffins');
    expect(catTurn.executionMode).toBe('SIMPLE_MENU');
    expect(catTurn.agentText).toContain('Breakfast Tiffins');
    expect(sfAgentStream.sendTurnStream).not.toHaveBeenCalled();

    // 3. Open AI query streams chunks live via executeTurnStream
    const chunks: string[] = [];
    const statuses: string[] = [];
    const aiStreamTurn = await fastChat.executeTurnStream('fast-token', 'Recommend a spicy vegan curry', {
      onStatus: (s) => statuses.push(s),
      onChunk: (d) => chunks.push(d)
    });
    expect(statuses).toContain('thinking');
    expect(chunks.join('')).toBe('Spicy dishes include Vathal Kuzhambu.');
    expect(aiStreamTurn.executionMode).toBe('AGENTFORCE');
    expect(aiStreamTurn.agentText).toBe('Spicy dishes include Vathal Kuzhambu.');
  });

  it('restores history and recentCaseNumber on session resume and prevents duplicate support cases', async () => {
    mockPrisma.chatSession.findUnique.mockResolvedValue({
      id: 'sess-case-1',
      sessionToken: 'case-resume-tok',
      outletId: 'outlet-mylapore-001',
      status: 'ACTIVE',
      userId: null,
      user: null,
      cartToken: 'guest_valid_token_1234567890123456',
      turns: [
        {
          id: 't-2',
          turnNumber: 2,
          userQuery: 'Any update?',
          agentText: 'Case 00001055 is still with our support team.',
          createdAt: new Date()
        },
        {
          id: 't-1',
          turnNumber: 1,
          userQuery: 'My sambar spilled',
          agentText: 'Created support case 00001055.',
          createdAt: new Date()
        }
      ]
    });

    const resumed = await chatService.createOrResumeSession('case-resume-tok');
    expect(resumed.recentCaseNumber).toBe('00001055');
    expect(resumed.history).toHaveLength(2);
    expect(resumed.history[0].turnNumber).toBe(1);
    expect(resumed.history[1].turnNumber).toBe(2);

    mockPrisma.supportTicket = { create: jest.fn() };
    const followup = await chatService.executeTurn('case-resume-tok', 'Still waiting on support help for my spilled item');
    expect(mockPrisma.supportTicket.create).not.toHaveBeenCalled();
    expect(followup.agentText).toContain('00001055');
  });

  it('deduplicates repeated SupportService ticket submissions for same email and order/subject within 24h', async () => {
    const prismaDedup: any = {
      order: { findFirst: jest.fn().mockResolvedValue(null) },
      supportTicket: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'tkt-existing',
          customerEmail: 'bala@example.com',
          subject: 'Missing Chutney',
          salesforceCaseId: '500gK00000ABC123QAQ',
          status: 'OPEN'
        }),
        create: jest.fn()
      }
    };
    const sfDedupAdapter: any = {
      createServiceCase: jest.fn(),
      getCaseNumberById: jest.fn().mockResolvedValue('00001055')
    };
    const outboxMock: any = { emitEvent: jest.fn() };

    const support = new SupportService(prismaDedup, sfDedupAdapter, outboxMock);
    const result: any = await support.createSupportTicket({
      customerName: 'Bala',
      customerEmail: 'BALA@example.com',
      subject: 'Missing Chutney',
      description: 'Second submit after closing chat'
    });

    expect(prismaDedup.supportTicket.create).not.toHaveBeenCalled();
    expect(sfDedupAdapter.createServiceCase).not.toHaveBeenCalled();
    expect(result.salesforceCaseNumber).toBe('00001055');
    expect(result.deduplicated).toBe(true);
  });

  it('connects executive using full untruncated turn CaseNumber and hides __sys markers from visible history', async () => {
    const longPrefix = 'A'.repeat(240);
    mockPrisma.chatSession.findUnique.mockResolvedValue({
      id: 'sess-exec-link',
      sessionToken: 'exec-link-tok',
      outletId: 'outlet-mylapore-001',
      status: 'ACTIVE',
      userId: null,
      user: null,
      cartToken: 'guest_valid_token_1234567890123456',
      turns: [
        {
          id: 't-sys',
          turnNumber: 2,
          userQuery: '__sys:executive_case',
          agentText: 'Linked Support Case 00001059',
          createdAt: new Date()
        },
        {
          id: 't-1',
          turnNumber: 1,
          userQuery: 'Missing rasam',
          agentText: `${longPrefix} Support case 00001059 logged.`,
          createdAt: new Date()
        }
      ]
    });

    const enhancedMock: any = {
      startExecutiveSession: jest.fn().mockResolvedValue({
        connected: true,
        conversationId: 'conv-miaw-link-1',
        channel: 'Mylapore_Enhanced_Chat',
        queue: 'Mylapore_Support_Queue'
      })
    };
    const linkAdapter: any = {
      createServiceCase: jest.fn(),
      linkMessagingSessionToCase: jest.fn().mockResolvedValue(true)
    };

    const svc = new ChatService(mockPrisma, displayBlockService, policyMock, agentMock, linkAdapter, enhancedMock);
    const resumed = await svc.createOrResumeSession('exec-link-tok');
    expect(resumed.recentCaseNumber).toBe('00001059');
    expect(resumed.history).toHaveLength(1);
    expect(resumed.history[0].userQuery).toBe('Missing rasam');

    const conn = await svc.connectExecutive('exec-link-tok', { reason: 'Reconnecting after exit' });
    expect(conn.connected).toBe(true);
    expect(linkAdapter.linkMessagingSessionToCase).toHaveBeenCalledWith('conv-miaw-link-1', '00001059');
  });

  it('suppresses dish recipe cards when Agentforce returns order details for "show all details"', async () => {
    mockPrisma.menuItem = {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'item-thali',
          slug: 'mylapore-grand-weekend-thali-feast',
          name: 'Mylapore Grand Weekend Thali Feast',
          description: 'Royal feast',
          basePrice: 19.99,
          image: 'thali.jpg',
          isAvailable: true,
          dietaryTags: '["VEGETARIAN"]',
          spiceLevel: 'MEDIUM',
          isBlastChilled: true,
          category: { id: 'cat-spec', name: 'Specials', slug: 'specials' }
        }
      ])
    };
    const orderAgentMock: any = {
      isConfigured: () => true,
      sendTurn: jest.fn().mockResolvedValue({
        text: 'Here are the details for your active order MYL-2026-1006:\nDelivery Slot: Tomorrow, 12:30 PM - 1:30 PM\nItems: 1 x Mylapore Grand Weekend Thali Feast',
        actionResults: [{ status: 'ACTIVE_LIST', orders: [{ orderNumber: 'MYL-2026-1006' }] }],
        escalateRequested: false
      })
    };
    const svc = new ChatService(mockPrisma, displayBlockService, policyMock, orderAgentMock, adapterMock);
    const res = await (svc as any).processTurnIntent('sess-1', 'turn-1', 'req-1', 'show all details', {
      sessionToken: 't',
      sessionRef: 'ref',
      turnToken: 'tok'
    });
    expect(res.blocks).toEqual([]);
  });

  it('persists executive chat messages (deduped), hides __sys:exec_msg from UI history, and passes prior executive history + active order on reconnect', async () => {
    const storedTurns: any[] = [
      {
        id: 't-1',
        turnNumber: 1,
        userQuery: 'I have a payment issue',
        agentText: 'Created support case 00001059.',
        turnToken: 'tok-1',
        createdAt: new Date()
      }
    ];
    mockPrisma.chatTurn.findFirst = jest.fn().mockImplementation(() => {
      const latest = storedTurns[storedTurns.length - 1];
      return Promise.resolve(latest ? { turnNumber: latest.turnNumber } : null);
    });
    mockPrisma.chatTurn.findMany = jest.fn().mockImplementation(() => Promise.resolve([...storedTurns].reverse()));
    mockPrisma.chatTurn.create = jest.fn().mockImplementation((args) => {
      const row = { id: `turn-${args.data.turnNumber}`, createdAt: new Date(), ...args.data };
      storedTurns.push(row);
      return Promise.resolve(row);
    });
    mockPrisma.order = {
      findFirst: jest.fn().mockResolvedValue({
        orderNumber: 'MYL-2026-1006',
        status: 'PENDING_PAYMENT',
        deliverySlot: 'Tomorrow, 12:30 PM - 1:30 PM',
        total: 29.63
      })
    };
    mockPrisma.chatSession.findUnique.mockImplementation(() =>
      Promise.resolve({
        id: 'sess-reconn-1',
        sessionToken: 'reconn-tok',
        outletId: 'outlet-mylapore-001',
        status: 'ACTIVE',
        userId: 'user-1',
        user: { id: 'user-1', name: 'Balu s', email: 'balu@example.com' },
        cartToken: 'guest_valid_token_1234567890123456',
        turns: [...storedTurns].reverse()
      })
    );

    const enhancedMock: any = {
      startExecutiveSession: jest.fn().mockResolvedValue({
        connected: true,
        conversationId: '11111111-1111-1111-1111-111111111111',
        channel: 'Mylapore_Enhanced_Chat',
        queue: 'Mylapore_Support_Queue'
      }),
      sendCustomerMessage: jest.fn().mockResolvedValue({ sent: true, messageId: 'msg-c1' }),
      pollEntries: jest.fn().mockResolvedValue({
        connected: true,
        conversationId: '11111111-1111-1111-1111-111111111111',
        entries: [
          {
            id: 'entry-e1',
            senderRole: 'EXECUTIVE',
            senderName: 'Sangamreddi B',
            text: 'sure i convert it',
            timestamp: 1000
          }
        ]
      })
    };

    const richAdapter: any = {
      ensureAndLinkCaseForMessagingSession: jest.fn().mockResolvedValue({
        linked: true,
        caseId: '500gK00001bNg7BQAS',
        caseNumber: '00001059'
      })
    };

    const svc = new ChatService(mockPrisma, displayBlockService, policyMock, agentMock, richAdapter, enhancedMock);

    await svc.sendExecutiveMessage('reconn-tok', 'could you possible cod');
    await svc.getExecutiveMessages('reconn-tok', 0);
    // Second poll of same entry must not duplicate __sys:exec_msg
    await svc.getExecutiveMessages('reconn-tok', 0);

    const execMsgTurns = storedTurns.filter((t) => t.userQuery === '__sys:exec_msg');
    expect(execMsgTurns).toHaveLength(2);

    const resumed = await svc.createOrResumeSession('reconn-tok');
    expect(resumed.history).toHaveLength(1);
    expect(resumed.history[0].userQuery).toBe('I have a payment issue');

    const conn = await svc.connectExecutive('reconn-tok', { reason: 'connect with agent' });
    expect(conn.connected).toBe(true);
    expect(enhancedMock.startExecutiveSession).toHaveBeenCalledWith(
      'sess-reconn-1',
      expect.objectContaining({
        customerName: 'Balu s',
        customerEmail: 'balu@example.com',
        caseNumber: '00001059',
        orderSummary: expect.stringContaining('MYL-2026-1006'),
        summary: expect.stringContaining('[Prev Executive Chat] [Sangamreddi B]: sure i convert it')
      })
    );
    expect(richAdapter.ensureAndLinkCaseForMessagingSession).toHaveBeenCalledWith(
      expect.objectContaining({
        customerName: 'Balu s',
        orderNumber: 'MYL-2026-1006',
        caseNumber: '00001059',
        summary: expect.stringContaining('[Prev Executive Chat] [Customer]: could you possible cod')
      })
    );
  });

  it('SalesforceAdapter syncs MessagingEndUser identity (replacing Guest), ContactId, Case Order_Number__c, and CaseComment', async () => {
    const origEnv = { ...process.env };
    process.env.SALESFORCE_ENABLED = 'true';
    process.env.SALESFORCE_INSTANCE_URL = 'https://mylapore.example.salesforce.com';
    process.env.SALESFORCE_CLIENT_ID = 'cid';
    process.env.SALESFORCE_CLIENT_SECRET = 'csec';

    const calls: Array<{ url: string; method: string; body?: any }> = [];
    const origFetch = global.fetch;
    global.fetch = jest.fn().mockImplementation(async (url: string, init?: any) => {
      let parsedBody: any = undefined;
      if (init?.body) {
        try {
          parsedBody = JSON.parse(String(init.body));
        } catch {
          parsedBody = String(init.body);
        }
      }
      calls.push({ url: String(url), method: init?.method || 'GET', body: parsedBody });
      if (String(url).includes('/services/oauth2/token')) {
        return { ok: true, status: 200, json: async () => ({ access_token: 'sf-tok' }) } as any;
      }
      if (String(url).includes('FROM%20Case%20WHERE%20CaseNumber')) {
        return { ok: true, status: 200, json: async () => ({ records: [{ Id: '500000000000001AAA', CaseNumber: '00001059' }] }) } as any;
      }
      if (String(url).includes('FROM%20Contact%20WHERE%20Email')) {
        return { ok: true, status: 200, json: async () => ({ records: [{ Id: '003000000000001AAA' }] }) } as any;
      }
      if (String(url).includes('FROM%20MessagingSession')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            records: [{ Id: '0Mw000000000001AAA', CaseId: null, MessagingEndUserId: '0PA000000000001AAA' }]
          })
        } as any;
      }
      if (String(url).includes('Order_Number__c')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ records: [{ Id: '500000000000001AAA', Order_Number__c: null, ContactId: null }] })
        } as any;
      }
      return { ok: true, status: 204, json: async () => ({}), text: async () => '' } as any;
    });

    jest.useFakeTimers();
    try {
      const adapter = new SalesforceAdapter();
      const promise = adapter.ensureAndLinkCaseForMessagingSession({
        conversationIdentifier: '11111111-1111-1111-1111-111111111111',
        caseNumber: '00001059',
        customerEmail: 'balu@example.com',
        customerName: 'Balu s',
        orderNumber: 'MYL-2026-1006',
        reason: 'connect with agent',
        summary: '[Prev Executive Chat] [Customer]: payment issue'
      });
      await jest.advanceTimersByTimeAsync(2000);
      const res = await promise;

      expect(res).toEqual({ linked: true, caseId: '500000000000001AAA', caseNumber: '00001059' });
      expect(calls).toContainEqual(
        expect.objectContaining({
          url: expect.stringContaining('/sobjects/MessagingEndUser/0PA000000000001AAA'),
          method: 'PATCH',
          body: { Name: 'Balu s', ContactId: '003000000000001AAA' }
        })
      );
      expect(calls).toContainEqual(
        expect.objectContaining({
          url: expect.stringContaining('/sobjects/Case/500000000000001AAA'),
          method: 'PATCH',
          body: { Order_Number__c: 'MYL-2026-1006', ContactId: '003000000000001AAA' }
        })
      );
      expect(calls).toContainEqual(
        expect.objectContaining({
          url: expect.stringContaining('/sobjects/CaseComment'),
          method: 'POST',
          body: expect.objectContaining({
            ParentId: '500000000000001AAA',
            CommentBody: expect.stringContaining('Active Order: MYL-2026-1006')
          })
        })
      );
      expect(calls).toContainEqual(
        expect.objectContaining({
          url: expect.stringContaining('/sobjects/MessagingSession/0Mw000000000001AAA'),
          method: 'PATCH',
          body: { CaseId: '500000000000001AAA' }
        })
      );
    } finally {
      jest.useRealTimers();
      global.fetch = origFetch;
      process.env = origEnv;
    }
  });
});
