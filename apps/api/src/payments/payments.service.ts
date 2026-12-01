import { Injectable, Logger, BadRequestException, NotFoundException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StripeAdapter } from './stripe.adapter';
import { OutboxService } from '../integrations/outbox.service';

export interface RefundOutcome {
  /** True only when Stripe (or the demo simulator) accepted the refund request. */
  accepted: boolean;
  /**
   * SUCCEEDED: Stripe settled it. PENDING: Stripe accepted it but has not settled it yet (the webhook finishes it,
   * and it can still fail). FAILED: not accepted. NONE: nothing was paid so nothing to refund.
   */
  status: 'SUCCEEDED' | 'PENDING' | 'FAILED' | 'NONE';
  amount: number;
  refundId?: string;
  error?: string;
}

@Injectable()
export class PaymentsService {
  private logger = new Logger(PaymentsService.name);

  constructor(
    private prisma: PrismaService,
    private stripeAdapter: StripeAdapter,
    private outboxService: OutboxService
  ) {}

  /** True while Stripe is not configured: checkout runs as a demo and no money moves. */
  isSimulatedMode(): boolean {
    return this.stripeAdapter.isSimulated();
  }

  /** Refuse to create an order when no payment method can complete it (no orphaned unpayable orders). */
  assertAvailable() {
    if (this.stripeAdapter.isSimulated() && !this.stripeAdapter.isSimulationAllowed()) {
      throw new ServiceUnavailableException('Payments are not configured. Please try again later.');
    }
  }

  getPublicConfig() {
    const simulated = this.stripeAdapter.isSimulated();
    return {
      mode: simulated ? 'SIMULATED' : 'STRIPE',
      publishableKey: simulated ? null : this.stripeAdapter.getPublishableKey(),
      available: simulated ? this.stripeAdapter.isSimulationAllowed() : true
    };
  }

  async createIntentForOrder(orderId: string) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    if (order.status !== 'PENDING_PAYMENT') {
      throw new ConflictException('Order is not awaiting payment');
    }

    const amountInCents = Math.round(order.total * 100);
    const result = await this.stripeAdapter.createPaymentIntent({
      amountInCents,
      orderNumber: order.orderNumber,
      orderId: order.id,
      customerEmail: order.guestEmail || undefined
    });

    await this.prisma.$transaction([
      this.prisma.order.update({
        where: { id: order.id },
        data: { stripePaymentIntentId: result.paymentIntentId }
      }),
      this.prisma.payment.upsert({
        where: { stripePaymentIntentId: result.paymentIntentId },
        create: {
          orderId: order.id,
          stripePaymentIntentId: result.paymentIntentId,
          amount: order.total,
          currency: result.currency.toUpperCase(),
          status: 'REQUIRES_PAYMENT_METHOD'
        },
        update: { amount: order.total }
      })
    ]);

    return result;
  }

  async handleWebhook(rawBody: Buffer | undefined, signature: string | undefined) {
    let event: any;
    try {
      event = this.stripeAdapter.verifyWebhookSignature(rawBody, signature);
    } catch (err: any) {
      this.logger.error(`Webhook signature verification failed: ${err.message}`);
      throw new BadRequestException(`Webhook Error: ${err.message}`);
    }

    this.logger.log(`Received Stripe Webhook Event: ${event.type}`);

    if (event.type === 'payment_intent.succeeded') {
      const pi = event.data.object;
      await this.confirmOrderPayment(pi.id, event.id, {
        amountReceivedCents: typeof pi.amount_received === 'number' ? pi.amount_received : pi.amount,
        currency: pi.currency
      });
    } else if (event.type === 'payment_intent.payment_failed') {
      const pi = event.data.object;
      await this.prisma.payment.updateMany({
        where: { stripePaymentIntentId: pi.id, status: { not: 'SUCCEEDED' } },
        data: { status: 'FAILED', rawEventId: event.id }
      });
    } else if (event.type === 'payment_intent.canceled') {
      await this.handleIntentCanceled(event.data.object, event.id);
    } else if (event.type === 'refund.created' || event.type === 'refund.updated' || event.type === 'charge.refund.updated') {
      await this.syncStripeRefund(event.data.object);
    } else if (event.type === 'charge.dispute.created' || event.type === 'charge.dispute.closed') {
      await this.recordDispute(event.data.object, event.type);
    } else if (event.type === 'charge.refunded') {
      // Newer Stripe API versions do not embed the refunds list; refund.* events carry each refund then.
      const refunds: any[] = event.data.object?.refunds?.data || [];
      for (const r of refunds) await this.syncStripeRefund(r);
    }

    return { received: true };
  }

  /**
   * Marks an order paid. Callers: the verified Stripe webhook, and (demo mode only) /payments/test-confirm.
   * `verify` is supplied by the webhook so amount/currency are checked against our own record.
   */
  async confirmOrderPayment(
    paymentIntentId: string,
    rawEventId?: string,
    verify?: { amountReceivedCents: number; currency?: string }
  ) {
    const payment = await this.prisma.payment.findUnique({
      where: { stripePaymentIntentId: paymentIntentId },
      include: { order: true }
    });

    if (!payment) {
      this.logger.warn(`No payment record found for Stripe Intent: ${paymentIntentId}`);
      return;
    }

    if (verify) {
      const expected = Math.round(payment.amount * 100);
      const currencyOk = !verify.currency || verify.currency.toUpperCase() === payment.currency.toUpperCase();
      if (verify.amountReceivedCents !== expected || !currencyOk) {
        this.logger.error(
          `Payment ${paymentIntentId} amount/currency mismatch (got ${verify.amountReceivedCents} ${verify.currency}, expected ${expected} ${payment.currency}); order NOT confirmed`
        );
        return;
      }
    }

    if (payment.status === 'SUCCEEDED') {
      this.logger.log(`Payment already processed for order: ${payment.order.orderNumber}`);
      return;
    }

    // Money arrived for an order that was cancelled in the meantime: record it and give it back.
    if (payment.order.status !== 'PENDING_PAYMENT') {
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'SUCCEEDED', rawEventId: rawEventId || null }
      });
      await this.prisma.order.update({ where: { id: payment.orderId }, data: { paymentStatus: 'SUCCEEDED' } });
      if (payment.order.status === 'CANCELLED') {
        await this.prisma.orderStatusHistory.create({
          data: {
            orderId: payment.orderId,
            status: 'CANCELLED',
            note: 'Payment arrived after the order was cancelled; refunding in full.',
            createdBy: 'STRIPE_WEBHOOK'
          }
        });
        await this.executeRefund(payment.orderId, payment.amount, 'Payment received after order cancellation');
      }
      return;
    }

    await this.prisma.$transaction([
      this.prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'SUCCEEDED', rawEventId: rawEventId || null }
      }),
      this.prisma.order.update({
        where: { id: payment.orderId },
        data: { status: 'CONFIRMED', paymentStatus: 'SUCCEEDED' }
      }),
      this.prisma.orderStatusHistory.create({
        data: {
          orderId: payment.orderId,
          status: 'CONFIRMED',
          note: payment.stripePaymentIntentId.startsWith('pi_sim_')
            ? `Demo payment confirmed (no real charge; Intent: ${paymentIntentId})`
            : `Payment confirmed via Stripe (Intent: ${paymentIntentId})`,
          createdBy: 'STRIPE_WEBHOOK'
        }
      })
    ]);

    await this.outboxService.emitEvent('PAYMENT_CAPTURED', 'PAYMENT', payment.id, {
      id: payment.id,
      orderId: payment.orderId,
      amount: payment.amount,
      status: 'SUCCEEDED',
      paymentMethod: payment.paymentMethod
    });

    await this.outboxService.emitEvent('ORDER_STATUS_CHANGED', 'ORDER', payment.orderId, {
      id: payment.orderId,
      orderNumber: payment.order.orderNumber,
      status: 'CONFIRMED',
      total: payment.order.total,
      guestEmail: payment.order.guestEmail,
      deliverySlot: payment.order.deliverySlot
    });

    this.logger.log(`Order ${payment.order.orderNumber} confirmed`);
  }

  /**
   * Refunds `amount` of an order's successful payment. A Refund row is written BEFORE calling Stripe and
   * updated afterwards, so every attempt is on record. Never throws for a Stripe failure: the outcome says
   * whether Stripe accepted the refund, and callers must only tell the customer "refunded" when it did.
   */
  async executeRefund(orderId: string, amount: number, reason: string): Promise<RefundOutcome> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { payments: true, refunds: true }
    });
    if (!order) throw new NotFoundException('Order not found');

    const payment = order.payments.find((p: any) => p.status === 'SUCCEEDED');
    if (!payment) return { accepted: false, status: 'NONE', amount: 0 };

    // Pending and retry-queued refunds are already committed: refunding them again would pay out twice.
    const alreadyRefunded = order.refunds
      .filter((r: any) => PaymentsService.COMMITTED_REFUND_STATES.includes(r.status))
      .reduce((s: number, r: any) => s + r.amount, 0);
    const refundable = Number((payment.amount - alreadyRefunded).toFixed(2));
    const toRefund = Number(Math.min(amount, refundable).toFixed(2));
    if (toRefund <= 0) return { accepted: false, status: 'NONE', amount: 0 };

    const row = await this.prisma.refund.create({
      data: { orderId: order.id, paymentId: payment.id, amount: toRefund, reason, status: 'PENDING' }
    });
    return this.attemptRefund(row.id);
  }

  /** Refund rows that already commit money back to the customer (settled, in flight, or queued for retry). */
  static readonly COMMITTED_REFUND_STATES = ['SUCCEEDED', 'PENDING', 'FAILED'];

  /**
   * Runs (or re-runs) one Refund row against Stripe. Safe to retry: the row id is the Stripe idempotency key,
   * and a row Stripe already holds (PENDING with a refund id) is never submitted again; the webhook settles it.
   */
  async attemptRefund(refundId: string): Promise<RefundOutcome> {
    const refund = await this.prisma.refund.findUnique({
      where: { id: refundId },
      include: { payment: true, order: { include: { refunds: true, payments: true } } }
    });
    if (!refund || !refund.payment) throw new NotFoundException('Refund not found');
    if (refund.status === 'SUCCEEDED') {
      return { accepted: true, status: 'SUCCEEDED', amount: refund.amount, refundId: refund.stripeRefundId || undefined };
    }
    if (refund.status === 'PENDING' && refund.stripeRefundId) {
      return { accepted: true, status: 'PENDING', amount: refund.amount, refundId: refund.stripeRefundId };
    }
    if (refund.status === 'DECLINED') {
      return { accepted: false, status: 'FAILED', amount: refund.amount, error: 'Declined by the payment provider; staff must refund another way.' };
    }

    let result: { refundId: string; status: string; simulated: boolean };
    try {
      result = await this.stripeAdapter.processRefund({
        paymentIntentId: refund.payment.stripePaymentIntentId,
        amountInCents: Math.round(refund.amount * 100),
        reason: refund.reason,
        idempotencyKey: `refund-${refund.id}`,
        refundRowId: refund.id
      });
    } catch (err: any) {
      this.logger.error(`Stripe refused/failed refund ${refund.id} for order ${refund.order.orderNumber}: ${err.message}`);
      await this.prisma.refund.update({ where: { id: refund.id }, data: { status: 'FAILED' } });
      await this.prisma.order.update({ where: { id: refund.orderId }, data: { paymentStatus: 'REFUND_PENDING' } });
      await this.prisma.orderStatusHistory.create({
        data: {
          orderId: refund.orderId,
          status: refund.order.status,
          note: `Refund of $${refund.amount.toFixed(2)} could not be completed with the payment provider; it needs staff attention or an automatic retry.`,
          createdBy: 'SYSTEM'
        }
      });
      return { accepted: false, status: 'FAILED', amount: refund.amount, error: err.message };
    }

    if (result.status !== 'succeeded') {
      // Stripe accepted the request but has not settled it (e.g. "pending"). It can still fail later, so
      // nothing is marked refunded here; refund.updated / charge.refund.updated settles it.
      await this.prisma.refund.update({ where: { id: refund.id }, data: { status: 'PENDING', stripeRefundId: result.refundId } });
      await this.prisma.order.update({ where: { id: refund.orderId }, data: { paymentStatus: 'REFUND_PENDING' } });
      await this.prisma.orderStatusHistory.create({
        data: {
          orderId: refund.orderId,
          status: refund.order.status,
          note: `Refund of $${refund.amount.toFixed(2)} submitted to Stripe (status: ${result.status}); waiting for Stripe to confirm it.`,
          createdBy: 'SYSTEM'
        }
      });
      return { accepted: true, status: 'PENDING', amount: refund.amount, refundId: result.refundId };
    }

    return this.markRefundSucceeded(refund.id, result.refundId, result.simulated);
  }

  /** Records a refund Stripe has settled and updates the order's payment status. Idempotent. */
  async markRefundSucceeded(refundRowId: string, stripeRefundId: string, simulated: boolean): Promise<RefundOutcome> {
    const refund = await this.prisma.refund.findUnique({
      where: { id: refundRowId },
      include: { payment: true, order: { include: { refunds: true, payments: true } } }
    });
    if (!refund || !refund.payment) throw new NotFoundException('Refund not found');
    if (refund.status === 'SUCCEEDED') {
      return { accepted: true, status: 'SUCCEEDED', amount: refund.amount, refundId: refund.stripeRefundId || stripeRefundId };
    }

    await this.prisma.refund.update({
      where: { id: refund.id },
      data: { status: 'SUCCEEDED', stripeRefundId }
    });

    const paid = refund.payment.amount;
    const refundedTotal = Number(
      (
        refund.order.refunds
          .filter((r: any) => r.status === 'SUCCEEDED' && r.id !== refund.id)
          .reduce((s: number, r: any) => s + r.amount, 0) + refund.amount
      ).toFixed(2)
    );
    const full = refundedTotal >= paid - 0.005;
    const markRefunded = full && refund.order.status === 'CANCELLED';

    await this.prisma.order.update({
      where: { id: refund.orderId },
      data: {
        paymentStatus: full ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
        ...(markRefunded ? { status: 'REFUNDED' } : {})
      }
    });
    await this.prisma.orderStatusHistory.create({
      data: {
        orderId: refund.orderId,
        status: markRefunded ? 'REFUNDED' : refund.order.status,
        note: `Refund of $${refund.amount.toFixed(2)} accepted by ${simulated ? 'demo simulator (no real money)' : 'Stripe'} (${refund.reason})`,
        createdBy: 'SYSTEM'
      }
    });
    await this.outboxService.emitEvent('REFUND_ISSUED', 'REFUND', refund.id, {
      id: refund.id,
      orderId: refund.orderId,
      amount: refund.amount,
      reason: refund.reason,
      status: 'SUCCEEDED'
    });

    return { accepted: true, status: 'SUCCEEDED', amount: refund.amount, refundId: stripeRefundId };
  }

  /** Stripe declined a refund it had accepted. Money did NOT go back: flag it for staff, never auto-resubmit. */
  private async markRefundDeclined(refundRowId: string, stripeRefund: any) {
    const refund = await this.prisma.refund.findUnique({ where: { id: refundRowId }, include: { order: true } });
    if (!refund || refund.status === 'DECLINED') return;
    await this.prisma.refund.update({ where: { id: refund.id }, data: { status: 'DECLINED', stripeRefundId: stripeRefund.id } });
    await this.prisma.order.update({ where: { id: refund.orderId }, data: { paymentStatus: 'REFUND_PENDING' } });
    const why = stripeRefund.failure_reason ? ` (${stripeRefund.failure_reason})` : '';
    await this.prisma.orderStatusHistory.create({
      data: {
        orderId: refund.orderId,
        status: refund.order.status,
        note: `Stripe reported refund ${stripeRefund.id} of $${refund.amount.toFixed(2)} as ${stripeRefund.status}${why}. The customer has NOT been refunded; staff must refund another way.`,
        createdBy: 'STRIPE_WEBHOOK'
      }
    });
    this.logger.error(`Refund ${stripeRefund.id} for order ${refund.order.orderNumber} ${stripeRefund.status}; needs staff action`);
  }

  /**
   * Applies a Stripe Refund object (refund.* / charge.refund.updated / charge.refunded) to our records.
   * Matches our row by the metadata we set, then by Stripe refund id. A refund made outside the app
   * (Stripe dashboard) is recorded so refunded totals stay correct.
   */
  async syncStripeRefund(obj: any) {
    if (!obj?.id) return;
    let row: any = obj.metadata?.refundRowId
      ? await this.prisma.refund.findUnique({ where: { id: String(obj.metadata.refundRowId) } })
      : null;
    if (!row) row = await this.prisma.refund.findFirst({ where: { stripeRefundId: obj.id } });
    if (!row) {
      const piId = typeof obj.payment_intent === 'string' ? obj.payment_intent : obj.payment_intent?.id;
      const payment = piId ? await this.prisma.payment.findUnique({ where: { stripePaymentIntentId: piId } }) : null;
      if (!payment) {
        this.logger.warn(`Stripe refund ${obj.id} does not match any payment we know; ignored`);
        return;
      }
      row = await this.prisma.refund.create({
        data: {
          orderId: payment.orderId,
          paymentId: payment.id,
          amount: Number(((obj.amount || 0) / 100).toFixed(2)),
          reason: 'Refunded outside the app (Stripe dashboard)',
          status: 'PENDING',
          stripeRefundId: obj.id
        }
      });
    }

    if (obj.status === 'succeeded') {
      await this.markRefundSucceeded(row.id, obj.id, false);
    } else if (obj.status === 'failed' || obj.status === 'canceled') {
      await this.markRefundDeclined(row.id, obj);
    } else if (row.status !== 'SUCCEEDED' && !row.stripeRefundId) {
      await this.prisma.refund.update({ where: { id: row.id }, data: { status: 'PENDING', stripeRefundId: obj.id } });
    }
  }

  /**
   * A customer disputed the charge with their bank. Money is held by Stripe until the dispute closes, so
   * this only RECORDS it where staff will see it (order history + audit log, once per dispute and status);
   * responding with evidence in the Stripe dashboard is a human decision. Nothing is refunded automatically.
   */
  private async recordDispute(dispute: any, eventType: string) {
    const piId: string | undefined = typeof dispute?.payment_intent === 'string' ? dispute.payment_intent : dispute?.payment_intent?.id;
    const key = `${dispute?.id}:${eventType === 'charge.dispute.closed' ? dispute?.status : 'created'}`;
    const seen = await this.prisma.auditLog.findFirst({ where: { action: 'STRIPE_DISPUTE', entityId: key } });
    if (seen) return;
    const payment = piId
      ? await this.prisma.payment.findUnique({ where: { stripePaymentIntentId: piId }, include: { order: true } })
      : null;
    const amount = typeof dispute?.amount === 'number' ? (dispute.amount / 100).toFixed(2) : 'unknown amount';
    const note =
      eventType === 'charge.dispute.closed'
        ? `Stripe dispute ${dispute?.id} closed with status "${dispute?.status}" (${amount}).`
        : `Stripe dispute ${dispute?.id} opened (${amount}, reason: ${dispute?.reason || 'unspecified'}). Respond with evidence in the Stripe dashboard before the deadline.`;
    this.logger.error(`DISPUTE ${note} order=${payment?.order?.orderNumber ?? 'unknown'}`);
    await this.prisma.auditLog.create({
      data: { action: 'STRIPE_DISPUTE', entity: 'Order', entityId: key, payload: JSON.stringify({ orderId: payment?.orderId ?? null, note }) }
    });
    if (payment) {
      await this.prisma.orderStatusHistory.create({
        data: { orderId: payment.orderId, status: payment.order.status, note, createdBy: 'STRIPE_WEBHOOK' }
      });
    }
  }

  /** payment_intent.canceled: the intent can never be paid, so an order still waiting for payment is cancelled. */
  private async handleIntentCanceled(pi: any, eventId: string) {
    await this.prisma.payment.updateMany({
      where: { stripePaymentIntentId: pi.id, status: { not: 'SUCCEEDED' } },
      data: { status: 'CANCELED', rawEventId: eventId }
    });
    const payment = await this.prisma.payment.findUnique({ where: { stripePaymentIntentId: pi.id }, include: { order: true } });
    if (!payment || payment.order.status !== 'PENDING_PAYMENT') return;
    await this.prisma.order.update({ where: { id: payment.orderId }, data: { status: 'CANCELLED', paymentStatus: 'CANCELED' } });
    await this.prisma.orderStatusHistory.create({
      data: {
        orderId: payment.orderId,
        status: 'CANCELLED',
        note: `Payment was cancelled in Stripe (${pi.cancellation_reason || 'no reason given'}); order cancelled. No money was taken.`,
        createdBy: 'STRIPE_WEBHOOK'
      }
    });
  }

  /** Re-attempts refunds that failed or were left pending (called by the periodic sweep). */
  async retryUnfinishedRefunds(): Promise<number> {
    const cutoff = new Date(Date.now() - 2 * 60 * 1000);
    const rows = await this.prisma.refund.findMany({
      // PENDING rows that Stripe already holds (refund id set) are settled by the webhook, never resubmitted.
      where: { OR: [{ status: 'FAILED' }, { status: 'PENDING', stripeRefundId: null }], createdAt: { lte: cutoff } },
      take: 20
    });
    let done = 0;
    for (const r of rows) {
      try {
        const out = await this.attemptRefund(r.id);
        if (out.accepted) done++;
      } catch (err: any) {
        this.logger.warn(`Refund retry ${r.id} failed: ${err.message}`);
      }
    }
    return done;
  }

  /** Called when an unpaid order is cancelled so its PaymentIntent can no longer be paid. */
  async cancelUnpaidIntent(order: { stripePaymentIntentId?: string | null }) {
    if (order.stripePaymentIntentId) {
      await this.stripeAdapter.cancelPaymentIntent(order.stripePaymentIntentId);
    }
  }
}
