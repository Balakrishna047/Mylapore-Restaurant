import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import Stripe from 'stripe';

export interface CreatePaymentIntentResult {
  paymentIntentId: string;
  clientSecret: string;
  amount: number;
  currency: string;
}

/**
 * Stripe is used whenever STRIPE_SECRET_KEY is set; a broken key stops the app from starting rather than
 * silently falling back to fake payments. Simulated (demo) mode exists only when NO key is set, and in
 * production it must additionally be enabled on purpose with PAYMENTS_DEMO_MODE=true.
 */
@Injectable()
export class StripeAdapter {
  private stripe: Stripe | null = null;
  private logger = new Logger(StripeAdapter.name);

  constructor() {
    const key = (process.env.STRIPE_SECRET_KEY || '').trim();
    if (key) {
      // Throws on an invalid configuration: fail closed.
      this.stripe = new Stripe(key, { apiVersion: '2024-12-18.acacia' as any });
      this.logger.log('Stripe client initialized');
    } else {
      this.logger.warn('STRIPE_SECRET_KEY not set: payments run in SIMULATED demo mode (no money moves)');
    }
  }

  /** True when no real Stripe client is configured: intents are pi_sim_* and no money moves. */
  isSimulated(): boolean {
    return this.stripe === null;
  }

  /** Demo checkout is allowed locally; in production only with an explicit PAYMENTS_DEMO_MODE=true. */
  isSimulationAllowed(): boolean {
    return process.env.NODE_ENV !== 'production' || process.env.PAYMENTS_DEMO_MODE === 'true';
  }

  /** Browser-safe key for Stripe.js. Never the secret key. */
  getPublishableKey(): string | null {
    const k = (process.env.STRIPE_PUBLISHABLE_KEY || '').trim();
    return k.startsWith('pk_') ? k : null;
  }

  async createPaymentIntent(params: {
    amountInCents: number;
    currency?: string;
    orderNumber: string;
    orderId?: string;
    customerEmail?: string;
  }): Promise<CreatePaymentIntentResult> {
    const currency = params.currency || 'usd';

    if (this.stripe) {
      const intent = await this.stripe.paymentIntents.create(
        {
          amount: params.amountInCents,
          currency,
          description: `Mylapore Express Order ${params.orderNumber}`,
          receipt_email: params.customerEmail,
          automatic_payment_methods: { enabled: true },
          metadata: { orderNumber: params.orderNumber, orderId: params.orderId || '' }
        },
        { idempotencyKey: `order-intent-${params.orderId || params.orderNumber}-${params.amountInCents}` }
      );

      return {
        paymentIntentId: intent.id,
        clientSecret: intent.client_secret || '',
        amount: params.amountInCents / 100,
        currency
      };
    }

    if (!this.isSimulationAllowed()) {
      throw new ServiceUnavailableException('Payments are not configured. Please try again later.');
    }
    const mockId = `pi_sim_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    return {
      paymentIntentId: mockId,
      clientSecret: `${mockId}_secret_${Math.random().toString(36).substring(7)}`,
      amount: params.amountInCents / 100,
      currency
    };
  }

  /** Best effort: stop an unpaid intent from being paid after the order was cancelled. */
  async cancelPaymentIntent(paymentIntentId: string): Promise<void> {
    if (!this.stripe || paymentIntentId.startsWith('pi_sim_')) return;
    try {
      await this.stripe.paymentIntents.cancel(paymentIntentId);
    } catch (err: any) {
      this.logger.warn(`Could not cancel PaymentIntent ${paymentIntentId}: ${err.message}`);
    }
  }

  /**
   * Refunds a real Stripe payment. THROWS if Stripe does not accept the refund; callers must treat
   * only a returned result as "Stripe accepted it". Simulated pi_sim_* payments never touched Stripe.
   */
  async processRefund(params: {
    paymentIntentId: string;
    amountInCents?: number;
    reason?: string;
    idempotencyKey?: string;
    /** Our Refund row id, stored as Stripe metadata so refund webhooks can be matched back to it. */
    refundRowId?: string;
  }): Promise<{ refundId: string; status: string; simulated: boolean }> {
    if (params.paymentIntentId.startsWith('pi_sim_')) {
      return { refundId: `re_sim_${Date.now()}_${Math.floor(Math.random() * 1000)}`, status: 'succeeded', simulated: true };
    }
    if (!this.stripe) {
      throw new Error('Stripe is not configured; cannot refund a real payment');
    }
    const refund = await this.stripe.refunds.create(
      {
        payment_intent: params.paymentIntentId,
        amount: params.amountInCents,
        reason: 'requested_by_customer',
        ...(params.refundRowId ? { metadata: { refundRowId: params.refundRowId } } : {})
      },
      params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : undefined
    );
    if (refund.status === 'failed' || refund.status === 'canceled') {
      throw new Error(`Stripe refund ${refund.id} status: ${refund.status}`);
    }
    return { refundId: refund.id, status: refund.status || 'pending', simulated: false };
  }

  /**
   * Verifies a Stripe webhook against the RAW request body. Fails closed:
   * - simulated mode has no Stripe account, so no webhook is ever trusted;
   * - real mode requires STRIPE_WEBHOOK_SECRET, the raw body and the stripe-signature header.
   */
  verifyWebhookSignature(rawBody: Buffer | undefined, signature: string | undefined): any {
    if (!this.stripe) {
      throw new Error('Stripe webhooks are not accepted in simulated payment mode');
    }
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!webhookSecret || webhookSecret.startsWith('whsec_mock')) {
      throw new Error('STRIPE_WEBHOOK_SECRET is not configured');
    }
    if (!rawBody || !signature) {
      throw new Error('Missing raw body or stripe-signature header');
    }
    return this.stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  }
}
