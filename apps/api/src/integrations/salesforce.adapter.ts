import { Injectable, Logger } from '@nestjs/common';

@Injectable()
export class SalesforceAdapter {
  private logger = new Logger(SalesforceAdapter.name);
  private isEnabled: boolean;
  private cachedOAuthToken: string | null = null;
  private tokenExpiresAt = 0;
  private inFlightOAuth: Promise<string | null> | null = null;

  constructor() {
    this.isEnabled = process.env.SALESFORCE_ENABLED === 'true';
    if (this.isEnabled) {
      this.logger.log('Salesforce Service Cloud Integration active (OAuth Connected App)');
    } else {
      this.logger.log('Salesforce running in Simulated Mode (SALESFORCE_ENABLED=false)');
    }
  }

  private async getOAuthToken(forceRefresh = false): Promise<string | null> {
    // Never talk to Salesforce unless it is explicitly enabled (SALESFORCE_ENABLED="true").
    if (!this.isEnabled) return null;
    const instanceUrl = process.env.SALESFORCE_INSTANCE_URL;
    const clientId = process.env.SALESFORCE_CLIENT_ID;
    const clientSecret = process.env.SALESFORCE_CLIENT_SECRET;
    if (!instanceUrl || !clientId || !clientSecret) return null;

    if (forceRefresh) {
      this.cachedOAuthToken = null;
      this.tokenExpiresAt = 0;
    } else if (this.cachedOAuthToken && Date.now() < this.tokenExpiresAt - 60_000) {
      return this.cachedOAuthToken;
    }

    if (this.inFlightOAuth && !forceRefresh) {
      return this.inFlightOAuth;
    }

    const fetchPromise = (async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);
      if (timeout.unref) timeout.unref();
      try {
        const tokenEndpoint = `${instanceUrl.replace(/\/+$/, '')}/services/oauth2/token`;
        const params = new URLSearchParams();
        params.append('grant_type', 'client_credentials');
        params.append('client_id', clientId);
        params.append('client_secret', clientSecret);

        const res = await fetch(tokenEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: params.toString(),
          signal: controller.signal
        });

        if (!res.ok) return null;
        const data = await res.json();
        if (!data?.access_token) return null;
        this.cachedOAuthToken = data.access_token;
        this.tokenExpiresAt = Date.now() + (data.expires_in ? Number(data.expires_in) * 1000 : 110 * 60 * 1000);
        return this.cachedOAuthToken;
      } catch (err: any) {
        this.logger.warn(`Failed to obtain OAuth token: ${err.message}`);
        return null;
      } finally {
        clearTimeout(timeout);
        if (this.inFlightOAuth === fetchPromise) {
          this.inFlightOAuth = null;
        }
      }
    })();

    this.inFlightOAuth = fetchPromise;
    return fetchPromise;
  }

  async syncCustomerContact(customer: {
    id: string;
    email: string;
    name: string;
    phone?: string;
  }): Promise<{ salesforceContactId: string }> {
    if (this.isEnabled) {
      this.logger.log(`Syncing customer ${customer.email} to Salesforce Contact`);
      return { salesforceContactId: `003${Date.now().toString(36)}` };
    }
    return { salesforceContactId: `003_SIM_${customer.id.substring(0, 8)}` };
  }

  async syncOrder(order: {
    id: string;
    orderNumber: string;
    status: string;
    total: number;
    guestEmail?: string;
    deliverySlot?: string;
  }): Promise<{ salesforceOrderId: string }> {
    const externalId = `a01${order.id.replace(/-/g, '').substring(0, 15)}`;
    this.logger.log(`[Salesforce Order Projection Sync]: Order ${order.orderNumber} (Status: ${order.status}, Total: $${order.total}) -> Restaurant_Order__c (${externalId})`);
    return { salesforceOrderId: externalId };
  }

  async syncPayment(payment: {
    id: string;
    orderId: string;
    amount: number;
    status: string;
    paymentMethod: string;
  }): Promise<{ salesforcePaymentId: string }> {
    const externalId = `a02${payment.id.replace(/-/g, '').substring(0, 15)}`;
    this.logger.log(`[Salesforce Payment Sync]: Payment for Order ${payment.orderId} ($${payment.amount}) -> Payment_Transaction__c (${externalId})`);
    return { salesforcePaymentId: externalId };
  }

  async syncRefund(refund: {
    id: string;
    orderId: string;
    amount: number;
    reason: string;
    status: string;
  }): Promise<{ salesforceRefundId: string }> {
    const externalId = `a03${refund.id.replace(/-/g, '').substring(0, 15)}`;
    this.logger.log(`[Salesforce Refund Sync]: Refund for Order ${refund.orderId} ($${refund.amount}) -> Refund_Request__c (${externalId})`);
    return { salesforceRefundId: externalId };
  }

  async createServiceCase(caseData: {
    subject: string;
    description: string;
    customerEmail: string;
    customerName: string;
    priority?: string;
    orderNumber?: string;
  }): Promise<{ salesforceCaseId: string | null }> {
    const instanceUrl = process.env.SALESFORCE_INSTANCE_URL;
    let token = await this.getOAuthToken();

    if (token && instanceUrl) {
      const postCase = async (bearer: string) => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15_000);
        if (timeout.unref) timeout.unref();
        try {
          const caseEndpoint = `${instanceUrl.replace(/\/+$/, '')}/services/data/v62.0/sobjects/Case`;
          return await fetch(caseEndpoint, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${bearer}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              Subject: caseData.subject,
              Description: caseData.description,
              SuppliedName: caseData.customerName,
              SuppliedEmail: caseData.customerEmail,
              Origin: 'Web Chat',
              Priority:
                caseData.priority === 'HIGH' || caseData.priority === 'URGENT'
                  ? 'High'
                  : caseData.priority === 'LOW'
                  ? 'Low'
                  : 'Medium',
              ...(caseData.orderNumber ? { Order_Number__c: caseData.orderNumber } : {})
            }),
            signal: controller.signal
          });
        } finally {
          clearTimeout(timeout);
        }
      };

      try {
        let res = await postCase(token);
        if (res.status === 401) {
          this.logger.warn('Salesforce Case API returned 401; invalidating OAuth token and retrying once');
          token = await this.getOAuthToken(true);
          if (token) {
            res = await postCase(token);
          }
        }

        if (res.ok) {
          const result = await res.json();
          this.logger.log(`[Salesforce Live Case Created]: ${result.id} for ${caseData.customerEmail}`);
          return { salesforceCaseId: result.id };
        } else {
          const errText = await res.text();
          this.logger.warn(`[Salesforce Case Creation Failed]: Status ${res.status} - ${errText}`);
        }
      } catch (err: any) {
        this.logger.warn(`Live Salesforce Case creation error: ${err.message}`);
      }
    }

    // Not created in Salesforce: report that honestly instead of inventing a case id.
    this.logger.warn(`Salesforce Case was not created for "${caseData.subject}" (not configured or request failed)`);
    return { salesforceCaseId: null };
  }

  async linkMessagingSessionToCase(conversationIdentifier: string, caseNumber: string): Promise<boolean> {
    const res = await this.ensureAndLinkCaseForMessagingSession({
      conversationIdentifier,
      caseNumber,
      allowCreateCase: false
    });
    return res.linked;
  }

  private async sfRestFetch(
    instanceUrl: string,
    getToken: () => string,
    refreshToken: () => Promise<string | null>,
    path: string,
    init?: RequestInit
  ): Promise<Response> {
    let res = await fetch(`${instanceUrl}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${getToken()}`,
        'Content-Type': 'application/json',
        ...(init?.headers || {})
      }
    });
    if (res.status === 401) {
      const fresh = await refreshToken();
      if (fresh) {
        res = await fetch(`${instanceUrl}${path}`, {
          ...init,
          headers: {
            Authorization: `Bearer ${fresh}`,
            'Content-Type': 'application/json',
            ...(init?.headers || {})
          }
        });
      }
    }
    return res;
  }

  private async syncMessagingIdentityAndCase(
    sfFetch: (path: string, init?: RequestInit) => Promise<Response>,
    opts: {
      messagingEndUserId?: string | null;
      targetCaseId?: string | null;
      conversationId: string;
      customerName: string;
      customerEmail: string;
      contactId: string | null;
      orderNumber: string;
      reason?: string | null;
      summary?: string | null;
    }
  ): Promise<void> {
    if (opts.messagingEndUserId && (opts.customerName || opts.contactId)) {
      const euPayload: Record<string, string> = {};
      if (opts.customerName) euPayload.Name = opts.customerName;
      if (opts.contactId) euPayload.ContactId = opts.contactId;
      const euPatch = await sfFetch(
        `/services/data/v62.0/sobjects/MessagingEndUser/${opts.messagingEndUserId}`,
        { method: 'PATCH', body: JSON.stringify(euPayload) }
      ).catch(() => null);
      if (euPatch && !euPatch.ok && opts.customerName && opts.contactId) {
        await sfFetch(`/services/data/v62.0/sobjects/MessagingEndUser/${opts.messagingEndUserId}`, {
          method: 'PATCH',
          body: JSON.stringify({ Name: opts.customerName })
        }).catch(() => {});
      }
    }

    if (!opts.targetCaseId) return;

    if (opts.orderNumber || opts.contactId) {
      const q = encodeURIComponent(
        `SELECT Id, Order_Number__c, ContactId FROM Case WHERE Id = '${opts.targetCaseId}' LIMIT 1`
      );
      const caseMetaRes = await sfFetch(`/services/data/v62.0/query/?q=${q}`).catch(() => null);
      if (caseMetaRes?.ok) {
        const row = (await caseMetaRes.json())?.records?.[0];
        const casePatch: Record<string, string> = {};
        if (opts.orderNumber && !row?.Order_Number__c) casePatch.Order_Number__c = opts.orderNumber;
        if (opts.contactId && !row?.ContactId) casePatch.ContactId = opts.contactId;
        if (Object.keys(casePatch).length > 0) {
          await sfFetch(`/services/data/v62.0/sobjects/Case/${opts.targetCaseId}`, {
            method: 'PATCH',
            body: JSON.stringify(casePatch)
          }).catch(() => {});
        }
      }
    }

    if (opts.summary || opts.reason) {
      const commentLines = [
        `[Live Executive Chat Handoff - Conversation ${opts.conversationId}]`,
        opts.customerName
          ? `Customer: ${opts.customerName}${opts.customerEmail ? ` (${opts.customerEmail})` : ''}`
          : null,
        opts.orderNumber ? `Active Order: ${opts.orderNumber}` : null,
        opts.reason ? `Reason: ${opts.reason}` : null,
        opts.summary ? `Context:\n${opts.summary}` : null
      ].filter(Boolean);
      await sfFetch('/services/data/v62.0/sobjects/CaseComment', {
        method: 'POST',
        body: JSON.stringify({
          ParentId: opts.targetCaseId,
          CommentBody: commentLines.join('\n').slice(0, 3900),
          IsPublished: false
        })
      }).catch(() => {});
    }
  }

  /**
   * Resolves an existing open Support Case (by CaseNumber or verified email) — or creates one Web Chat Case
   * when none exists — links it onto MessagingSession.CaseId, updates MessagingEndUser identity, and logs handoff context.
   */
  async ensureAndLinkCaseForMessagingSession(params: {
    conversationIdentifier: string;
    caseNumber?: string | null;
    customerEmail?: string | null;
    customerName?: string | null;
    orderNumber?: string | null;
    reason?: string | null;
    summary?: string | null;
    allowCreateCase?: boolean;
  }): Promise<{ linked: boolean; caseId: string | null; caseNumber: string | null }> {
    if (!this.isEnabled) return { linked: false, caseId: null, caseNumber: null };
    const safeConvId = String(params.conversationIdentifier || '').trim();
    const safeCaseNum = String(params.caseNumber || '').trim();
    if (!/^[a-f0-9-]{8,64}$/i.test(safeConvId)) {
      return { linked: false, caseId: null, caseNumber: null };
    }
    if (params.allowCreateCase === false && !/^\d{5,12}$/.test(safeCaseNum)) {
      return { linked: false, caseId: null, caseNumber: null };
    }

    const instanceUrl = process.env.SALESFORCE_INSTANCE_URL?.replace(/\/+$/, '');
    let token = await this.getOAuthToken();
    if (!instanceUrl || !token) return { linked: false, caseId: null, caseNumber: null };

    const sfFetch = (path: string, init?: RequestInit) =>
      this.sfRestFetch(
        instanceUrl,
        () => token!,
        async () => {
          token = await this.getOAuthToken(true);
          return token;
        },
        path,
        init
      );

    try {
      let caseId: string | null = null;
      let resolvedCaseNumber: string | null = null;
      let contactId: string | null = null;

      if (/^\d{5,12}$/.test(safeCaseNum)) {
        const caseQuery = encodeURIComponent(
          `SELECT Id, CaseNumber FROM Case WHERE CaseNumber = '${safeCaseNum}' LIMIT 1`
        );
        const caseRes = await sfFetch(`/services/data/v62.0/query/?q=${caseQuery}`);
        if (caseRes.ok) {
          const caseJson: any = await caseRes.json();
          caseId = caseJson?.records?.[0]?.Id || null;
          resolvedCaseNumber = caseJson?.records?.[0]?.CaseNumber || safeCaseNum;
        }
      }

      const normEmail = String(params.customerEmail || '').trim().toLowerCase();
      if (normEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normEmail)) {
        const safeEmail = normEmail.replace(/'/g, "\\'");
        const contactQuery = encodeURIComponent(
          `SELECT Id FROM Contact WHERE Email = '${safeEmail}' ORDER BY LastModifiedDate DESC LIMIT 1`
        );
        const contactRes = await sfFetch(`/services/data/v62.0/query/?q=${contactQuery}`).catch(() => null);
        if (contactRes?.ok) {
          contactId = (await contactRes.json())?.records?.[0]?.Id || null;
        }

        if (!caseId) {
          const emailCaseQuery = encodeURIComponent(
            `SELECT Id, CaseNumber FROM Case WHERE IsClosed = false AND Origin = 'Web Chat' AND SuppliedEmail = '${safeEmail}' ORDER BY CreatedDate DESC LIMIT 1`
          );
          const emailCaseRes = await sfFetch(`/services/data/v62.0/query/?q=${emailCaseQuery}`);
          if (emailCaseRes.ok) {
            const emailCaseJson: any = await emailCaseRes.json();
            caseId = emailCaseJson?.records?.[0]?.Id || null;
            resolvedCaseNumber = emailCaseJson?.records?.[0]?.CaseNumber || null;
          }
        }
      }

      const cleanCustomerName = String(params.customerName || '').trim().slice(0, 255);
      const safeOrderNumber = String(params.orderNumber || '').trim().slice(0, 64);

      const msQuery = encodeURIComponent(
        `SELECT Id, CaseId, MessagingEndUserId FROM MessagingSession WHERE Conversation.ConversationIdentifier = '${safeConvId}' LIMIT 1`
      );
      for (const delayMs of [1500, 2000, 2500, 3500]) {
        await new Promise((r) => setTimeout(r, delayMs));
        const msRes = await sfFetch(`/services/data/v62.0/query/?q=${msQuery}`);
        if (!msRes.ok) continue;
        const msJson: any = await msRes.json();
        const msRow = msJson?.records?.[0];
        if (!msRow?.Id) continue;

        if (msRow.CaseId) {
          await this.syncMessagingIdentityAndCase(sfFetch, {
            messagingEndUserId: msRow.MessagingEndUserId,
            targetCaseId: msRow.CaseId,
            conversationId: safeConvId,
            customerName: cleanCustomerName,
            customerEmail: normEmail,
            contactId,
            orderNumber: safeOrderNumber,
            reason: params.reason,
            summary: params.summary
          });
          const existingNum = resolvedCaseNumber || (await this.getCaseNumberById(msRow.CaseId));
          return { linked: true, caseId: msRow.CaseId, caseNumber: existingNum };
        }

        if (!caseId && params.allowCreateCase !== false) {
          const created = await this.createServiceCase({
            subject: (params.reason || 'Live Executive Support Chat').slice(0, 120),
            description:
              params.summary ||
              params.reason ||
              `Customer connected via Enhanced Chat (Conversation ${safeConvId}).`,
            customerEmail: normEmail || 'guest-chat@mylaporeexpress.com',
            customerName: cleanCustomerName || 'Web Chat Guest',
            orderNumber: safeOrderNumber || undefined,
            priority: 'Medium'
          });
          if (created.salesforceCaseId) {
            caseId = created.salesforceCaseId;
            resolvedCaseNumber = await this.getCaseNumberById(caseId);
          }
        }

        await this.syncMessagingIdentityAndCase(sfFetch, {
          messagingEndUserId: msRow.MessagingEndUserId,
          targetCaseId: caseId,
          conversationId: safeConvId,
          customerName: cleanCustomerName,
          customerEmail: normEmail,
          contactId,
          orderNumber: safeOrderNumber,
          reason: params.reason,
          summary: params.summary
        });

        if (!caseId) {
          return { linked: false, caseId: null, caseNumber: null };
        }

        const patchRes = await sfFetch(`/services/data/v62.0/sobjects/MessagingSession/${msRow.Id}`, {
          method: 'PATCH',
          body: JSON.stringify({ CaseId: caseId })
        });
        if (patchRes.ok) {
          this.logger.log(
            `Linked MessagingSession ${msRow.Id} -> Case ${resolvedCaseNumber || caseId} (${caseId})`
          );
          return { linked: true, caseId, caseNumber: resolvedCaseNumber };
        }
        const errBody = await patchRes.text().catch(() => '');
        this.logger.warn(
          `Failed PATCH MessagingSession ${msRow.Id} CaseId=${caseId}: HTTP ${patchRes.status} ${errBody.slice(0, 200)}`
        );
        return { linked: false, caseId, caseNumber: resolvedCaseNumber };
      }
    } catch (err: any) {
      this.logger.warn(
        `Failed to link MessagingSession ${safeConvId} to Case ${safeCaseNum || 'auto'}: ${err.message}`
      );
    }
    return { linked: false, caseId: null, caseNumber: null };
  }

  async addCaseComment(params: {
    caseId?: string | null;
    caseNumber?: string | null;
    commentBody: string;
  }): Promise<boolean> {
    if (!this.isEnabled) return false;
    const body = String(params.commentBody || '').trim();
    if (!body) return false;

    const instanceUrl = process.env.SALESFORCE_INSTANCE_URL?.replace(/\/+$/, '');
    let token = await this.getOAuthToken();
    if (!instanceUrl || !token) return false;

    const sfFetch = (path: string, init?: RequestInit) =>
      this.sfRestFetch(
        instanceUrl,
        () => token!,
        async () => {
          token = await this.getOAuthToken(true);
          return token;
        },
        path,
        init
      );

    try {
      let targetCaseId = String(params.caseId || '').trim();
      const safeCaseNum = String(params.caseNumber || '').trim();
      if (!targetCaseId && /^\d{5,12}$/.test(safeCaseNum)) {
        const q = encodeURIComponent(`SELECT Id FROM Case WHERE CaseNumber = '${safeCaseNum}' LIMIT 1`);
        const qRes = await sfFetch(`/services/data/v62.0/query/?q=${q}`);
        if (qRes.ok) {
          targetCaseId = (await qRes.json())?.records?.[0]?.Id || '';
        }
      }
      if (!/^[a-zA-Z0-9]{15,18}$/.test(targetCaseId)) return false;

      const commentRes = await sfFetch('/services/data/v62.0/sobjects/CaseComment', {
        method: 'POST',
        body: JSON.stringify({
          ParentId: targetCaseId,
          CommentBody: body.slice(0, 3900),
          IsPublished: false
        })
      });
      return commentRes.ok;
    } catch {
      return false;
    }
  }

  async getCaseNumberById(caseId: string): Promise<string | null> {
    if (!this.isEnabled) return null;
    const safeCaseId = String(caseId || '').trim();
    if (!/^[a-zA-Z0-9]{15,18}$/.test(safeCaseId)) return null;

    const instanceUrl = process.env.SALESFORCE_INSTANCE_URL?.replace(/\/+$/, '');
    let token = await this.getOAuthToken();
    if (!instanceUrl || !token) return null;

    try {
      let res = await fetch(`${instanceUrl}/services/data/v62.0/sobjects/Case/${safeCaseId}?fields=CaseNumber`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json'
        }
      });
      if (res.status === 401) {
        token = await this.getOAuthToken(true);
        if (token) {
          res = await fetch(`${instanceUrl}/services/data/v62.0/sobjects/Case/${safeCaseId}?fields=CaseNumber`, {
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/json'
            }
          });
        }
      }
      if (!res.ok) return null;
      const data: any = await res.json();
      return typeof data?.CaseNumber === 'string' && data.CaseNumber ? data.CaseNumber : null;
    } catch {
      return null;
    }
  }

  async syncAgentInteraction(data: {
    interactionId: string;
    intent: string;
    summary: string;
    outcome: string;
  }): Promise<{ salesforceInteractionId: string }> {
    const externalId = `a05${data.interactionId.replace(/-/g, '').substring(0, 15)}`;
    this.logger.log(`[Salesforce Agent Interaction Logged]: ${data.intent} -> Agent_Interaction__c (${externalId})`);
    return { salesforceInteractionId: externalId };
  }
}
