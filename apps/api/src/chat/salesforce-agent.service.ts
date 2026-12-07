import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import { PrismaService } from '../prisma/prisma.service';

export interface AgentTurnContext {
  /** Browser-held chat capability; used only to find our own ChatSession row. Never sent to Salesforce. */
  sessionToken: string;
  /** Opaque server-derived reference for the chat session (NOT the browser token). Sent as `session_ref`. */
  sessionRef: string;
  /** Per-turn HMAC capability. Sent as `turn_token`. Never exposed to the browser. */
  turnToken: string;
  /** Verified customer display name when authenticated; null for guests. */
  customerName?: string | null;
  /** Verified customer email when authenticated; null for guests. */
  customerEmail?: string | null;
  /** True only when backed by a verified JWT customer session. */
  isAuthenticated?: boolean;
  /** Deadline abort signal from ChatService TURN_DEADLINE_MS. */
  signal?: AbortSignal;
}

export interface AgentReply {
  text: string;
  /** Raw action results from the Agent API response when it exposes them (used to build dish cards). */
  actionResults: unknown[];
  /** True when Agentforce emitted an Escalate message (HumanEscalation / transfer to executive). */
  escalateRequested?: boolean;
}

const SESSION_MAX_AGE_MS = 25 * 60 * 1000;

/**
 * Salesforce Einstein Agent API client.
 * - The Agent API session (id + message sequence) is stored on the ChatSession row, so any server
 *   instance can continue a conversation.
 * - Every message carries the Agent API variables `session_ref` and `turn_token` so Salesforce actions
 *   can be bound to this exact turn.
 * - The agent id comes only from SALESFORCE_AGENT_ID; nothing is hardcoded.
 */
@Injectable()
export class SalesforceAgentService implements OnModuleInit {
  private readonly logger = new Logger(SalesforceAgentService.name);
  private cachedToken: { accessToken: string; expiresAt: number } | null = null;
  private inFlightToken: Promise<string | null> | null = null;
  private readonly prewarmInFlight = new Map<string, Promise<string | null>>();

  constructor(private prisma: PrismaService) {}

  onModuleInit() {
    if (this.isConfigured()) {
      // Pre-fetch OAuth access token at boot so the first customer chat turn avoids OAuth latency.
      void this.getAccessToken().catch(() => {});
    }
  }

  isConfigured(): boolean {
    return (
      process.env.SALESFORCE_ENABLED === 'true' &&
      !!process.env.SALESFORCE_INSTANCE_URL &&
      !!process.env.SALESFORCE_CLIENT_ID &&
      !!process.env.SALESFORCE_CLIENT_SECRET &&
      !!process.env.SALESFORCE_AGENT_ID
    );
  }

  private apiBase(): string {
    return (process.env.SALESFORCE_AGENT_API_BASE || 'https://api.salesforce.com/einstein/ai-agent/v1').replace(/\/+$/, '');
  }

  private async getAccessToken(forceRefresh = false, signal?: AbortSignal): Promise<string | null> {
    if (signal?.aborted) return null;
    if (forceRefresh) {
      this.cachedToken = null;
    } else if (this.cachedToken && Date.now() < this.cachedToken.expiresAt - 60_000) {
      return this.cachedToken.accessToken;
    }

    if (this.inFlightToken && !forceRefresh) {
      return this.inFlightToken;
    }

    const refreshPromise = (async () => {
      try {
        const params = new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: process.env.SALESFORCE_CLIENT_ID!,
          client_secret: process.env.SALESFORCE_CLIENT_SECRET!
        });
        const res = await fetch(`${process.env.SALESFORCE_INSTANCE_URL!.replace(/\/+$/, '')}/services/oauth2/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          body: params.toString(),
          signal
        });
        if (!res.ok) {
          this.logger.warn(`Salesforce OAuth failed with status ${res.status}`);
          return null;
        }
        const data: any = await res.json();
        if (!data.access_token) return null;
        this.cachedToken = {
          accessToken: data.access_token,
          expiresAt: Date.now() + (data.expires_in ? Number(data.expires_in) * 1000 : 110 * 60 * 1000)
        };
        return data.access_token;
      } catch (err: any) {
        this.logger.warn(`Salesforce OAuth exception: ${err.message}`);
        return null;
      } finally {
        if (this.inFlightToken === refreshPromise) {
          this.inFlightToken = null;
        }
      }
    })();

    this.inFlightToken = refreshPromise;
    return refreshPromise;
  }

  private async fetchWithTokenRefresh(
    url: string,
    buildInit: (token: string) => RequestInit,
    signal?: AbortSignal
  ): Promise<Response | null> {
    let token = await this.getAccessToken(false, signal);
    if (!token || signal?.aborted) return null;

    let res = await fetch(url, { ...buildInit(token), signal });
    if (res.status === 401 && !signal?.aborted) {
      this.logger.warn('Salesforce Agent API returned 401; invalidating OAuth token and retrying once');
      token = await this.getAccessToken(true, signal);
      if (!token || signal?.aborted) return null;
      res = await fetch(url, { ...buildInit(token), signal });
    }
    return res;
  }

  private async clearAgentSession(sessionToken: string): Promise<void> {
    await this.prisma.chatSession
      .update({
        where: { sessionToken },
        data: { agentSessionId: null, agentSequence: 0, agentSessionStartedAt: null }
      })
      .catch((e: any) => this.logger.warn(`Could not clear agent session: ${e.message}`));
  }

  private variables(ctx: AgentTurnContext, includeTurn: boolean) {
    const vars: Array<{ name: string; type: string; value: string | boolean }> = [
      { name: 'session_ref', type: 'Text', value: ctx.sessionRef },
      { name: 'customer_name', type: 'Text', value: ctx.customerName || '' },
      { name: 'customer_email', type: 'Text', value: ctx.customerEmail || '' },
      { name: 'is_authenticated', type: 'Boolean', value: Boolean(ctx.isAuthenticated) }
    ];
    if (includeTurn) vars.push({ name: 'turn_token', type: 'Text', value: ctx.turnToken });
    return vars;
  }

  /** Pre-warms OAuth + Agentforce session asynchronously (called on widget open / session init). */
  async prewarmSession(ctx: Omit<AgentTurnContext, 'turnToken' | 'signal'>): Promise<string | null> {
    if (!this.isConfigured() || !ctx.sessionToken) return null;
    if (typeof this.prisma?.chatSession?.findUnique !== 'function') return null;

    const existingPromise = this.prewarmInFlight.get(ctx.sessionToken);
    if (existingPromise) return existingPromise;

    const promise = (async () => {
      try {
        const row = await this.prisma.chatSession.findUnique({
          where: { sessionToken: ctx.sessionToken },
          select: { agentSessionId: true, agentSessionStartedAt: true }
        });
        if (!row) return null;

        const startedAt = row.agentSessionStartedAt ? row.agentSessionStartedAt.getTime() : 0;
        if (row.agentSessionId && Date.now() - startedAt <= SESSION_MAX_AGE_MS) {
          return row.agentSessionId;
        }

        const agentId = process.env.SALESFORCE_AGENT_ID!;
        const res = await this.fetchWithTokenRefresh(
          `${this.apiBase()}/agents/${agentId}/sessions`,
          (token) => ({
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              externalSessionKey: uuidv4(),
              instanceConfig: { endpoint: process.env.SALESFORCE_INSTANCE_URL },
              streamingCapabilities: { chunkTypes: ['Text'] },
              variables: this.variables({ ...ctx, turnToken: '' }, false),
              bypassUser: true
            })
          })
        );
        if (!res || !res.ok) return null;
        const sData: any = await res.json();
        const agentSessionId: string | null = sData.sessionId || null;
        if (!agentSessionId) return null;

        await this.prisma.chatSession
          .update({
            where: { sessionToken: ctx.sessionToken },
            data: { agentSessionId, agentSequence: 0, agentSessionStartedAt: new Date() }
          })
          .catch(() => {});

        return agentSessionId;
      } catch {
        return null;
      } finally {
        if (this.prewarmInFlight.get(ctx.sessionToken) === promise) {
          this.prewarmInFlight.delete(ctx.sessionToken);
        }
      }
    })();

    this.prewarmInFlight.set(ctx.sessionToken, promise);
    return promise;
  }

  private async ensureAgentSession(
    ctx: AgentTurnContext,
    agentId: string,
    onTouched: () => void
  ): Promise<string | null> {
    const inflight = this.prewarmInFlight.get(ctx.sessionToken);
    if (inflight && !ctx.signal?.aborted) {
      await Promise.race([
        inflight.catch(() => null),
        new Promise((r) => setTimeout(r, 4000))
      ]);
    }

    const row = await this.prisma.chatSession.findUnique({ where: { sessionToken: ctx.sessionToken } });
    if (!row || ctx.signal?.aborted) return null;

    let agentSessionId = row.agentSessionId;
    const startedAt = row.agentSessionStartedAt ? row.agentSessionStartedAt.getTime() : 0;
    if (!agentSessionId || Date.now() - startedAt > SESSION_MAX_AGE_MS) {
      const res = await this.fetchWithTokenRefresh(
        `${this.apiBase()}/agents/${agentId}/sessions`,
        (token) => ({
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            externalSessionKey: uuidv4(),
            instanceConfig: { endpoint: process.env.SALESFORCE_INSTANCE_URL },
            streamingCapabilities: { chunkTypes: ['Text'] },
            variables: this.variables(ctx, false),
            bypassUser: true
          })
        }),
        ctx.signal
      );
      if (!res || !res.ok) {
        this.logger.warn(`Agent session start failed${res ? ` with status ${res.status}` : ''}`);
        return null;
      }
      const sData: any = await res.json();
      agentSessionId = sData.sessionId || null;
      if (!agentSessionId) return null;
      onTouched();
      await this.prisma.chatSession.update({
        where: { sessionToken: ctx.sessionToken },
        data: { agentSessionId, agentSequence: 0, agentSessionStartedAt: new Date() }
      });
    }

    return agentSessionId;
  }

  /** Sends one user message; returns null when Agentforce is unavailable (caller degrades to SIMPLE_MENU). */
  async sendTurn(ctx: AgentTurnContext, userQuery: string): Promise<AgentReply | null> {
    if (!this.isConfigured() || ctx.signal?.aborted) return null;

    const agentId = process.env.SALESFORCE_AGENT_ID!;
    let touchedSessionState = false;

    try {
      const agentSessionId = await this.ensureAgentSession(ctx, agentId, () => {
        touchedSessionState = true;
      });
      if (!agentSessionId || ctx.signal?.aborted) {
        if (touchedSessionState) await this.clearAgentSession(ctx.sessionToken);
        return null;
      }

      // Atomic increment: concurrent instances can never reuse a sequence number.
      touchedSessionState = true;
      const bumped = await this.prisma.chatSession.update({
        where: { sessionToken: ctx.sessionToken },
        data: { agentSequence: { increment: 1 } }
      });

      const res = await this.fetchWithTokenRefresh(
        `${this.apiBase()}/sessions/${agentSessionId}/messages`,
        (token) => ({
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            message: { sequenceId: bumped.agentSequence, type: 'Text', text: userQuery },
            variables: this.variables(ctx, true)
          })
        }),
        ctx.signal
      );

      if (!res || !res.ok) {
        await this.clearAgentSession(ctx.sessionToken);
        this.logger.warn(`Agent message failed${res ? ` with status ${res.status}` : ''}`);
        return null;
      }

      const msgData: any = await res.json();
      const messages: any[] = Array.isArray(msgData.messages) ? msgData.messages : [];
      let text = String(messages.find((m) => typeof m?.message === 'string')?.message || '')
        .replace(/^ESType Message\s*/i, '')
        .trim();
      const hasEscalate = messages.some((m) => String(m?.type || '').toLowerCase() === 'escalate');
      if (!text && hasEscalate) {
        text =
          'I have escalated your request to our support team. If a live representative does not connect right away here, I can log a priority support case for you right now or you can submit one on the Support page.';
      }
      if (!text) {
        await this.clearAgentSession(ctx.sessionToken);
        return null;
      }
      const actionResults = messages.flatMap((m) => (Array.isArray(m?.result) ? m.result : []));
      return { text, actionResults, escalateRequested: hasEscalate };
    } catch (err: any) {
      if (touchedSessionState) {
        await this.clearAgentSession(ctx.sessionToken);
      }
      this.logger.warn(`Salesforce Agent call failed: ${err.message}`);
      return null;
    }
  }

  /** Streams Agentforce SSE TEXT_CHUNK tokens in real time while returning the finalized AgentReply. */
  async sendTurnStream(
    ctx: AgentTurnContext,
    userQuery: string,
    onDelta?: (delta: string) => void
  ): Promise<AgentReply | null> {
    if (!this.isConfigured() || ctx.signal?.aborted) return null;

    const agentId = process.env.SALESFORCE_AGENT_ID!;
    let touchedSessionState = false;

    try {
      const agentSessionId = await this.ensureAgentSession(ctx, agentId, () => {
        touchedSessionState = true;
      });
      if (!agentSessionId || ctx.signal?.aborted) {
        if (touchedSessionState) await this.clearAgentSession(ctx.sessionToken);
        return null;
      }

      touchedSessionState = true;
      const bumped = await this.prisma.chatSession.update({
        where: { sessionToken: ctx.sessionToken },
        data: { agentSequence: { increment: 1 } }
      });

      const res = await this.fetchWithTokenRefresh(
        `${this.apiBase()}/sessions/${agentSessionId}/messages/stream`,
        (token) => ({
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'text/event-stream'
          },
          body: JSON.stringify({
            message: { sequenceId: bumped.agentSequence, type: 'Text', text: userQuery },
            variables: this.variables(ctx, true)
          })
        }),
        ctx.signal
      );

      if (!res || !res.ok || !res.body) {
        await this.clearAgentSession(ctx.sessionToken);
        this.logger.warn(`Agent stream failed${res ? ` with status ${res.status}` : ''}`);
        return null;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = '';
      let streamedText = '';
      let informText = '';
      let actionResults: unknown[] = [];
      let hasEscalate = false;

      const processLine = (rawLine: string) => {
        const line = rawLine.replace(/\r$/, '');
        if (!line) {
          currentEvent = '';
          return;
        }
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim();
          return;
        }
        if (!line.startsWith('data:')) return;
        const payloadStr = line.slice(5).trim();
        if (!payloadStr) return;

        try {
          const data: any = JSON.parse(payloadStr);
          const msg = data?.message || data;
          const msgType = String(msg?.type || currentEvent || '').toLowerCase();

          if (msgType === 'textchunk' || currentEvent.toUpperCase() === 'TEXT_CHUNK') {
            const delta = typeof msg?.message === 'string' ? msg.message : '';
            if (delta) {
              streamedText += delta;
              onDelta?.(delta);
            }
          } else if (msgType === 'inform' || currentEvent.toUpperCase() === 'INFORM') {
            if (typeof msg?.message === 'string' && msg.message.trim()) {
              informText = msg.message;
            }
            if (Array.isArray(msg?.result)) {
              actionResults = [...actionResults, ...msg.result];
            }
          } else if (msgType === 'escalate' || currentEvent.toUpperCase() === 'ESCALATE') {
            hasEscalate = true;
          }
        } catch {
          /* ignore non-JSON SSE keepalive/comment frames */
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          processLine(line);
        }
      }
      if (buffer.trim()) {
        processLine(buffer);
      }

      let text = String(informText || streamedText || '')
        .replace(/^ESType Message\s*/i, '')
        .trim();
      if (!text && hasEscalate) {
        text =
          'I have escalated your request to our support team. If a live representative does not connect right away here, I can log a priority support case for you right now or you can submit one on the Support page.';
      }
      if (!text) {
        await this.clearAgentSession(ctx.sessionToken);
        return null;
      }

      return { text, actionResults, escalateRequested: hasEscalate };
    } catch (err: any) {
      if (touchedSessionState) {
        await this.clearAgentSession(ctx.sessionToken);
      }
      this.logger.warn(`Salesforce Agent stream failed: ${err.message}`);
      return null;
    }
  }
}
