import { Injectable, Logger, BadRequestException, NotFoundException, ConflictException, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { CartService } from '../cart/cart.service';
import { CouponsService } from '../coupons/coupons.service';
import { PaymentsService, RefundOutcome } from '../payments/payments.service';
import { OutboxService } from '../integrations/outbox.service';
import { PolicyService } from '../policy/policy.service';

const ALLOWED_STATUS_TRANSITIONS: Record<string, string[]> = {
  PENDING_PAYMENT: ['PAID', 'CANCELLED'],
  PAID: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['PREPARING', 'CANCELLED'],
  PREPARING: ['READY'],
  READY: ['OUT_FOR_DELIVERY'],
  OUT_FOR_DELIVERY: ['DELIVERED'],
  DELIVERED: ['COMPLETED'],
  CANCELLED: ['REFUND_PENDING', 'REFUNDED'],
  REFUND_PENDING: ['REFUNDED'],
  REFUNDED: [],
  COMPLETED: []
};

/** Standard concrete delivery windows shown across Checkout, Tracking, and Agentforce. */
export const AVAILABLE_DELIVERY_SLOTS = [
  'Today, 12:30 PM - 1:30 PM',
  'Today, 6:00 PM - 7:00 PM',
  'Tomorrow, 12:30 PM - 1:30 PM',
  'Tomorrow, 6:00 PM - 7:00 PM'
] as const;

const FALLBACK_OVERFLOW_SLOT = 'Tomorrow, 8:00 PM - 9:00 PM';

/** Roles allowed to see and act on any order. */
export const STAFF_ROLES = ['SUPER_ADMIN', 'RESTAURANT_ADMIN', 'KITCHEN_MANAGER', 'DELIVERY_MANAGER', 'CUSTOMER_SUPPORT'];

/** Who is asking for an order, and what proof of ownership they presented. */
export interface OrderRequester {
  user?: { id: string; role?: string } | null;
  accessToken?: string;  // issued at checkout to the browser that placed the order
  email?: string;        // guest lookup: must match the email used at checkout
}

@Injectable()
export class OrdersService implements OnModuleInit, OnModuleDestroy {
  private logger = new Logger(OrdersService.name);
  static readonly ORDER_NUMBER_ATTEMPTS = 8;

  /**
   * Turns relative/vague phrases ("next slot", "next available slot", "tomorrow evening") into a concrete
   * delivery window so an order never stores an unscheduled placeholder string.
   */
  static resolveDeliverySlot(requestedSlot: string, currentSlot?: string | null): string {
    const raw = String(requestedSlot || '').trim();
    if (!raw) {
      throw new BadRequestException(
        `Please select a concrete delivery window: ${AVAILABLE_DELIVERY_SLOTS.join(', ')}.`
      );
    }

    const lower = raw.toLowerCase();
    const canonicalExact = AVAILABLE_DELIVERY_SLOTS.find((s) => s.toLowerCase() === lower);
    if (canonicalExact) return canonicalExact;
    if (lower === FALLBACK_OVERFLOW_SLOT.toLowerCase()) return FALLBACK_OVERFLOW_SLOT;

    const isRelativeNext =
      /^(?:the\s+)?next(?:\s+available)?(?:\s+delivery)?\s*(?:slot|window|time|one)?$/i.test(raw) ||
      /^(?:later(?:\s+(?:slot|today|tomorrow))?|soonest|earliest(?:\s+slot)?|first\s+available(?:\s+slot)?)$/i.test(raw);
    if (isRelativeNext) {
      const currentNorm = String(currentSlot || '').trim().toLowerCase();
      const idx = AVAILABLE_DELIVERY_SLOTS.findIndex((s) => s.toLowerCase() === currentNorm);
      if (idx >= 0 && idx + 1 < AVAILABLE_DELIVERY_SLOTS.length) {
        return AVAILABLE_DELIVERY_SLOTS[idx + 1];
      }
      if (idx === AVAILABLE_DELIVERY_SLOTS.length - 1) {
        return FALLBACK_OVERFLOW_SLOT;
      }
      return 'Tomorrow, 12:30 PM - 1:30 PM';
    }

    if (/^tomorrow(?:\s*(?:lunch|afternoon|noon|12:30.*))?$/i.test(raw)) {
      return 'Tomorrow, 12:30 PM - 1:30 PM';
    }
    if (/^tomorrow\s*(?:evening|dinner|night|6\b|6:00)/i.test(raw)) {
      return 'Tomorrow, 6:00 PM - 7:00 PM';
    }
    if (/^(?:today\s*(?:evening|dinner|night)|tonight|6\s*pm\b)/i.test(raw)) {
      return 'Today, 6:00 PM - 7:00 PM';
    }
    if (/^today\s*(?:lunch|afternoon|noon|12:30)/i.test(raw)) {
      return 'Today, 12:30 PM - 1:30 PM';
    }

    // Explicit window strings must include a concrete time (e.g. "Friday, 7:00 PM - 8:00 PM").
    if (/\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/i.test(raw)) {
      return raw;
    }

    throw new BadRequestException(
      `Please specify a concrete delivery time slot. Available options: ${AVAILABLE_DELIVERY_SLOTS.join(', ')}.`
    );
  }

  /** Prisma P2002 on the orderNumber column (another checkout took the number first). */
  static isOrderNumberConflict(err: any): boolean {
    if (err?.code !== 'P2002') return false;
    const target = err?.meta?.target;
    const text = Array.isArray(target) ? target.join(',') : String(target ?? err?.message ?? '');
    return /orderNumber|order_number/i.test(text);
  }

  /**
   * Next MYL-<year>-<n>: one more than the highest number issued this year. Not a row count, which
   * collides forever once any order row is deleted. `bump` skips ahead after a unique conflict.
   */
  async nextOrderNumber(bump = 0): Promise<string> {
    const prefix = `MYL-${new Date().getFullYear()}-`;
    const recent: { orderNumber: string }[] = await this.prisma.order.findMany({
      where: { orderNumber: { startsWith: prefix } },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { orderNumber: true }
    });
    let highest = 1000;
    for (const o of recent) {
      const n = Number.parseInt(o.orderNumber.slice(prefix.length), 10);
      if (Number.isFinite(n) && n > highest) highest = n;
    }
    return `${prefix}${highest + 1 + bump}`;
  }
  private timeoutTimer: NodeJS.Timeout | null = null;

  constructor(
    private prisma: PrismaService,
    private cartService: CartService,
    private couponsService: CouponsService,
    private paymentsService: PaymentsService,
    private outboxService: OutboxService,
    private policyService: PolicyService
  ) {}

  onModuleInit() {
    // Start automated kitchen timeout sweep daemon (runs every 60 seconds)
    this.timeoutTimer = setInterval(() => {
      this.checkKitchenTimeouts().catch((err) => {
        this.logger.error(`Error during kitchen timeout sweep: ${err.message}`);
      });
    }, 60000);
  }

  onModuleDestroy() {
    if (this.timeoutTimer) {
      clearInterval(this.timeoutTimer);
    }
  }

  // ---------------------------------------------------------------------------
  // Order access control
  // Staff see everything; a signed-in customer sees their own orders; a guest proves
  // ownership with the access token issued at checkout or the email used to order.
  // Anyone else gets "not found", so order numbers cannot be probed.
  // ---------------------------------------------------------------------------

  private orderAccessSecret(): string {
    const secret = process.env.ORDER_ACCESS_SECRET || process.env.JWT_SECRET;
    if (secret) return secret;
    if (process.env.NODE_ENV === 'production') {
      throw new Error('ORDER_ACCESS_SECRET or JWT_SECRET must be set in production');
    }
    return 'mylapore_dev_order_access_insecure_local_only';
  }

  /** Guest access tokens expire (default 30 days, ORDER_ACCESS_TTL_DAYS). Format: <expiryEpochSeconds>.<hmac>. */
  private accessTokenTtlSeconds(): number {
    const days = Number(process.env.ORDER_ACCESS_TTL_DAYS);
    return (Number.isFinite(days) && days > 0 ? days : 30) * 24 * 60 * 60;
  }

  private signAccessToken(orderId: string, exp: number): string {
    return crypto.createHmac('sha256', this.orderAccessSecret()).update(`order:${orderId}:${exp}`).digest('base64url');
  }

  issueOrderAccessToken(orderId: string): string {
    const exp = Math.floor(Date.now() / 1000) + this.accessTokenTtlSeconds();
    return `${exp}.${this.signAccessToken(orderId, exp)}`;
  }

  private isValidAccessToken(orderId: string, token?: string): boolean {
    if (!token) return false;
    const dot = token.indexOf('.');
    if (dot < 1) return false;
    const exp = Number(token.slice(0, dot));
    if (!Number.isInteger(exp) || exp * 1000 < Date.now()) return false;
    const expected = Buffer.from(this.signAccessToken(orderId, exp));
    const given = Buffer.from(token.slice(dot + 1));
    return expected.length === given.length && crypto.timingSafeEqual(expected, given);
  }

  canAccessOrder(order: { id: string; userId?: string | null; guestEmail?: string | null }, who: OrderRequester): boolean {
    if (who.user?.role && STAFF_ROLES.includes(who.user.role)) return true;
    if (who.user?.id && order.userId && order.userId === who.user.id) return true;
    if (this.isValidAccessToken(order.id, who.accessToken)) return true;
    if (
      !order.userId &&
      who.email &&
      order.guestEmail &&
      order.guestEmail.trim().toLowerCase() === who.email.trim().toLowerCase()
    ) {
      return true;
    }
    return false;
  }

  /** Loads an order only if the requester may see it; otherwise 404 (no existence oracle). */
  private async findAccessibleOrder(idOrNumber: string, who: OrderRequester) {
    const order = await this.prisma.order.findFirst({
      where: { OR: [{ id: idOrNumber }, { orderNumber: idOrNumber }] }
    });
    if (!order || !this.canAccessOrder(order, who)) {
      throw new NotFoundException(`Order ${idOrNumber} not found`);
    }
    return order;
  }

  async getOrderForRequester(idOrNumber: string, who: OrderRequester) {
    const owned = await this.findAccessibleOrder(idOrNumber, who);
    return this.getOrderByIdOrNumber(owned.id);
  }

  async listOrdersForRequester(who: OrderRequester, status?: string) {
    if (!who.user?.id) return [];
    const isStaff = !!who.user.role && STAFF_ROLES.includes(who.user.role);
    return this.listOrders({ userId: isStaff ? undefined : who.user.id, status });
  }

  async rescheduleOrderForRequester(orderId: string, who: OrderRequester, newSlot: string, reason?: string) {
    const order = await this.findAccessibleOrder(orderId, who);
    return this.rescheduleOrder(order.id, newSlot, reason);
  }

  async cancelOrderForRequester(orderId: string, who: OrderRequester, reason: string) {
    const order = await this.findAccessibleOrder(orderId, who);
    return this.cancelOrder(order.id, reason);
  }

  async quoteCheckout(params: {
    userId?: string;
    sessionToken?: string;
    orderType: string;
    couponCode?: string;
    tip?: number;
  }) {
    const cart = await this.cartService.getOrCreateCart(params.userId, params.sessionToken);
    if (!cart || cart.items.length === 0) {
      throw new BadRequestException('Cart is empty');
    }

    const restaurant = await this.prisma.restaurant.findFirst();
    const minOrder = restaurant?.minimumOrder ?? 15.00;
    const taxRate = restaurant?.taxRate ?? 0.0825;
    const standardDeliveryFee = restaurant?.deliveryFee ?? 4.99;
    const freeDeliveryThreshold = restaurant?.freeDeliveryThreshold ?? 45.00;

    const subtotal = cart.subtotal;
    const minimumMet = subtotal >= minOrder;

    let discount = 0;
    if (params.couponCode) {
      const couponResult = await this.couponsService.validateCoupon(params.couponCode, subtotal);
      if (couponResult) {
        discount = couponResult.discount;
      }
    }

    const discountedSubtotal = Math.max(0, subtotal - discount);
    const tax = Number((discountedSubtotal * taxRate).toFixed(2));

    let deliveryFee = 0;
    const freeDeliveryThresholdMet = subtotal >= freeDeliveryThreshold;
    if (params.orderType === 'DELIVERY') {
      deliveryFee = freeDeliveryThresholdMet ? 0 : standardDeliveryFee;
    }

    const tip = Number((params.tip || 0).toFixed(2));
    const total = Number((discountedSubtotal + tax + deliveryFee + tip).toFixed(2));

    return {
      subtotal,
      discount,
      tax,
      deliveryFee,
      tip,
      total,
      currency: 'USD',
      minimumMet,
      freeDeliveryThresholdMet,
      itemCount: cart.itemCount
    };
  }

  async createOrder(params: {
    userId?: string;
    sessionToken?: string;
    orderType: string;
    deliveryAddressText?: string;
    deliverySlot: string;
    couponCode?: string;
    tip?: number;
    specialInstructions?: string;
    guestName?: string;
    guestEmail?: string;
    guestPhone?: string;
  }) {
    this.paymentsService.assertAvailable();

    const quote = await this.quoteCheckout({
      userId: params.userId,
      sessionToken: params.sessionToken,
      orderType: params.orderType,
      couponCode: params.couponCode,
      tip: params.tip
    });

    if (!quote.minimumMet) {
      {
      const r = await this.prisma.restaurant.findFirst();
      throw new BadRequestException(`Order subtotal must be at least $${(r?.minimumOrder ?? 15).toFixed(2)}`);
    }
    }

    const cart = await this.cartService.getOrCreateCart(params.userId, params.sessionToken);

    // No invented contact details: a guest must give a real email (it is their proof of ownership later).
    let customerName = params.guestName || 'Guest';
    let customerEmail = params.guestEmail || '';
    let customerPhone: string | null = params.guestPhone || null;
    if (!params.userId && !customerEmail.trim()) {
      throw new BadRequestException('An email address is required to place an order as a guest.');
    }

    if (params.userId) {
      const user = await this.prisma.user.findUnique({ where: { id: params.userId } });
      if (user) {
        customerName = user.name;
        customerEmail = user.email;
        customerPhone = user.phone || customerPhone;
      }
    }

    // orderNumber is unique in the DB. Two checkouts can pick the same next number at once, so a unique
    // conflict on orderNumber is retried with the following number instead of surfacing as a 500.
    let order: any;
    for (let attempt = 0; ; attempt++) {
      const orderNumber = await this.nextOrderNumber(attempt);
      try {
        order = await this.prisma.order.create({
          data: {
            orderNumber,
            userId: params.userId || null,
            guestName: customerName,
            guestEmail: customerEmail,
            guestPhone: customerPhone,
            status: 'PENDING_PAYMENT',
            orderType: params.orderType,
            deliveryAddressText: params.deliveryAddressText || 'Pickup at Mylapore Express Kitchen',
            deliverySlot: params.deliverySlot,
            subtotal: quote.subtotal,
            discount: quote.discount,
            tax: quote.tax,
            deliveryFee: quote.deliveryFee,
            tip: quote.tip,
            total: quote.total,
            paymentStatus: 'REQUIRES_PAYMENT_METHOD',
            notes: params.specialInstructions || null,
            items: {
              create: cart.items.map((item) => ({
                menuItemId: item.menuItemId,
                name: item.name,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
                totalPrice: item.totalPrice,
                optionsSummary: [
                  item.variantName,
                  item.spiceLevel ? `Spice: ${item.spiceLevel}` : null,
                  item.specialInstructions
                ].filter(Boolean).join(' · ')
              }))
            },
            history: {
              create: {
                status: 'PENDING_PAYMENT',
                note: 'Order placed, awaiting customer payment'
              }
            }
          },
          include: {
            items: true,
            history: true
          }
        });
        break;
      } catch (err: any) {
        if (!OrdersService.isOrderNumberConflict(err) || attempt >= OrdersService.ORDER_NUMBER_ATTEMPTS - 1) throw err;
        this.logger.warn(`Order number ${orderNumber} was taken by a concurrent checkout; retrying`);
      }
    }

    // Create payment intent
    const paymentIntent = await this.paymentsService.createIntentForOrder(order.id);

    // Clear cart after successful checkout order creation
    await this.prisma.cartItem.deleteMany({
      where: { cartId: cart.id }
    });

    // Emit outbox event
    await this.outboxService.emitEvent('ORDER_CREATED', 'ORDER', order.id, {
      id: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
      total: order.total,
      guestEmail: order.guestEmail,
      deliverySlot: order.deliverySlot
    });

    return {
      order: this.formatOrder(order),
      paymentIntent,
      // Lets the browser that placed the order (including guests) view and manage it.
      accessToken: this.issueOrderAccessToken(order.id),
      paymentMode: this.paymentsService.isSimulatedMode() ? 'SIMULATED' : 'STRIPE'
    };
  }

  async getOrderByIdOrNumber(idOrNumber: string, userId?: string) {
    const order = await this.prisma.order.findFirst({
      where: {
        OR: [{ id: idOrNumber }, { orderNumber: idOrNumber }]
      },
      include: {
        items: {
          include: { menuItem: true }
        },
        history: {
          orderBy: { createdAt: 'asc' }
        },
        payments: true,
        refunds: true
      }
    });

    if (!order) {
      throw new NotFoundException(`Order ${idOrNumber} not found`);
    }

    return this.formatOrder(order);
  }

  async listOrders(params: { userId?: string; status?: string }) {
    const where: any = {};
    if (params.userId) {
      where.userId = params.userId;
    }
    if (params.status) {
      where.status = params.status;
    }

    const orders = await this.prisma.order.findMany({
      where,
      include: {
        items: true,
        history: {
          orderBy: { createdAt: 'asc' }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    return orders.map((o) => this.formatOrder(o));
  }

  async advanceStatus(orderId: string, nextStatus: string, note?: string, updatedBy = 'STAFF') {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId }
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const allowed = ALLOWED_STATUS_TRANSITIONS[order.status] || [];
    if (!allowed.includes(nextStatus)) {
      throw new ConflictException(
        `Invalid status transition from "${order.status}" to "${nextStatus}". Allowed: [${allowed.join(', ')}]`
      );
    }

    const updated = await this.prisma.order.update({
      where: { id: orderId },
      data: { status: nextStatus },
      include: {
        items: true,
        history: {
          orderBy: { createdAt: 'asc' }
        }
      }
    });

    await this.prisma.orderStatusHistory.create({
      data: {
        orderId,
        status: nextStatus,
        note: note || `Status advanced to ${nextStatus}`,
        createdBy: updatedBy
      }
    });

    // Emit outbox event
    await this.outboxService.emitEvent('ORDER_STATUS_CHANGED', 'ORDER', orderId, {
      id: orderId,
      orderNumber: updated.orderNumber,
      status: nextStatus,
      total: updated.total,
      guestEmail: updated.guestEmail,
      deliverySlot: updated.deliverySlot
    });

    return this.formatOrder(updated);
  }

  async rescheduleOrder(orderId: string, newSlot: string, reason?: string) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) throw new NotFoundException('Order not found');

    // Only orders in PENDING_PAYMENT, PAID, CONFIRMED, or ACCEPTED are eligible
    const eligibleStatuses = ['PENDING_PAYMENT', 'PAID', 'CONFIRMED', 'ACCEPTED'];
    if (!eligibleStatuses.includes(order.status)) {
      throw new BadRequestException(
        `Order ${order.orderNumber} cannot be rescheduled because it has already reached "${order.status}". Meal preparation has commenced.`
      );
    }

    const resolvedSlot = OrdersService.resolveDeliverySlot(newSlot, order.deliverySlot);

    const updated = await this.prisma.order.update({
      where: { id: orderId },
      data: { deliverySlot: resolvedSlot },
      include: { items: true, history: true }
    });

    await this.prisma.orderStatusHistory.create({
      data: {
        orderId,
        status: order.status,
        note: `Delivery slot rescheduled from "${order.deliverySlot}" to "${resolvedSlot}" (${reason || 'Customer requested'})`,
        createdBy: 'CUSTOMER_PORTAL'
      }
    });

    return this.formatOrder(updated);
  }

  async cancelOrder(
    orderId: string,
    reason: string,
    opts: { forceFullRefund?: boolean; createdBy?: string } = {}
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { payments: true }
    });
    if (!order) throw new NotFoundException('Order not found');

    if (['DELIVERED', 'COMPLETED', 'CANCELLED', 'REFUNDED'].includes(order.status)) {
      throw new BadRequestException(`Order cannot be cancelled in status: ${order.status}`);
    }

    // Refund tiers come from the shared policy configuration (the same values chat and the agent quote).
    const percent = await this.policyService.refundPercentFor(order.status);
    if (percent === null) {
      throw new BadRequestException(
        `Order is in "${order.status}". Ingredients have been blast-chilled and dispatched; cancellation is no longer possible.`
      );
    }
    const refundPercentage = opts.forceFullRefund ? 1 : percent / 100;
    const refundAmount = Number((order.total * refundPercentage).toFixed(2));

    // Atomic claim: only one caller (or server instance) can move the order out of its current status.
    const claim = await this.prisma.order.updateMany({
      where: { id: orderId, status: order.status },
      data: { status: 'CANCELLED' }
    });
    if (claim.count === 0) {
      throw new ConflictException('The order changed while cancelling. Please refresh and try again.');
    }

    await this.prisma.orderStatusHistory.create({
      data: {
        orderId,
        status: 'CANCELLED',
        note: `Order cancelled. Reason: ${reason}. Refund entitlement: ${Number((refundPercentage * 100).toFixed(2))}% ($${refundAmount.toFixed(2)}); not refunded until the payment provider accepts it.`,
        createdBy: opts.createdBy || 'CUSTOMER_PORTAL'
      }
    });

    await this.outboxService.emitEvent('ORDER_STATUS_CHANGED', 'ORDER', orderId, {
      id: orderId,
      orderNumber: order.orderNumber,
      status: 'CANCELLED',
      total: order.total,
      guestEmail: order.guestEmail,
      deliverySlot: order.deliverySlot
    });

    // Money only moves through PaymentsService, which calls Stripe and records the Refund row.
    let refundOutcome: RefundOutcome | null = null;
    if (order.paymentStatus === 'SUCCEEDED' && refundAmount > 0) {
      refundOutcome = await this.paymentsService.executeRefund(order.id, refundAmount, reason);
    } else if (order.paymentStatus !== 'SUCCEEDED') {
      await this.paymentsService.cancelUnpaidIntent(order);
    }

    return { ...(await this.getOrderByIdOrNumber(order.id)), refundOutcome };
  }

  /**
   * Kitchen Operational Control (E04-04):
   * Auto-cancel and 100% refund orders that exceed the 15-minute kitchen acceptance SLA.
   */
  async checkKitchenTimeouts(): Promise<{ checked: number; timedOutCount: number }> {
    // Re-attempt refunds Stripe did not accept earlier (safe: Stripe idempotency keys).
    await this.paymentsService.retryUnfinishedRefunds().catch((e) => this.logger.warn(`Refund retry sweep: ${e.message}`));

    const fifteenMinutesAgo = new Date(Date.now() - 15 * 60 * 1000);
    const stuckOrders = await this.prisma.order.findMany({
      where: {
        status: 'CONFIRMED',
        updatedAt: { lte: fifteenMinutesAgo }
      }
    });

    if (stuckOrders.length === 0) {
      return { checked: 0, timedOutCount: 0 };
    }

    this.logger.warn(`[Kitchen Operations Alert] Found ${stuckOrders.length} order(s) exceeding 15m acceptance timeout. Initiating auto-cancellation & 100% refund...`);

    for (const order of stuckOrders) {
      try {
        await this.cancelOrder(
          order.id,
          'Kitchen acceptance SLA timeout exceeded (15 minutes). Automatic full refund initiated to guarantee customer trust.',
          { forceFullRefund: true, createdBy: 'SYSTEM' }
        );
        this.logger.log(`Auto-refunded timed out order ${order.orderNumber}`);
      } catch (err: any) {
        this.logger.error(`Failed to auto-cancel timed out order ${order.orderNumber}: ${err.message}`);
      }
    }

    return { checked: stuckOrders.length, timedOutCount: stuckOrders.length };
  }

  private formatOrder(order: any) {
    const canReschedule = ['PENDING_PAYMENT', 'PAID', 'CONFIRMED', 'ACCEPTED'].includes(order.status);
    const canCancel = ['PENDING_PAYMENT', 'PAID', 'CONFIRMED', 'ACCEPTED'].includes(order.status);

    return {
      ...order,
      canReschedule,
      canCancel
    };
  }
}
