import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
  Optional
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DisplayBlockService } from './display-block.service';
import { SessionLockGuard } from './session-lock.guard';
import { SalesforceAgentService } from './salesforce-agent.service';
import { SalesforceEnhancedChatService } from './salesforce-enhanced-chat.service';
import { SalesforceAdapter } from '../integrations/salesforce.adapter';
import { PolicyService, POLICY_KEYS } from '../policy/policy.service';
import { isAcceptableGuestToken, newGuestToken } from '../cart/cart-token';
import { v4 as uuidv4 } from 'uuid';
import * as crypto from 'crypto';

type ExecutionMode = 'AGENTFORCE' | 'SIMPLE_MENU';
interface TurnResult {
  agentText: string;
  blocks: any[];
  executionMode: ExecutionMode;
  escalateRequested?: boolean;
}

const TURN_DEADLINE_MS = 24_000;
const CATALOG_CACHE_TTL_MS = 60_000;

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);
  private readonly hmacSecret: string;
  private categoriesCache: { rows: any[]; block: any; expiresAt: number } | null = null;
  private availableItemsCache: { items: any[]; expiresAt: number } | null = null;

  constructor(
    private prisma: PrismaService,
    private displayBlockService: DisplayBlockService,
    private policyService: PolicyService,
    private agentService: SalesforceAgentService,
    private salesforceAdapter: SalesforceAdapter,
    @Optional() private enhancedChatService?: SalesforceEnhancedChatService
  ) {
    // Must be identical on every instance; a random per-process secret would break multi-instance turns.
    const secret = process.env.CHAT_HMAC_SECRET;
    if (!secret && process.env.NODE_ENV === 'production') {
      throw new Error('CHAT_HMAC_SECRET must be set in production');
    }
    this.hmacSecret = secret || crypto.randomBytes(32).toString('hex');
  }

  private generateTurnToken(sessionId: string, turnNumber: number): string {
    return crypto
      .createHmac('sha256', this.hmacSecret)
      .update(`turn:${sessionId}:${turnNumber}:${Date.now()}`)
      .digest('hex');
  }

  /** Stable, opaque reference for a chat session, sent to Agentforce as `session_ref`. Not the browser token. */
  computeSessionRef(sessionId: string): string {
    return `sref_${crypto.createHmac('sha256', this.hmacSecret).update(`session:${sessionId}`).digest('hex').slice(0, 32)}`;
  }

  private async getCategoriesCached(): Promise<{ rows: any[]; block: any }> {
    const now = Date.now();
    if (this.categoriesCache && now < this.categoriesCache.expiresAt) {
      return { rows: this.categoriesCache.rows, block: this.categoriesCache.block };
    }
    const rows = await this.prisma.menuCategory.findMany({
      orderBy: { displayOrder: 'asc' },
      include: { _count: { select: { menuItems: { where: { isAvailable: true } } } } }
    });
    const block = this.displayBlockService.buildCategoryButtonsBlock(rows);
    this.categoriesCache = { rows, block, expiresAt: now + CATALOG_CACHE_TTL_MS };
    return { rows, block };
  }

  private async categoryBlock() {
    const { block } = await this.getCategoriesCached();
    return block;
  }

  private async getAvailableItems(): Promise<any[]> {
    const now = Date.now();
    if (this.availableItemsCache && now < this.availableItemsCache.expiresAt) {
      return this.availableItemsCache.items;
    }
    const items = await this.prisma.menuItem.findMany({
      where: { isAvailable: true },
      include: { category: true }
    });
    this.availableItemsCache = { items, expiresAt: now + CATALOG_CACHE_TTL_MS };
    return items;
  }

  private extractCaseNumberFromTurns(turns?: Array<{ agentText?: string | null; userQuery?: string | null }>): string | null {
    if (!Array.isArray(turns) || turns.length === 0) return null;
    for (const t of turns) {
      const m =
        (typeof t?.agentText === 'string' && t.agentText.match(/\b(0\d{7})\b/)) ||
        (typeof t?.userQuery === 'string' && t.userQuery.match(/\b(0\d{7})\b/));
      if (m?.[1]) return m[1];
    }
    return null;
  }

  async createOrResumeSession(
    sessionToken?: string,
    outletId?: string,
    authUser?: { id: string; email?: string; name?: string | null } | null,
    guestCartToken?: string
  ) {
    let session: any = null;

    if (sessionToken) {
      session = await this.prisma.chatSession.findUnique({
        where: { sessionToken },
        include: { turns: { orderBy: { turnNumber: 'desc' }, take: 25 } }
      });
    }

    let verifiedUser: { id: string; email?: string | null; name?: string | null } | null = null;
    if (authUser?.id) {
      const dbUser = this.prisma.user?.findUnique
        ? await this.prisma.user
            .findUnique({
              where: { id: authUser.id },
              select: { id: true, email: true, name: true }
            })
            .catch(() => null)
        : null;
      verifiedUser = dbUser || {
        id: authUser.id,
        email: authUser.email ?? null,
        name: authUser.name ?? null
      };
    }

    const safeCartToken = isAcceptableGuestToken(guestCartToken)
      ? guestCartToken
      : isAcceptableGuestToken(session?.cartToken)
      ? session.cartToken
      : verifiedUser
      ? null
      : newGuestToken();

    const categoryBlock = await this.categoryBlock();

    if (!session) {
      session = await this.prisma.chatSession.create({
        data: {
          sessionToken: `sess_${uuidv4()}`,
          outletId: outletId || 'outlet-mylapore-001',
          status: 'ACTIVE',
          userId: verifiedUser?.id || null,
          cartToken: safeCartToken
        },
        include: { turns: true }
      });
    } else if (
      (verifiedUser?.id && session.userId !== verifiedUser.id) ||
      (safeCartToken && !session.cartToken)
    ) {
      const authChanged = Boolean(verifiedUser?.id && session.userId !== verifiedUser.id);
      session = await this.prisma.chatSession.update({
        where: { id: session.id },
        data: {
          ...(verifiedUser?.id ? { userId: verifiedUser.id } : {}),
          ...(safeCartToken && !session.cartToken ? { cartToken: safeCartToken } : {}),
          ...(authChanged ? { agentSessionId: null, agentSequence: 0, agentSessionStartedAt: null } : {})
        },
        include: { turns: true }
      });
    }

    const effectiveName = verifiedUser?.name?.trim() || null;
    const welcomeMessage = effectiveName
      ? `Vanakkam, ${effectiveName}! Welcome to Mylapore Express. I am your authentic South Indian culinary guide. How may I assist you with our freshly blast-chilled delicacies today?`
      : 'Namaskaram! Welcome to Mylapore Express. I am your authentic South Indian culinary guide. How may I assist you with our freshly blast-chilled delicacies today?';

    const executionMode: ExecutionMode = this.agentService.isConfigured() ? 'AGENTFORCE' : 'SIMPLE_MENU';
    if (
      executionMode === 'AGENTFORCE' &&
      !session.agentSessionId &&
      typeof (this.agentService as any).prewarmSession === 'function'
    ) {
      void (this.agentService as any)
        .prewarmSession({
          sessionToken: session.sessionToken,
          sessionRef: this.computeSessionRef(session.id),
          customerName: effectiveName,
          customerEmail: verifiedUser?.email ?? null,
          isAuthenticated: Boolean(verifiedUser?.id)
        })
        .catch(() => {});
    }

    const activeExecutiveConvId =
      (await this.enhancedChatService?.getActiveConversationId?.(session.id)) ?? null;
    const recentTurnsDesc = Array.isArray(session.turns) ? session.turns : [];
    const recentCaseNumber = this.extractCaseNumberFromTurns(recentTurnsDesc);
    const history = [...recentTurnsDesc]
      .sort((a: any, b: any) => (a?.turnNumber ?? 0) - (b?.turnNumber ?? 0))
      .filter((t: any) => t?.userQuery && t?.agentText && !String(t.userQuery).startsWith('__sys:'))
      .map((t: any) => ({
        id: t.id,
        turnNumber: t.turnNumber,
        userQuery: t.userQuery,
        agentText: t.agentText,
        createdAt: t.createdAt
      }));

    return {
      sessionToken: session.sessionToken,
      sessionId: session.id,
      status: session.status,
      outletId: session.outletId,
      executionMode,
      isAuthenticated: Boolean(verifiedUser?.id),
      customerName: effectiveName,
      customerEmail: verifiedUser?.email ?? null,
      cartToken: session.cartToken ?? null,
      executiveConnected: Boolean(activeExecutiveConvId),
      executiveConversationId: activeExecutiveConvId,
      recentCaseNumber,
      history,
      welcomeMessage,
      displayBlocks: [categoryBlock]
    };
  }

  /** Called with the session lock already held by SessionLockGuard; always releases it. */
  async executeTurn(sessionToken: string, userQuery: string) {
    return this.runTurnInternal(sessionToken, userQuery);
  }

  /** Streaming variant of executeTurn emitting live Agentforce tokens as SSE chunks. */
  async executeTurnStream(
    sessionToken: string,
    userQuery: string,
    callbacks: {
      onStatus?: (stage: string) => void;
      onChunk?: (delta: string) => void;
      externalAbort?: AbortSignal;
    }
  ) {
    return this.runTurnInternal(sessionToken, userQuery, callbacks);
  }

  private async runTurnInternal(
    sessionToken: string,
    userQuery: string,
    callbacks?: {
      onStatus?: (stage: string) => void;
      onChunk?: (delta: string) => void;
      externalAbort?: AbortSignal;
    }
  ) {
    // Set once the turn row exists; cleared when it is finalised. If anything throws in between, the turn is
    // marked FAILED so its turn token stops being accepted by /agent/* (it only works while PROCESSING).
    let openTurnId: string | null = null;
    try {
      if (!userQuery || userQuery.trim().length === 0) {
        throw new BadRequestException('User query message is required.');
      }

      callbacks?.onStatus?.('thinking');

      const session: any = await this.prisma.chatSession.findUnique({
        where: { sessionToken },
        include: {
          turns: { orderBy: { turnNumber: 'desc' }, take: 25 },
          user: { select: { id: true, name: true, email: true } }
        }
      });
      if (!session) {
        throw new NotFoundException('Chat session not found. Please initialize a new session.');
      }

      const existingCaseNumber = this.extractCaseNumberFromTurns(session.turns || []);
      const turnNumber = (session.turns[0]?.turnNumber || 0) + 1;
      const turnToken = this.generateTurnToken(session.id, turnNumber);
      const requestId = `req_${Date.now()}_${uuidv4().substring(0, 8)}`;

      const createdTurn = await this.prisma.chatTurn.create({
        data: { sessionId: session.id, turnNumber, userQuery, status: 'PROCESSING', turnToken }
      });
      openTurnId = createdTurn.id;

      let result: TurnResult;
      let degraded = false;
      let timeoutHandle: NodeJS.Timeout | null = null;
      const turnAbort = new AbortController();
      const onExternalAbort = () => turnAbort.abort(new Error('Client disconnected'));
      if (callbacks?.externalAbort) {
        if (callbacks.externalAbort.aborted) {
          onExternalAbort();
        } else {
          callbacks.externalAbort.addEventListener('abort', onExternalAbort, { once: true });
        }
      }
      try {
        const timeoutPromise = new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => {
            turnAbort.abort(new Error('Agent turn processing timed out'));
            reject(new Error('Agent turn processing timed out'));
          }, TURN_DEADLINE_MS);
          if (timeoutHandle.unref) timeoutHandle.unref();
        });
        result = await Promise.race([
          this.processTurnIntent(session.id, createdTurn.id, requestId, userQuery, {
            sessionToken,
            sessionRef: this.computeSessionRef(session.id),
            turnToken,
            customerName: session.user?.name ?? null,
            customerEmail: session.user?.email ?? null,
            isAuthenticated: Boolean(session.userId || session.user?.id),
            existingCaseNumber,
            signal: turnAbort.signal,
            onChunk: callbacks?.onChunk
          }),
          timeoutPromise
        ]);
      } catch (err: any) {
        // Graceful degradation (AGENTS.md): fall back to deterministic SIMPLE_MENU blocks instead of failing.
        this.logger.error(`Turn execution error: ${err.message}`, err.stack);
        degraded = true;
        let blocks: any[] = [];
        try {
          blocks = [await this.categoryBlock()];
        } catch {
          blocks = [];
        }
        result = {
          agentText:
            'Apologies, I encountered a brief delay preparing that information. Please select one of our menu categories below or try again.',
          blocks,
          executionMode: 'SIMPLE_MENU'
        };
      } finally {
        if (timeoutHandle) clearTimeout(timeoutHandle);
        callbacks?.externalAbort?.removeEventListener('abort', onExternalAbort);
      }

      const [persistedBlocks] = await Promise.all([
        this.displayBlockService.persistDisplayBlocks(
          session.id,
          createdTurn.id,
          requestId,
          result.blocks
        ),
        this.prisma.chatTurn.update({
          where: { id: createdTurn.id },
          data: { agentText: result.agentText, status: degraded ? 'FAILED' : 'COMPLETED' }
        })
      ]);
      openTurnId = null;

      let executiveConnected = false;
      let executiveConversationId: string | null = null;
      const caseMatch = result.agentText.match(/\b(0\d{7})\b/);
      const handoffCaseNumber = caseMatch?.[1] || existingCaseNumber || null;
      const askedForExecutive =
        /\b(customer executive|live executive|live agent|human agent|live specialist|human specialist|customer representative|connect (?:me )?(?:with|to)|speak (?:with|to) (?:a |an )?(?:human|executive|agent|representative|manager))\b/i.test(
          userQuery
        );
      if ((result.escalateRequested || (Boolean(caseMatch) && askedForExecutive)) && this.enhancedChatService?.isConfigured()) {
        const handoff = await this.enhancedChatService
          .startExecutiveSession(session.id, {
            customerName: session.user?.name ?? null,
            customerEmail: session.user?.email ?? null,
            caseNumber: handoffCaseNumber,
            reason: userQuery,
            summary: result.agentText
          })
          .catch(() => null);
        if (handoff?.connected) {
          executiveConnected = true;
          executiveConversationId = handoff.conversationId;
          if (executiveConversationId) {
            this.scheduleExecutiveCaseLink({
              sessionId: session.id,
              conversationId: executiveConversationId,
              nextTurnNumber: turnNumber + 1,
              inferredCase: handoffCaseNumber,
              customerEmail: session.user?.email ?? null,
              customerName: session.user?.name ?? null,
              reason: userQuery,
              summary: result.agentText
            });
          }
        }
      }

      return {
        turnId: createdTurn.id,
        turnNumber,
        // The turn token and session reference stay server-side (sent to Agentforce only).
        agentText: result.agentText,
        executionMode: result.executionMode || 'SIMPLE_MENU',
        agentProof:
          result.executionMode === 'AGENTFORCE'
            ? { source: 'Salesforce Einstein AI Agent API', agentId: process.env.SALESFORCE_AGENT_ID || null }
            : null,
        displayBlocks: persistedBlocks,
        executiveConnected,
        executiveConversationId
      };
    } finally {
      if (openTurnId) {
        await this.prisma.chatTurn
          .update({ where: { id: openTurnId }, data: { status: 'FAILED' } })
          .catch((e) => this.logger.warn(`Could not mark turn ${openTurnId} FAILED: ${e.message}`));
      }
      await SessionLockGuard.release(this.prisma, sessionToken).catch((e) =>
        this.logger.warn(`Could not release session lock: ${e.message}`)
      );
    }
  }

  private async answerFromPolicy(title: string, key: string, noun: string): Promise<string> {
    const text = await this.policyService.getText(key);
    if (text) return `**${title}**\n\n${text}`;
    return `I don't have ${noun} on file yet — ${await this.policyService.contactLine()} and our team will tell you.`;
  }

  private parseList(value?: string | null): string[] {
    return this.displayBlockService.parseArrayString(value);
  }

  /** All string values (deep) in the Agent API action results, lower-cased. */
  private collectStrings(value: unknown, out: Set<string> = new Set()): Set<string> {
    if (typeof value === 'string') {
      out.add(value.toLowerCase());
      try {
        const parsed = JSON.parse(value);
        if (parsed && typeof parsed === 'object') this.collectStrings(parsed, out);
      } catch {
        /* plain string */
      }
    } else if (Array.isArray(value)) {
      value.forEach((v) => this.collectStrings(v, out));
    } else if (value && typeof value === 'object') {
      Object.values(value as object).forEach((v) => this.collectStrings(v, out));
    }
    return out;
  }

  /**
   * Dish cards come from what the agent's ACTIONS returned (ids/slugs in the Agent API `result`) when the
   * response exposes them; otherwise only dishes named exactly by the customer or the reply are shown.
   */
  private pickDishCards(pool: any[], query: string, reply: string, actionResults: unknown[]): any[] {
    const returned = this.collectStrings(actionResults);
    if (returned.size > 0) {
      const fromActions = pool.filter((i) => returned.has(String(i.id).toLowerCase()) || returned.has(String(i.slug).toLowerCase()));
      if (fromActions.length > 0) return fromActions;
    }
    const r = reply.toLowerCase();
    const q = query.toLowerCase();
    return pool
      .filter((i) => {
        const name = i.name.toLowerCase();
        return r.includes(name) || q.includes(name);
      })
      .sort((a, b) => r.indexOf(a.name.toLowerCase()) - r.indexOf(b.name.toLowerCase()));
  }

  private hasDetailActionPayload(actionResults: unknown[]): boolean {
    if (!Array.isArray(actionResults) || actionResults.length === 0) return false;
    const raw = JSON.stringify(actionResults).toLowerCase();
    return raw.includes('"detailcard"') || raw.includes('"reheatinginstructions"') || raw.includes('"allergens"');
  }

  private hasMenuActionPayload(actionResults: unknown[]): boolean {
    if (!Array.isArray(actionResults) || actionResults.length === 0) return false;
    const raw = JSON.stringify(actionResults).toLowerCase();
    return (
      raw.includes('"itemadded"') ||
      raw.includes('"detailcard"') ||
      raw.includes('"reheatinginstructions"') ||
      raw.includes('"menuitems"') ||
      raw.includes('"categoryblock"')
    );
  }

  private isOrderManagementReply(query: string, replyText: string, actionResults: unknown[]): boolean {
    if (this.hasMenuActionPayload(actionResults)) return false;
    const combined = `${query}\n${replyText}`.toLowerCase();
    if (
      /\b(myl-\d{4}-\d+|ord-|order\s*(?:number|status|details?|summary)|pending\s*payment|reschedul|refund\s*eligib|delivery\s*(?:slot|time|window)|your\s+active\s+order)\b/i.test(
        combined
      )
    ) {
      return true;
    }
    if (
      /^show\s+(?:all\s+)?details?$/i.test(query.trim()) &&
      /\b(total|status|slot|order)\b/i.test(replyText)
    ) {
      return true;
    }
    return false;
  }

  private async tryPolicyFaqFallback(q: string): Promise<TurnResult | null> {
    if (/(refund policy|cancellation policy|how to cancel|can i get a refund|return policy|cancellation rule|refund rule)/.test(q)) {
      return {
        agentText: `**Cancellation & Refund Policy**\n\n${await this.policyService.refundPolicyText()}`,
        blocks: [],
        executionMode: 'SIMPLE_MENU'
      };
    }
    if (/(blast|chilled|freshness|preservative|shelf life|how fresh)/.test(q)) {
      return {
        agentText: await this.answerFromPolicy('Freshness & Storage', POLICY_KEYS.freshness, 'our freshness and storage guidance'),
        blocks: [],
        executionMode: 'SIMPLE_MENU'
      };
    }
    if (/(reheat|how to heat|microwave|stovetop|warm up)/.test(q)) {
      return {
        agentText: await this.answerFromPolicy('Reheating Guide', POLICY_KEYS.reheating, 'our reheating guidance'),
        blocks: [],
        executionMode: 'SIMPLE_MENU'
      };
    }
    if (/(delivery window|delivery radius|where do you deliver|delivery area|delivery time|delivery policy|how do you deliver|delivery fee)/.test(q)) {
      return {
        agentText: await this.answerFromPolicy('Delivery', POLICY_KEYS.delivery, 'our delivery area and schedule'),
        blocks: [],
        executionMode: 'SIMPLE_MENU'
      };
    }
    if (/(catering|bulk order|party order|large order|events|wedding)/.test(q)) {
      return {
        agentText: await this.answerFromPolicy('Catering & Bulk Orders', POLICY_KEYS.catering, 'our catering lead times'),
        blocks: [],
        executionMode: 'SIMPLE_MENU'
      };
    }
    return null;
  }

  private async tryInstantFastPath(q: string, customerName?: string | null): Promise<TurnResult | null> {
    if (/^(?:hi|hello|hey|namaskaram|vanakkam|good\s+(?:morning|afternoon|evening)|greetings)[!.?,\s]*$/i.test(q)) {
      const greetingPrefix = customerName ? `Vanakkam, ${customerName}!` : 'Namaskaram!';
      return {
        agentText: `${greetingPrefix} Welcome to Mylapore Express. Choose a category below or ask me about dishes, dietary options (Vegan, Jain, Gluten-Free), spice levels, orders, or live support.`,
        blocks: [await this.categoryBlock()],
        executionMode: 'SIMPLE_MENU'
      };
    }

    if (/^(?:thanks|thank you|thx|ok|okay|got it|cool|great|bye|goodbye)[!.?,\s]*$/i.test(q)) {
      return {
        agentText: 'You are most welcome! Let me know anytime if you would like dish recommendations, allergen details, or help with an order.',
        blocks: [],
        executionMode: 'SIMPLE_MENU'
      };
    }

    if (/^(?:(?:show|browse|open|see|view)\s+(?:the\s+)?(?:menu|categories)|show\s+menu\s+categories|menu\s+categories|categories|menu)[!.?\s]*$/i.test(q)) {
      return {
        agentText: 'Here are our menu categories. Select any category to explore our freshly blast-chilled dishes:',
        blocks: [await this.categoryBlock()],
        executionMode: 'SIMPLE_MENU'
      };
    }

    const catPhraseMatch = q.match(/^(?:show\s+dishes\s+in|browse\s+category)\s+(.+?)[!.?\s]*$/i);
    if (catPhraseMatch) {
      const target = catPhraseMatch[1].trim().toLowerCase();
      const { rows } = await this.getCategoriesCached();
      const matched = rows.find(
        (c: any) =>
          c.name.toLowerCase() === target ||
          c.slug.toLowerCase() === target ||
          c.slug.replace(/-/g, ' ') === target
      );
      if (matched) {
        const allItems = await this.getAvailableItems();
        const catItems = allItems.filter(
          (item: any) => item.categoryId === matched.id || item.category?.slug === matched.slug
        );
        return {
          agentText: `Here are the dishes in **${matched.name}**:`,
          blocks: [this.displayBlockService.buildMenuItemListBlock(catItems.slice(0, 8))],
          executionMode: 'SIMPLE_MENU'
        };
      }
    }

    return null;
  }

  private async processTurnIntent(
    sessionId: string,
    turnId: string,
    requestId: string,
    query: string,
    ctx?: {
      sessionToken: string;
      sessionRef: string;
      turnToken: string;
      customerName?: string | null;
      customerEmail?: string | null;
      isAuthenticated?: boolean;
      existingCaseNumber?: string | null;
      signal?: AbortSignal;
      onChunk?: (delta: string) => void;
    }
  ): Promise<TurnResult> {
    const q = query.toLowerCase().trim();

    // Instant sub-30ms response for pure greetings & explicit category/menu browse shortcuts
    const fastLocal = await this.tryInstantFastPath(q, ctx?.customerName);
    if (fastLocal) {
      ctx?.onChunk?.(fastLocal.agentText);
      return fastLocal;
    }

    // MODE B: Agentforce (when explicitly enabled and configured — routes all 8 v15 lifecycle topics).
    if (ctx && this.agentService.isConfigured()) {
      const itemsPromise = this.getAvailableItems().catch(() => []);
      const isSupportFollowup = /\b(support|case|ticket|issue|problem|complaint|executive|agent|follow[- ]?up|wrong|missing|damaged|spoiled|help)\b/i.test(
        q
      );
      const agentInput =
        ctx.existingCaseNumber && isSupportFollowup
          ? `[Session Context: Support Case ${ctx.existingCaseNumber} is already open in this conversation. Reuse Case ${ctx.existingCaseNumber} and do NOT create a duplicate Case unless the customer explicitly states a brand-new unrelated order or issue.]\nCustomer: ${query}`
          : query;
      const reply =
        ctx.onChunk && typeof (this.agentService as any).sendTurnStream === 'function'
          ? await (this.agentService as any).sendTurnStream(ctx, agentInput, ctx.onChunk)
          : await this.agentService.sendTurn(ctx, agentInput);
      if (reply) {
        const allItems = await itemsPromise;

        let dietaryFilter: string | null = null;
        if (q.includes('jain')) dietaryFilter = 'JAIN';
        else if (q.includes('vegan')) dietaryFilter = 'VEGAN';
        else if (q.includes('gluten free') || q.includes('gluten-free')) dietaryFilter = 'GLUTEN_FREE';

        const pool = dietaryFilter
          ? allItems.filter((item) => this.parseList(item.dietaryTags).includes(dietaryFilter!))
          : allItems;

        const suppressDishCards = this.isOrderManagementReply(query, reply.text, reply.actionResults);
        const cards = suppressDishCards
          ? []
          : this.pickDishCards(pool, query, reply.text, reply.actionResults);
        const detailIntent =
          !suppressDishCards &&
          (/\b(detail|details|ingredient|ingredients|allergen|allergens|allergy|nut|nuts|peanut|peanuts|milk|dairy|gluten|reheat|reheating|spice|nutrition|blast[- ]?chilled|price|cost|how much)\b/i.test(
            q
          ) ||
            q.startsWith('item:') ||
            this.hasDetailActionPayload(reply.actionResults));

        const blocks: any[] = [];
        if (cards.length === 1 && detailIntent) {
          blocks.push(this.displayBlockService.buildMenuItemDetailBlock(cards[0]));
        } else if (cards.length > 0) {
          blocks.push(this.displayBlockService.buildMenuItemListBlock(cards.slice(0, 6)));
        } else if (/categor|menu|browse|what do you have|recommend/.test(`${q} ${reply.text.toLowerCase()}`)) {
          blocks.push(await this.categoryBlock());
        }
        return {
          agentText: reply.text,
          blocks,
          executionMode: 'AGENTFORCE',
          escalateRequested: reply.escalateRequested
        };
      }
    }

    // Deterministic SIMPLE_MENU Fallbacks (when Agentforce is disabled or returned null):
    // 1. Order cancellation & tracking: NEVER performed without verified turn+user context.
    const isCancelIntent = /\b(cancel|cancellation)\b/i.test(q) && /\border\b|myl-|ord-/i.test(q);
    const isTrackIntent =
      /\b(track|tracking|order status|where is my order|where's my order|where is my food|where's my food|where is my delivery|check (my )?order|status of my order)\b/i.test(q) ||
      (q.includes('where') && q.includes('order')) ||
      (q.includes('status') && q.includes('order'));

    if (isCancelIntent || isTrackIntent) {
      return {
        agentText:
          (isCancelIntent
            ? "For your security, I can't cancel orders in chat."
            : "For your security, I can't look up order details in chat.") +
          '\n\nPlease open **Orders → Track Order** and enter your order number together with the email you used at checkout ' +
          '(or sign in to see your orders). From there you can check the status' +
          (isCancelIntent ? ' and cancel while your order is still eligible under our cancellation policy.' : '.'),
        blocks: [],
        executionMode: 'SIMPLE_MENU'
      };
    }

    // 2. Support escalation fallback: stores a local request and reports only what is actually true.
    const isBotIdentityQuestion = /\b(are you|you an?)\b.*\b(ai|ai agent|bot|chatbot|human|robot)\b/i.test(q);
    const isSupportIntent =
      !isBotIdentityQuestion &&
      /\b(support|customer service|human representative|live agent|human agent|customer representative|complaint|damaged|spoiled|wrong item|missing item|stolen|speak with|talk to (?:someone|a human|an? agent|a person|a representative)|transfer (?:me )?to (?:a |an )?(?:human|agent|support)|help with my order|issue with|problem with|raise a case|file a ticket|open a ticket|create a case)\b/i.test(
        q
      );

    if (isSupportIntent) {
      if (ctx?.existingCaseNumber) {
        return {
          agentText: `Namaskaram! You already have open Support Case **${ctx.existingCaseNumber}** in this conversation — we have avoided creating a duplicate case. You can click **Live Executive** above to reconnect with our support team on this case, or tell us if this is about a completely different order.`,
          blocks: [],
          executionMode: 'SIMPLE_MENU'
        };
      }

      const priority = q.includes('damaged') || q.includes('wrong') || q.includes('missing') ? 'HIGH' : 'NORMAL';
      const contact = await this.policyService.contactLine();
      let ticket: any = null;
      const normEmail = ctx?.customerEmail || 'not-provided@chat.invalid';
      if (
        normEmail !== 'not-provided@chat.invalid' &&
        typeof (this.prisma.supportTicket as any)?.findFirst === 'function'
      ) {
        ticket = await (this.prisma.supportTicket as any)
          .findFirst({
            where: {
              customerEmail: normEmail,
              status: { notIn: ['RESOLVED', 'CLOSED'] },
              createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) }
            },
            orderBy: { createdAt: 'desc' }
          })
          .catch(() => null);
      }

      if (!ticket) {
        try {
          ticket = await this.prisma.supportTicket.create({
            data: {
              customerName: ctx?.customerName || 'Web chat guest (contact details not provided)',
              customerEmail: normEmail,
              subject: `[Web Chat Escalation] ${query.substring(0, 60)}`,
              description: query,
              priority,
              status: 'OPEN'
            }
          });
        } catch (e: any) {
          this.logger.warn(`Could not persist SupportTicket: ${e.message}`);
        }

        if (ticket) {
          // Best-effort Service Cloud sync in the background; the customer is never told it succeeded.
          this.salesforceAdapter
            .createServiceCase({
              subject: ticket.subject,
              description: query,
              customerEmail: ticket.customerEmail,
              customerName: ticket.customerName,
              priority: priority === 'HIGH' ? 'High' : 'Normal'
            })
            .then(async (r) => {
              if (r.salesforceCaseId) {
                await this.prisma.supportTicket.update({ where: { id: ticket.id }, data: { salesforceCaseId: r.salesforceCaseId } });
              }
            })
            .catch((e) => this.logger.warn(`Salesforce Case background sync warning: ${e.message}`));
        }
      }

      const ref = ticket ? String(ticket.id).slice(0, 8).toUpperCase() : null;
      return {
        agentText: ref
          ? `Namaskaram! 🙏 I've recorded your request for our support team.\n\n• **Reference**: \`#${ref}\`\n• **Priority**: ${priority === 'HIGH' ? 'High' : 'Normal'}\n\nChat doesn't share your contact details with us, so ${contact} and quote this reference so we can reply to you.`
          : `I'm sorry, I couldn't record your request just now. ${contact.charAt(0).toUpperCase() + contact.slice(1)} and our team will help you directly.`,
        blocks: [],
        executionMode: 'SIMPLE_MENU'
      };
    }

    // 3. Policy FAQs fallback.
    const policyFallback = await this.tryPolicyFaqFallback(q);
    if (policyFallback) {
      return policyFallback;
    }

    const allItems = await this.getAvailableItems();

    // 5. Off-menu requests: answered from the real menu, not from claims about the kitchen.
    const OFF_MENU_TERMS = [
      'chicken', 'mutton', 'lamb', 'beef', 'pork', 'fish', 'seafood', 'prawn', 'shrimp', 'egg', 'eggs', 'non-veg', 'non veg', 'meat',
      'pizza', 'burger', 'burgers', 'fries', 'french fries', 'pasta', 'taco', 'tacos', 'sandwich', 'hot dog', 'sushi', 'noodles', 'chinese', 'shawarma'
    ];
    const offTerm = OFF_MENU_TERMS.find((term) => new RegExp(`\\b${term.replace(/[-\s]/g, '[-\\s]')}\\b`).test(q));
    if (offTerm) {
      const onMenu = allItems.some((i) => `${i.name} ${i.description}`.toLowerCase().includes(offTerm));
      if (!onMenu) {
        return {
          agentText: `I don't see **${offTerm}** on our current menu. Here are the categories we do have:`,
          blocks: [await this.categoryBlock()],
          executionMode: 'SIMPLE_MENU'
        };
      }
    }

    // 5. Allergen & cross-contamination questions
    if (q.includes('peanut') || q.includes('allergy') || q.includes('allergies') || q.includes('nut') || q.includes('celiac')) {
      const extra = await this.policyService.getText(POLICY_KEYS.allergen);
      return {
        agentText:
          '⚠️ **Allergen information**\n\n' +
          '• Each dish card lists the allergens recorded for that dish. **If a dish shows no allergen information, it has not been reviewed** — please do not treat it as allergen-free.\n' +
          (extra ? `• ${extra}\n` : '') +
          `\nIf you have a food allergy, ${await this.policyService.contactLine()} to confirm with our kitchen before ordering.`,
        blocks: [],
        executionMode: 'SIMPLE_MENU'
      };
    }

    // 6. Direct item detail & price lookup
    for (const item of allItems) {
      const fullName = item.name.toLowerCase();
      const strippedName = fullName.replace(/mylapore\s+/g, '').replace(/\([^)]*\)/g, '').trim();
      const slugName = item.slug.toLowerCase().replace(/-/g, ' ');

      const isMatch =
        q.includes(fullName) ||
        (strippedName.length >= 4 && q.includes(strippedName)) ||
        (slugName.length >= 4 && q.includes(slugName)) ||
        (q.startsWith('item:') && q.includes(item.id));

      if (isMatch && (q.includes('price') || q.includes('cost') || q.includes('how much') || q.includes('detail') || q.includes('ingredient') || q.includes('reheat') || q.includes('allergen') || q.startsWith('item:'))) {
        const detailBlock = this.displayBlockService.buildMenuItemDetailBlock(item);
        const allergens = this.parseList(item.allergens);
        const tags = Array.isArray(detailBlock.payload.dietaryTags) ? detailBlock.payload.dietaryTags.join(', ') : '';
        return {
          agentText:
            `Here are the details for **${item.name}** (${detailBlock.payload.priceFormatted}):\n\n${item.description}\n\n` +
            `• **Price**: ${detailBlock.payload.priceFormatted}\n` +
            `• **Spice Level**: ${item.spiceLevel || 'not specified'}\n` +
            (tags ? `• **Dietary**: ${tags}\n` : '') +
            `• **Allergens**: ${allergens.length ? allergens.join(', ') : 'not yet reviewed — please ask the kitchen before ordering'}` +
            (item.isBlastChilled ? '\n• **Freshness**: blast-chilled' : ''),
          blocks: [detailBlock],
          executionMode: 'SIMPLE_MENU'
        };
      }
    }

    // 7. Meals & thali
    if (/\b(meal|meals|thali|thalis|lunch|dinner|feast|feasts|full meal|full meals|combo meals)\b/i.test(q)) {
      const mealItems = allItems.filter((item) => {
        const name = item.name.toLowerCase();
        const catSlug = (item.category?.slug || '').toLowerCase();
        return (
          catSlug === 'specials' ||
          name.includes('thali') ||
          name.includes('feast') ||
          (catSlug === 'rice' && (name.includes('bisi bele') || name.includes('puliyodarai') || name.includes('sadam') || name.includes('pongal')))
        );
      });
      mealItems.sort((a, b) => (a.name.toLowerCase().includes('thali') ? -1 : b.name.toLowerCase().includes('thali') ? 1 : 0));

      return {
        agentText: mealItems.length
          ? 'Here are our meals and thali options:'
          : "I couldn't find meal or thali dishes on the menu right now. Here are our categories:",
        blocks: [mealItems.length ? this.displayBlockService.buildMenuItemListBlock(mealItems.slice(0, 6)) : await this.categoryBlock()],
        executionMode: 'SIMPLE_MENU'
      };
    }

    // 8. Categories intent
    if (q.includes('category') || q.includes('categories') || q === 'menu' || q.includes('what do you have') || q.includes('show menu') || q.includes('browse')) {
      return {
        agentText: 'Here are our menu categories. Select any category to explore the dishes:',
        blocks: [await this.categoryBlock()],
        executionMode: 'SIMPLE_MENU'
      };
    }

    // 9. Dietary filter intent (Jain, Vegan, Gluten-Free)
    let dietaryTag: string | null = null;
    if (q.includes('jain')) dietaryTag = 'JAIN';
    else if (q.includes('vegan')) dietaryTag = 'VEGAN';
    else if (q.includes('gluten free') || q.includes('gluten-free')) dietaryTag = 'GLUTEN_FREE';

    if (dietaryTag) {
      const items = allItems.filter((item) => this.parseList(item.dietaryTags).includes(dietaryTag!));
      return {
        agentText: `We found ${items.length} dish${items.length === 1 ? '' : 'es'} tagged **${dietaryTag}**. Please check each dish's allergen information before ordering:`,
        blocks: [this.displayBlockService.buildMenuItemListBlock(items.slice(0, 8))],
        executionMode: 'SIMPLE_MENU'
      };
    }

    // 10. Category by name/slug
    const matchedCategory = (
      await this.prisma.menuCategory.findMany({
        include: { menuItems: { where: { isAvailable: true }, include: { category: true } } }
      })
    ).find(
      (c) =>
        q.includes(c.name.toLowerCase()) ||
        q.includes(c.slug.toLowerCase()) ||
        q.includes(c.slug.replace('-', ' '))
    );

    if (matchedCategory) {
      const availableCategoryItems = (matchedCategory.menuItems || []).filter((i: any) => i.isAvailable !== false);
      return {
        agentText: `Here are the dishes in **${matchedCategory.name}**:`,
        blocks: [this.displayBlockService.buildMenuItemListBlock(availableCategoryItems.slice(0, 8))],
        executionMode: 'SIMPLE_MENU'
      };
    }

    // 11. Ranked keyword dish search
    const STOPWORDS = new Set([
      'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from',
      'has', 'he', 'in', 'is', 'it', 'its', 'of', 'on', 'that', 'the',
      'to', 'was', 'were', 'will', 'with', 'i', 'me', 'my', 'we', 'our',
      'you', 'your', 'can', 'could', 'would', 'should', 'do', 'does', 'did',
      'have', 'having', 'get', 'got', 'order', 'ordering', 'buy', 'want',
      'need', 'like', 'how', 'much', 'many', 'what', 'where', 'when', 'who',
      'which', 'why', 'tell', 'show', 'give', 'please', 'food', 'dish',
      'dishes', 'item', 'items', 'menu', 'restaurant', 'express', 'mylapore',
      'authentic', 'traditional', 'south', 'indian', 'good', 'best', 'some',
      'any', 'make', 'made', 'prepare', 'prepared', 'cooked', 'cook', 'there'
    ]);

    const searchTokens = q
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOPWORDS.has(w));

    if (searchTokens.length > 0) {
      const scored = allItems.map((item) => {
        let score = 0;
        const name = item.name.toLowerCase();
        const catName = (item.category?.name || '').toLowerCase();
        const catSlug = (item.category?.slug || '').toLowerCase();
        const desc = item.description.toLowerCase();

        for (const token of searchTokens) {
          if ((token === 'idli' || token === 'idly') && (name.includes('idli') || name.includes('idly') || catSlug === 'batters')) score += 60;
          if ((token === 'dosa' || token === 'dosas') && (name.includes('dosa') || catSlug === 'batters')) score += 60;
          if (token === 'coffee' && name.includes('coffee')) score += 60;
          if (name.includes(token)) score += 40;
          if (catName.includes(token) || catSlug.includes(token)) score += 25;
          if (desc.includes(token)) score += 5;
        }
        return { item, score };
      });

      const highMatches = scored
        .filter((s) => s.score >= 25)
        .sort((a, b) => b.score - a.score)
        .map((s) => s.item);

      if (highMatches.length > 0) {
        return {
          agentText: `Found ${highMatches.length} option${highMatches.length > 1 ? 's' : ''} matching your search:`,
          blocks: [this.displayBlockService.buildMenuItemListBlock(highMatches.slice(0, 8))],
          executionMode: 'SIMPLE_MENU'
        };
      }
    }

    // 12. Hospitality fallback with categories
    return {
      agentText:
        'Namaskaram! I can help you browse our menu, search for dishes, or check dietary options (Jain, Vegan, Gluten-Free), ingredients, spice levels and prices. Choose a category below or ask me about a dish:',
      blocks: [await this.categoryBlock()],
      executionMode: 'SIMPLE_MENU'
    };
  }

  /**
   * Display blocks are readable only by the session that produced them: the caller must present the
   * chat session token, and the turn must belong to that session. Otherwise: 404.
   */
  async getDisplayBlocksByTurn(turnId: string, sessionToken: string) {
    const turn = await this.prisma.chatTurn.findFirst({
      where: { id: turnId, session: { sessionToken } },
      select: { id: true }
    });
    if (!turn) throw new NotFoundException('Turn not found');

    const blocks = await this.prisma.chatDisplayBlock.findMany({
      where: { turnId },
      orderBy: { createdAt: 'asc' }
    });

    return blocks.map((b) => ({
      id: b.id,
      turnId: b.turnId,
      requestId: b.requestId,
      catalogVersion: b.catalogVersion,
      type: b.type,
      payload: JSON.parse(b.payload),
      createdAt: b.createdAt,
      expiresAt: b.expiresAt
    }));
  }

  async getSimpleMenuCategories() {
    const { rows } = await this.getCategoriesCached();
    return rows;
  }

  async getSimpleMenuItems(categorySlug?: string, query?: string) {
    const items = await this.getAvailableItems();
    return items.filter((item: any) => {
      if (categorySlug && categorySlug !== 'all' && item.category?.slug !== categorySlug) {
        return false;
      }
      if (query) {
        const needle = query.toLowerCase();
        const hay = `${item.name || ''} ${item.description || ''}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }

  private async recordSystemTurn(
    sessionId: string,
    userQuery: string,
    agentText: string,
    fixedTurnToken?: string
  ): Promise<void> {
    if (typeof this.prisma.chatTurn?.create !== 'function') return;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const latest =
          typeof this.prisma.chatTurn.findFirst === 'function'
            ? await this.prisma.chatTurn.findFirst({
                where: { sessionId },
                orderBy: { turnNumber: 'desc' },
                select: { turnNumber: true }
              })
            : null;
        const turnNumber = (latest?.turnNumber || 0) + 1;
        await this.prisma.chatTurn.create({
          data: {
            sessionId,
            turnNumber,
            userQuery,
            agentText: agentText.slice(0, 1500),
            status: 'COMPLETED',
            turnToken: fixedTurnToken || this.generateTurnToken(sessionId, turnNumber)
          }
        });
        return;
      } catch (err: any) {
        if (err?.code === 'P2002' && attempt < 2) continue;
        return;
      }
    }
  }

  private scheduleExecutiveCaseLink(params: {
    sessionId: string;
    conversationId: string;
    nextTurnNumber: number;
    inferredCase: string | null;
    customerEmail: string | null;
    customerName: string | null;
    orderNumber?: string | null;
    reason: string;
    summary: string | null;
  }) {
    const adapter: any = this.salesforceAdapter;
    if (typeof adapter.ensureAndLinkCaseForMessagingSession === 'function') {
      void adapter
        .ensureAndLinkCaseForMessagingSession({
          conversationIdentifier: params.conversationId,
          caseNumber: params.inferredCase,
          customerEmail: params.customerEmail,
          customerName: params.customerName,
          orderNumber: params.orderNumber ?? null,
          reason: params.reason,
          summary: params.summary,
          allowCreateCase: true
        })
        .then(async (linkRes: any) => {
          if (linkRes?.caseNumber && linkRes.caseNumber !== params.inferredCase) {
            await this.recordSystemTurn(
              params.sessionId,
              '__sys:executive_case',
              `Linked Support Case ${linkRes.caseNumber}`
            );
          }
        })
        .catch(() => {});
    } else if (params.inferredCase) {
      void this.salesforceAdapter
        .linkMessagingSessionToCase?.(params.conversationId, params.inferredCase)
        ?.catch(() => {});
    }
  }

  async connectExecutive(
    sessionToken: string,
    body?: { reason?: string; caseNumber?: string }
  ) {
    const session = await this.prisma.chatSession.findUnique({
      where: { sessionToken },
      include: {
        user: { select: { id: true, email: true, name: true } },
        turns: { orderBy: { turnNumber: 'desc' }, take: 40 }
      }
    });
    if (!session) {
      throw new NotFoundException('Chat session not found. Please initialize a new session.');
    }

    if (!this.enhancedChatService) {
      return {
        connected: false,
        conversationId: null,
        channel: process.env.SALESFORCE_MIAW_CHANNEL_NAME || 'Enhanced Chat',
        queue: process.env.SALESFORCE_MIAW_QUEUE_NAME || 'Support Queue',
        message: 'Live customer executive chat is unavailable in this environment.'
      };
    }

    const activeOrder =
      session.userId && typeof this.prisma.order?.findFirst === 'function'
        ? await this.prisma.order
            .findFirst({
              where: {
                userId: session.userId,
                status: { notIn: ['DELIVERED', 'COMPLETED', 'CANCELLED', 'REFUNDED'] }
              },
              orderBy: { createdAt: 'desc' },
              select: { orderNumber: true, status: true, deliverySlot: true, total: true }
            })
            .catch(() => null)
        : null;

    const orderSummary = activeOrder
      ? `${activeOrder.orderNumber} (${activeOrder.status}, Slot: ${activeOrder.deliverySlot}, Total: $${Number(activeOrder.total).toFixed(2)})`
      : null;

    const contextTurns = [...(session.turns || [])]
      .reverse()
      .filter(
        (t: any) =>
          !String(t?.userQuery || '').startsWith('__sys:') ||
          t?.userQuery === '__sys:exec_msg'
      );

    const recentSummary = contextTurns
      .slice(-12)
      .map((t: any) =>
        t?.userQuery === '__sys:exec_msg'
          ? `[Prev Executive Chat] ${String(t.agentText || '').slice(0, 260)}`
          : `User: ${t.userQuery}${t.agentText ? `\nBot: ${String(t.agentText).slice(0, 240)}` : ''}`
      )
      .join('\n');

    const inferredCase =
      body?.caseNumber ||
      this.extractCaseNumberFromTurns(session.turns || []) ||
      null;

    const res = await this.enhancedChatService.startExecutiveSession(session.id, {
      customerName: session.user?.name ?? null,
      customerEmail: session.user?.email ?? null,
      caseNumber: inferredCase,
      orderSummary,
      reason: body?.reason || 'Customer requested to connect with a live customer executive.',
      summary: recentSummary || null
    });

    if (res.connected && res.conversationId) {
      this.scheduleExecutiveCaseLink({
        sessionId: session.id,
        conversationId: res.conversationId,
        nextTurnNumber: ((session.turns || [])[0]?.turnNumber || 0) + 1,
        inferredCase,
        customerEmail: session.user?.email ?? null,
        customerName: session.user?.name ?? null,
        orderNumber: activeOrder?.orderNumber ?? null,
        reason: body?.reason || 'Customer requested to connect with a live customer executive.',
        summary: recentSummary || null
      });
    }

    const contactHint = res.connected ? '' : await this.policyService.contactLine();
    return {
      ...res,
      message: res.connected
        ? 'Connected to our Customer Support Queue via live Enhanced Chat. A customer executive will join shortly.'
        : `Unable to reach live Enhanced Chat queue right now. Please try again or ${contactHint}.`
    };
  }

  async sendExecutiveMessage(sessionToken: string, message: string) {
    const session = await this.prisma.chatSession.findUnique({
      where: { sessionToken },
      select: { id: true }
    });
    if (!session) {
      throw new NotFoundException('Chat session not found.');
    }
    if (!this.enhancedChatService) {
      throw new BadRequestException('Enhanced Chat is not configured.');
    }
    const trimmed = message.trim();
    const res = await this.enhancedChatService.sendCustomerMessage(session.id, trimmed);
    if (!res.sent) {
      throw new BadRequestException('No active live customer executive session. Please reconnect first.');
    }
    await this.recordSystemTurn(session.id, '__sys:exec_msg', `[Customer]: ${trimmed}`);
    return res;
  }

  async getExecutiveMessages(sessionToken: string, afterTimestamp = 0) {
    const session = await this.prisma.chatSession.findUnique({
      where: { sessionToken },
      select: { id: true }
    });
    if (!session) {
      throw new NotFoundException('Chat session not found.');
    }
    if (!this.enhancedChatService) {
      return { connected: false, conversationId: null, entries: [] };
    }
    const polled = await this.enhancedChatService.pollEntries(session.id, afterTimestamp);
    const execEntries = Array.isArray(polled?.entries)
      ? polled.entries.filter((e: any) => e?.senderRole === 'EXECUTIVE' && e?.id && e?.text)
      : [];

    if (execEntries.length > 0 && typeof this.prisma.chatTurn?.findMany === 'function') {
      const existing = await this.prisma.chatTurn
        .findMany({
          where: { sessionId: session.id, userQuery: '__sys:exec_msg' },
          orderBy: { turnNumber: 'desc' },
          take: 50,
          select: { turnToken: true }
        })
        .catch(() => []);
      const seenTokens = new Set((existing || []).map((r: any) => r?.turnToken).filter(Boolean));
      for (const entry of execEntries) {
        const tokenKey = `exec:${entry.id}`;
        if (seenTokens.has(tokenKey)) continue;
        seenTokens.add(tokenKey);
        await this.recordSystemTurn(
          session.id,
          '__sys:exec_msg',
          `[${entry.senderName || 'Executive'}]: ${entry.text}`,
          tokenKey
        );
      }
    }

    return polled;
  }

  async disconnectExecutive(sessionToken: string) {
    const session = await this.prisma.chatSession.findUnique({
      where: { sessionToken },
      select: { id: true, execStartedAt: true }
    });
    if (!session) {
      throw new NotFoundException('Chat session not found.');
    }

    const adapter: any = this.salesforceAdapter;
    if (
      typeof adapter?.addCaseComment === 'function' &&
      typeof this.prisma.chatTurn?.findMany === 'function'
    ) {
      void (async () => {
        const turns = await this.prisma.chatTurn
          .findMany({
            where: { sessionId: session.id },
            orderBy: { turnNumber: 'desc' },
            take: 40
          })
          .catch(() => []);
        const inferredCase = this.extractCaseNumberFromTurns(turns || []);
        const startedMs = session.execStartedAt ? new Date(session.execStartedAt).getTime() : 0;
        const execMsgs = [...(turns || [])]
          .reverse()
          .filter(
            (t: any) =>
              t?.userQuery === '__sys:exec_msg' &&
              t?.agentText &&
              (!startedMs || !t?.createdAt || new Date(t.createdAt).getTime() >= startedMs - 5000)
          );
        if (inferredCase && execMsgs.length > 0) {
          const transcript = execMsgs.map((m: any) => m.agentText).join('\n');
          await adapter.addCaseComment({
            caseNumber: inferredCase,
            commentBody: `[Live Executive Chat Transcript]\n${transcript}`
          });
        }
      })().catch(() => {});
    }

    if (!this.enhancedChatService) {
      return { closed: true };
    }
    return this.enhancedChatService.closeSession(session.id);
  }
}
