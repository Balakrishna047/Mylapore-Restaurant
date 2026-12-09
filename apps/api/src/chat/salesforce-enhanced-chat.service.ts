import { Injectable, Logger, Optional } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { PrismaService } from '../prisma/prisma.service';

export interface EnhancedChatStartParams {
  customerName?: string | null;
  customerEmail?: string | null;
  summary?: string | null;
  caseNumber?: string | null;
  orderSummary?: string | null;
  reason?: string | null;
}

export interface EnhancedChatEntry {
  id: string;
  senderRole: 'CUSTOMER' | 'EXECUTIVE' | 'SYSTEM';
  senderName: string;
  text: string;
  timestamp: number;
}

interface ActiveMiawSession {
  conversationId: string;
  accessToken: string;
  createdAt: number;
  introMessageId?: string;
}

@Injectable()
export class SalesforceEnhancedChatService {
  private readonly logger = new Logger(SalesforceEnhancedChatService.name);
  private readonly sessions = new Map<string, ActiveMiawSession>();
  private static readonly SESSION_TTL_MS = 2 * 60 * 60 * 1000;
  private static readonly TOKEN_PREFIX = 'enc:v1:';

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  private getEncryptionKey(): Buffer {
    const secret =
      process.env.ENCRYPTION_KEY ||
      process.env.CHAT_HMAC_SECRET ||
      'mylapore-dev-miaw-fallback-key';
    return createHash('sha256').update(secret).digest();
  }

  private encryptToken(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.getEncryptionKey(), iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${SalesforceEnhancedChatService.TOKEN_PREFIX}${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
  }

  private decryptToken(stored: string): string | null {
    try {
      if (!stored.startsWith(SalesforceEnhancedChatService.TOKEN_PREFIX)) return null;
      const parts = stored.slice(SalesforceEnhancedChatService.TOKEN_PREFIX.length).split(':');
      if (parts.length !== 3) return null;
      const [ivHex, tagHex, dataHex] = parts;
      const iv = Buffer.from(ivHex, 'hex');
      const tag = Buffer.from(tagHex, 'hex');
      const data = Buffer.from(dataHex, 'hex');
      const decipher = createDecipheriv('aes-256-gcm', this.getEncryptionKey(), iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  }

  private getPrismaChatSession(): any | null {
    const cs = (this.prisma as any)?.chatSession;
    return cs && typeof cs.findUnique === 'function' ? cs : null;
  }

  private async loadSession(chatSessionId: string): Promise<ActiveMiawSession | null> {
    const cached = this.sessions.get(chatSessionId);
    if (cached) {
      if (Date.now() - cached.createdAt <= SalesforceEnhancedChatService.SESSION_TTL_MS) {
        return cached;
      }
      await this.clearPersistedSession(chatSessionId);
      return null;
    }

    const cs = this.getPrismaChatSession();
    if (!cs) return null;

    const row = await cs
      .findUnique({
        where: { id: chatSessionId },
        select: {
          execConversationId: true,
          execAccessToken: true,
          execIntroMessageId: true,
          execStartedAt: true
        }
      })
      .catch(() => null);

    if (!row?.execConversationId || !row?.execAccessToken || !row?.execStartedAt) {
      return null;
    }

    const createdAt = new Date(row.execStartedAt).getTime();
    if (!Number.isFinite(createdAt) || Date.now() - createdAt > SalesforceEnhancedChatService.SESSION_TTL_MS) {
      await this.clearPersistedSession(chatSessionId);
      return null;
    }

    const accessToken = this.decryptToken(row.execAccessToken);
    if (!accessToken) {
      await this.clearPersistedSession(chatSessionId);
      return null;
    }

    const hydrated: ActiveMiawSession = {
      conversationId: row.execConversationId,
      accessToken,
      createdAt,
      introMessageId: row.execIntroMessageId || undefined
    };
    this.sessions.set(chatSessionId, hydrated);
    return hydrated;
  }

  private async persistSession(chatSessionId: string, active: ActiveMiawSession): Promise<void> {
    this.sessions.set(chatSessionId, active);
    const cs = this.getPrismaChatSession();
    if (!cs || typeof cs.update !== 'function') return;

    await cs
      .update({
        where: { id: chatSessionId },
        data: {
          execConversationId: active.conversationId,
          execAccessToken: this.encryptToken(active.accessToken),
          execIntroMessageId: active.introMessageId ?? null,
          execStartedAt: new Date(active.createdAt)
        }
      })
      .catch((err: any) => this.logger.warn(`MIAW session DB persist skipped: ${err?.message}`));
  }

  private async clearPersistedSession(chatSessionId: string): Promise<void> {
    this.sessions.delete(chatSessionId);
    const cs = this.getPrismaChatSession();
    if (!cs || typeof cs.update !== 'function') return;

    await cs
      .update({
        where: { id: chatSessionId },
        data: {
          execConversationId: null,
          execAccessToken: null,
          execIntroMessageId: null,
          execStartedAt: null
        }
      })
      .catch(() => {});
  }

  isConfigured(): boolean {
    if (process.env.SALESFORCE_MIAW_ENABLED === 'false') return false;
    if (
      process.env.SALESFORCE_ENABLED !== 'true' &&
      process.env.SALESFORCE_MIAW_ENABLED !== 'true'
    ) {
      return false;
    }
    const { scrtUrl, orgId, esDeveloperName } = this.getConfig();
    return Boolean(scrtUrl && orgId && esDeveloperName);
  }

  private getConfig() {
    const scrtUrl = (process.env.SALESFORCE_MIAW_SCRT_URL || '').trim().replace(/\/+$/, '');
    const orgId = (process.env.SALESFORCE_MIAW_ORG_ID || '').trim();
    const esDeveloperName = (process.env.SALESFORCE_MIAW_DEPLOYMENT_NAME || '').trim();
    const channelName = (process.env.SALESFORCE_MIAW_CHANNEL_NAME || 'Enhanced Chat').trim();
    const queueName = (process.env.SALESFORCE_MIAW_QUEUE_NAME || 'Support Queue').trim();
    return { scrtUrl, orgId, esDeveloperName, channelName, queueName };
  }

  private pruneExpired() {
    const cutoff = Date.now() - SalesforceEnhancedChatService.SESSION_TTL_MS;
    for (const [k, v] of this.sessions.entries()) {
      if (v.createdAt < cutoff) this.sessions.delete(k);
    }
  }

  async hasActiveSession(chatSessionId: string): Promise<boolean> {
    return Boolean(await this.loadSession(chatSessionId));
  }

  async getActiveConversationId(chatSessionId: string): Promise<string | null> {
    const active = await this.loadSession(chatSessionId);
    return active ? active.conversationId : null;
  }

  async startExecutiveSession(
    chatSessionId: string,
    params: EnhancedChatStartParams
  ): Promise<{
    connected: boolean;
    conversationId: string | null;
    channel: string;
    queue: string;
  }> {
    this.pruneExpired();

    const { scrtUrl, orgId, esDeveloperName, channelName, queueName } = this.getConfig();

    const existing = await this.loadSession(chatSessionId);
    if (existing) {
      return {
        connected: true,
        conversationId: existing.conversationId,
        channel: channelName,
        queue: queueName
      };
    }

    if (!this.isConfigured()) {
      return {
        connected: false,
        conversationId: null,
        channel: channelName,
        queue: queueName
      };
    }

    const base = `${scrtUrl}/iamessage/api/v2`;

    try {
      const tokenRes = await fetch(`${base}/authorization/unauthenticated/access-token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orgId,
          esDeveloperName,
          capabilitiesVersion: '1',
          platform: 'Web'
        })
      });
      if (!tokenRes.ok) {
        this.logger.warn(`MIAW token failed: HTTP ${tokenRes.status} ${await tokenRes.text()}`);
        return {
          connected: false,
          conversationId: null,
          channel: channelName,
          queue: queueName
        };
      }
      const tokenData: any = await tokenRes.json();
      const accessToken: string | undefined = tokenData?.accessToken;
      if (!accessToken) {
        return {
          connected: false,
          conversationId: null,
          channel: channelName,
          queue: queueName
        };
      }

      const conversationId = uuidv4();
      const convRes = await fetch(`${base}/conversation`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          conversationId,
          esDeveloperName
        })
      });
      if (!convRes.ok) {
        this.logger.warn(`MIAW conversation create failed: HTTP ${convRes.status} ${await convRes.text()}`);
        return {
          connected: false,
          conversationId: null,
          channel: channelName,
          queue: queueName
        };
      }

      const contextLines = [
        '[Mylapore Web Chat -> Customer Executive Handoff]',
        `Customer: ${params.customerName || 'Guest Customer'}`,
        params.customerEmail ? `Email: ${params.customerEmail}` : null,
        params.caseNumber ? `Support Case #: ${params.caseNumber}` : null,
        params.orderSummary ? `Active Order: ${params.orderSummary}` : null,
        params.reason ? `Request: ${params.reason}` : null,
        params.summary ? `Recent Context:\n${params.summary}` : null
      ].filter(Boolean);

      const introMessageId = uuidv4();
      const sendIntro = () =>
        fetch(`${base}/conversation/${conversationId}/message`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            esDeveloperName,
            message: {
              id: introMessageId,
              messageType: 'StaticContentMessage',
              staticContent: {
                formatType: 'Text',
                text: contextLines.join('\n')
              }
            }
          })
        });
      try {
        await new Promise((r) => setTimeout(r, 400));
        let introRes = await sendIntro();
        if (!introRes.ok) {
          await new Promise((r) => setTimeout(r, 600));
          introRes = await sendIntro();
        }
        if (!introRes.ok) {
          this.logger.warn(`MIAW intro message HTTP ${introRes.status}`);
        }
      } catch (err: any) {
        this.logger.warn(`MIAW intro message error: ${err.message}`);
      }

      await this.persistSession(chatSessionId, {
        conversationId,
        accessToken,
        createdAt: Date.now(),
        introMessageId
      });

      this.logger.log(`Started Salesforce Enhanced Chat session ${conversationId} for ${chatSessionId}`);
      return {
        connected: true,
        conversationId,
        channel: channelName,
        queue: queueName
      };
    } catch (err: any) {
      this.logger.warn(`MIAW startExecutiveSession failed: ${err.message}`);
      return {
        connected: false,
        conversationId: null,
        channel: channelName,
        queue: queueName
      };
    }
  }

  async sendCustomerMessage(
    chatSessionId: string,
    text: string
  ): Promise<{ sent: boolean; entryId?: string; conversationId?: string }> {
    const active = await this.loadSession(chatSessionId);
    if (!active) {
      return { sent: false };
    }

    const { scrtUrl, esDeveloperName } = this.getConfig();
    const entryId = uuidv4();
    const res = await fetch(`${scrtUrl}/iamessage/api/v2/conversation/${active.conversationId}/message`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${active.accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        esDeveloperName,
        message: {
          id: entryId,
          messageType: 'StaticContentMessage',
          staticContent: {
            formatType: 'Text',
            text
          }
        }
      })
    });

    if (!res.ok) {
      if (res.status === 404 || res.status === 410) {
        await this.clearPersistedSession(chatSessionId);
      }
      this.logger.warn(`MIAW send message failed: HTTP ${res.status}`);
      return { sent: false };
    }
    return { sent: true, entryId, conversationId: active.conversationId };
  }

  async pollEntries(
    chatSessionId: string,
    afterTimestamp = 0
  ): Promise<{ connected: boolean; sessionEnded?: boolean; conversationId: string | null; entries: EnhancedChatEntry[] }> {
    const active = await this.loadSession(chatSessionId);
    if (!active) {
      return { connected: false, conversationId: null, entries: [] };
    }

    const { scrtUrl } = this.getConfig();
    const res = await fetch(
      `${scrtUrl}/iamessage/api/v2/conversation/${active.conversationId}/entries?limit=40`,
      {
        headers: {
          Authorization: `Bearer ${active.accessToken}`,
          Accept: 'application/json'
        }
      }
    );

    if (res.status === 404 || res.status === 410) {
      await this.clearPersistedSession(chatSessionId);
      return { connected: false, sessionEnded: true, conversationId: null, entries: [] };
    }
    if (!res.ok) {
      return { connected: true, conversationId: active.conversationId, entries: [] };
    }

    const data: any = await res.json();
    const rawEntries: any[] = Array.isArray(data?.conversationEntries) ? data.conversationEntries : [];
    const parsed: EnhancedChatEntry[] = [];
    let sessionEnded = false;

    for (const item of rawEntries) {
      const id = String(item?.identifier || item?.entryPayload?.id || '');
      if (!id || id === active.introMessageId) continue;

      const ts = Number(item?.transcriptedTimestamp || item?.clientTimestamp || 0);
      if (afterTimestamp > 0 && ts > 0 && ts <= afterTimestamp) continue;

      const entryType = String(item?.entryType || item?.entryPayload?.entryType || '');
      const senderRoleRaw = String(item?.sender?.role || '');

      if (entryType === 'Message') {
        const msgText = String(
          item?.entryPayload?.abstractMessage?.staticContent?.text ??
            item?.entryPayload?.abstractMessage?.text ??
            item?.messageText ??
            ''
        ).trim();
        if (!msgText) continue;

        const isCustomer = senderRoleRaw === 'EndUser';
        parsed.push({
          id,
          senderRole: isCustomer ? 'CUSTOMER' : 'EXECUTIVE',
          senderName:
            item?.senderDisplayName ||
            (isCustomer ? 'You' : 'Mylapore Customer Executive'),
          text: msgText,
          timestamp: ts || Date.now()
        });
      } else if (entryType === 'ParticipantChanged') {
        const entries: any[] = Array.isArray(item?.entryPayload?.entries)
          ? item.entryPayload.entries
          : [];
        for (const p of entries) {
          const role = String(p?.participant?.role || '');
          const op = String(p?.operation || '');
          const name = String(p?.displayName || 'Customer Executive');
          if (role === 'Agent' && op === 'add') {
            parsed.push({
              id: `${id}-join`,
              senderRole: 'SYSTEM',
              senderName: this.getConfig().queueName,
              text: `${name} has joined the chat.`,
              timestamp: ts || Date.now()
            });
          } else if (role === 'Agent' && op === 'remove') {
            parsed.push({
              id: `${id}-leave`,
              senderRole: 'SYSTEM',
              senderName: this.getConfig().queueName,
              text: `${name} has left the chat.`,
              timestamp: ts || Date.now()
            });
          }
        }
      } else if (entryType === 'CloseConversation' || entryType === 'ConversationEnded') {
        sessionEnded = true;
      }
    }

    if (sessionEnded) {
      await this.clearPersistedSession(chatSessionId);
    }

    parsed.sort((a, b) => a.timestamp - b.timestamp);
    return {
      connected: !sessionEnded,
      sessionEnded,
      conversationId: sessionEnded ? null : active.conversationId,
      entries: parsed
    };
  }

  async closeSession(chatSessionId: string): Promise<{ closed: boolean }> {
    const active = await this.loadSession(chatSessionId);
    await this.clearPersistedSession(chatSessionId);
    if (!active) return { closed: true };

    const { scrtUrl, esDeveloperName } = this.getConfig();
    await fetch(
      `${scrtUrl}/iamessage/api/v2/conversation/${active.conversationId}?esDeveloperName=${encodeURIComponent(esDeveloperName)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${active.accessToken}` }
      }
    ).catch(() => {});
    return { closed: true };
  }
}
