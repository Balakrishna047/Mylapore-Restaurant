import { Injectable, Logger } from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';

export interface EnhancedChatStartParams {
  customerName?: string | null;
  customerEmail?: string | null;
  summary?: string | null;
  caseNumber?: string | null;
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

  hasActiveSession(chatSessionId: string): boolean {
    const existing = this.sessions.get(chatSessionId);
    if (!existing) return false;
    if (Date.now() - existing.createdAt > SalesforceEnhancedChatService.SESSION_TTL_MS) {
      this.sessions.delete(chatSessionId);
      return false;
    }
    return true;
  }

  getActiveConversationId(chatSessionId: string): string | null {
    return this.hasActiveSession(chatSessionId)
      ? this.sessions.get(chatSessionId)!.conversationId
      : null;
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

    const existing = this.sessions.get(chatSessionId);
    if (existing && this.hasActiveSession(chatSessionId)) {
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

      this.sessions.set(chatSessionId, {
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
    const active = this.sessions.get(chatSessionId);
    if (!active || !this.hasActiveSession(chatSessionId)) {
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
      this.logger.warn(`MIAW send message failed: HTTP ${res.status}`);
      return { sent: false };
    }
    return { sent: true, entryId, conversationId: active.conversationId };
  }

  async pollEntries(
    chatSessionId: string,
    afterTimestamp = 0
  ): Promise<{ connected: boolean; sessionEnded?: boolean; conversationId: string | null; entries: EnhancedChatEntry[] }> {
    const active = this.sessions.get(chatSessionId);
    if (!active || !this.hasActiveSession(chatSessionId)) {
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
      this.sessions.delete(chatSessionId);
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
      this.sessions.delete(chatSessionId);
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
    const active = this.sessions.get(chatSessionId);
    if (!active) return { closed: true };

    const { scrtUrl, esDeveloperName } = this.getConfig();
    this.sessions.delete(chatSessionId);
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
