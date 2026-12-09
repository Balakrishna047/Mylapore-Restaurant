import { Injectable, NotFoundException, BadRequestException, ConflictException, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OrdersService, AVAILABLE_DELIVERY_SLOTS } from '../orders/orders.service';
import { SupportService } from '../support/support.service';
import { OutboxService } from '../integrations/outbox.service';
import { PolicyService } from '../policy/policy.service';
import { CartService } from '../cart/cart.service';
import { newGuestToken } from '../cart/cart-token';
import { AgentTurnIdentity } from '../common/agent-turn-token.guard';
import * as crypto from 'crypto';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PREVIEW_SCOPE = 'AGENT_CANCEL_PREVIEW';
/** IdempotencyRecord scope for "this chat session was shown this order" (see requirePriorReview). */
const REVIEW_SCOPE = 'AGENT_ORDER_REVIEW';
/** A review older than this must be repeated before a confirmed cancel/reschedule. */
const REVIEW_TTL_MS = 15 * 60 * 1000;
const TERMINAL_ORDER_STATUSES = ['DELIVERED', 'COMPLETED', 'CANCELLED', 'REFUNDED'];

@Injectable()
export class AgentService {
  constructor(
    private prisma: PrismaService,
    private ordersService: OrdersService,
    private supportService: SupportService,
    private outboxService: OutboxService,
    private policyService: PolicyService,
    private cartService?: CartService
  ) {}

  async listMenuCategories(params: { outletId?: string }) {
    const correlationId = `corr_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const categories = await this.prisma.menuCategory.findMany({
      orderBy: { displayOrder: 'asc' },
      include: {
        _count: {
          select: { menuItems: true }
        }
      }
    });

    const mapped = categories.map((cat) => ({
      id: cat.id,
      name: cat.name,
      slug: cat.slug,
      icon: cat.icon,
      description: cat.description,
      itemCount: cat._count.menuItems,
      actionPayload: {
        type: 'FILTER_CATEGORY',
        categorySlug: cat.slug,
        categoryName: cat.name
      }
    }));

    return {
      success: true,
      categories: mapped,
      correlationId
    };
  }

  async searchMenu(params: {
    outletId?: string;
    query?: string;
    dietaryTags?: string[];
    limit?: number;
  }) {
    const correlationId = `corr_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const limit = Math.min(Math.max(Number(params.limit) || 6, 1), 12);

    const where: any = { isAvailable: true };

    if (params.query) {
      where.OR = [
        { name: { contains: params.query, mode: 'insensitive' } },
        { description: { contains: params.query, mode: 'insensitive' } }
      ];
    }

    // Dietary tags are stored as JSON text, so filter first and only then apply the limit.
    const items = await this.prisma.menuItem.findMany({ where, include: { category: true } });

    let filtered = items;
    if (params.dietaryTags && params.dietaryTags.length > 0) {
      const wanted = params.dietaryTags.map((t) => String(t).toUpperCase());
      filtered = items.filter((item) => {
        try {
          const tags: string[] = JSON.parse(item.dietaryTags || '[]');
          return wanted.some((tag) => tags.includes(tag));
        } catch {
          return false;
        }
      });
    }
    filtered = filtered.slice(0, limit);

    const mapped = filtered.map((item) => ({
      id: item.id,
      name: item.name,
      description: item.description,
      imageUrl: item.image,
      imageAlt: item.name,
      price: {
        amountMinor: Math.round(item.basePrice * 100),
        currency: 'USD'
      },
      availability: item.isAvailable ? 'AVAILABLE' : 'UNAVAILABLE',
      category: item.category.name,
      dietaryTags: (() => {
        try {
          return JSON.parse(item.dietaryTags || '[]');
        } catch {
          return [];
        }
      })(),
      spiceLevel: item.spiceLevel
    }));

    return {
      success: true,
      items: mapped,
      correlationId
    };
  }

  async getMenuItemDetails(itemId: string) {
    const item = await this.prisma.menuItem.findUnique({
      where: { id: itemId },
      include: { category: true, variants: true }
    });

    if (!item) {
      throw new NotFoundException(`Menu item not found: ${itemId}`);
    }

    let allergensList: string[] = [];
    try {
      const parsed = JSON.parse((item as any).allergens || '[]');
      allergensList = Array.isArray(parsed) ? parsed : [];
    } catch {
      allergensList = [];
    }

    return {
      id: item.id,
      name: item.name,
      description: item.description,
      imageUrl: item.image,
      imageAlt: item.name,
      price: {
        amountMinor: Math.round(item.basePrice * 100),
        currency: 'USD'
      },
      availability: item.isAvailable ? 'AVAILABLE' : 'UNAVAILABLE',
      category: item.category.name,
      dietaryTags: (() => {
        try {
          return JSON.parse(item.dietaryTags || '[]');
        } catch {
          return [];
        }
      })(),
      spiceLevel: item.spiceLevel,
      allergens: allergensList,
      // An empty allergen list means "not reviewed" - NEVER "allergen-free".
      allergensReviewed: allergensList.length > 0,
      allergenNotice:
        allergensList.length > 0
          ? `Contains/may contain: ${allergensList.join(', ')}`
          : 'Allergen information has not been reviewed for this dish. Do not treat it as allergen-free; ask the kitchen.',
      nutritionServing: item.nutritionServing,
      reheatingInstructions: item.reheatingInstructions,
      variants: item.variants.map((v) => ({
        id: v.id,
        name: v.name,
        priceMinor: Math.round(v.price * 100),
        servesCount: v.servesCount
      }))
    };
  }

  // ---------------------------------------------------------------------------
  // Customer-scoped order actions. The controller passes the email of the signed-in user bound to the
  // verified turn token (never an email supplied in the request), and it must match the order.
  // A mismatch is reported as "not found" (no existence oracle).
  // ---------------------------------------------------------------------------

  private normalizeEmail(email?: string): string {
    const e = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!e || e.length > 254 || !EMAIL_RE.test(e)) {
      throw new BadRequestException('A valid customerEmail is required for order actions');
    }
    return e;
  }

  private async findOrderForCustomer(orderIdOrNumber: string, customerEmail?: string, include?: any) {
    const email = this.normalizeEmail(customerEmail);
    const order: any = await this.prisma.order.findFirst({
      where: { OR: [{ id: orderIdOrNumber }, { orderNumber: orderIdOrNumber }] },
      ...(include ? { include } : {})
    });
    if (!order || !order.guestEmail || order.guestEmail.trim().toLowerCase() !== email) {
      throw new NotFoundException('Order not found or inaccessible');
    }
    return { order, email };
  }

  async getOrderStatus(orderId: string, customerEmail?: string) {
    const { order } = await this.findOrderForCustomer(orderId, customerEmail, {
      items: true,
      history: { orderBy: { createdAt: 'asc' } }
    });

    return {
      orderId: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
      paymentStatus: order.paymentStatus,
      lastUpdatedAt: order.updatedAt.toISOString(),
      deliverySlot: order.deliverySlot,
      totalMinor: Math.round(order.total * 100),
      customerMessage:
        order.status === 'PENDING_PAYMENT'
          ? 'This order is waiting for payment and has not been confirmed yet.'
          : order.status === 'CONFIRMED'
          ? 'Your order is confirmed and queued for the kitchen.'
          : order.status === 'PREPARING'
          ? 'Your order is being prepared.'
          : order.status === 'OUT_FOR_DELIVERY'
          ? 'Your order is out for delivery.'
          : `Order status is currently ${order.status}.`,
      itemCount: (order.items || []).reduce((acc: number, i: any) => acc + i.quantity, 0)
    };
  }

  async previewCancellation(orderId: string, customerEmail?: string) {
    const { order, email } = await this.findOrderForCustomer(orderId, customerEmail);

    const percent = await this.policyService.refundPercentFor(order.status);
    const eligible = percent !== null;
    const paid = order.paymentStatus === 'SUCCEEDED';
    const refundPercentage = eligible ? percent! : 0;
    const refundAmount = eligible && paid ? Number(((order.total * refundPercentage) / 100).toFixed(2)) : 0;

    const explanation = !eligible
      ? `Cancellation is not permitted once the order is in ${order.status} stage.`
      : !paid
      ? 'No payment has been taken for this order, so there is nothing to refund.'
      : `${refundPercentage}% refund is eligible under the current cancellation policy.`;

    const previewId = `prev_${crypto.randomBytes(16).toString('hex')}`;
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

    // Stored in the database (not process memory) so any server instance can confirm it.
    await this.prisma.idempotencyRecord.create({
      data: {
        key: `agent-cancel-preview:${previewId}`,
        scope: PREVIEW_SCOPE,
        responseBody: JSON.stringify({ orderId: order.id, email, eligible, refundPercentage, refundAmount, expiresAt: expiresAt.toISOString() }),
        statusCode: 200
      }
    });

    return {
      previewId,
      orderId: order.id,
      eligible,
      refundPercentage,
      refundAmount,
      explanation,
      expiresAt: expiresAt.toISOString()
    };
  }

  async submitCancellation(
    orderId: string,
    body: { previewId: string; confirmation: boolean; reasonCode?: string; customerEmail?: string },
    idempotencyKey?: string
  ) {
    if (body.confirmation !== true) {
      throw new BadRequestException('Confirmation boolean must be explicitly true');
    }
    if (typeof body.previewId !== 'string' || !body.previewId) {
      throw new BadRequestException('previewId is required');
    }

    const { order, email } = await this.findOrderForCustomer(orderId, body.customerEmail);

    // Idempotency is scoped to this order so a key can never replay another order's result.
    const key = `agent-cancel:${order.id}:${idempotencyKey || body.previewId}`;
    const existing = await this.prisma.idempotencyRecord.findUnique({ where: { key } });
    if (existing) {
      try {
        return JSON.parse(existing.responseBody);
      } catch {
        return { success: true, message: 'Cancellation already processed' };
      }
    }

    const previewRow = await this.prisma.idempotencyRecord.findUnique({ where: { key: `agent-cancel-preview:${body.previewId}` } });
    const preview = previewRow ? JSON.parse(previewRow.responseBody) : null;
    if (!preview || preview.orderId !== order.id || preview.email !== email) {
      throw new BadRequestException('Cancellation preview has expired or is invalid. Please request a new preview.');
    }
    if (new Date() > new Date(preview.expiresAt)) {
      throw new ConflictException('Cancellation preview has expired. Please refresh cancellation preview.');
    }
    if (!preview.eligible) {
      throw new BadRequestException('This order is not eligible for cancellation.');
    }

    const result: any = await this.ordersService.cancelOrder(
      order.id,
      body.reasonCode || 'Agentforce customer requested cancellation',
      { createdBy: 'AGENTFORCE' }
    );
    const outcome = result?.refundOutcome as { accepted: boolean; status: string; amount: number } | null | undefined;

    // Only claim a refund when the payment provider accepted it.
    let refundStatus: 'REFUNDED' | 'REFUND_PENDING' | 'NO_PAYMENT_TAKEN';
    let message: string;
    if (!outcome || outcome.status === 'NONE') {
      refundStatus = 'NO_PAYMENT_TAKEN';
      message = 'Order cancelled. No payment had been taken, so nothing needs to be refunded.';
    } else if (outcome.accepted && outcome.status === 'SUCCEEDED') {
      refundStatus = 'REFUNDED';
      message = `Order cancelled. A refund of $${outcome.amount.toFixed(2)} was accepted by the payment provider; it can take several business days to appear.`;
    } else if (outcome.accepted) {
      // Stripe took the request but has not settled it; it can still fail, so do not call it refunded.
      refundStatus = 'REFUND_PENDING';
      message = `Order cancelled. A refund of $${outcome.amount.toFixed(2)} has been submitted to the payment provider and is being processed; we will confirm once it completes.`;
    } else {
      refundStatus = 'REFUND_PENDING';
      message = `Order cancelled, but the refund of $${outcome.amount.toFixed(2)} could not be completed yet. It has been queued for retry and the team will follow up; no refund has been issued so far.`;
    }

    const responsePayload = {
      success: true,
      orderId: order.id,
      status: 'CANCELLED',
      refundStatus,
      refundAmount: outcome?.accepted ? outcome.amount : 0,
      message
    };

    await this.prisma.idempotencyRecord.deleteMany({ where: { key: `agent-cancel-preview:${body.previewId}` } });
    try {
      await this.prisma.idempotencyRecord.create({
        data: { key, scope: 'AGENTFORCE_CANCELLATION', responseBody: JSON.stringify(responsePayload), statusCode: 202 }
      });
    } catch {
      // concurrent insert: the response is still valid
    }

    return responsePayload;
  }

  async createSupportCase(body: {
    orderId?: string;
    category: string;
    summary: string;
    preferredContactChannel?: string;
    customerEmail?: string;
    customerName?: string;
  }) {
    const category = typeof body?.category === 'string' ? body.category.trim() : '';
    if (!category || category.length > 64 || !/^[A-Za-z0-9 _\-/&]+$/.test(category)) {
      throw new BadRequestException('category is required (letters, numbers, spaces, - _ / & only; max 64)');
    }
    const summary = typeof body?.summary === 'string' ? body.summary.trim() : '';
    if (summary.length < 10 || summary.length > 2000) {
      throw new BadRequestException('summary must be between 10 and 2000 characters');
    }
    const email = this.normalizeEmail(body.customerEmail);
    const name = typeof body.customerName === 'string' ? body.customerName.trim().slice(0, 100) : '';
    const channel = (body.preferredContactChannel || 'CHAT').toUpperCase();
    if (!['CHAT', 'EMAIL', 'PHONE'].includes(channel)) {
      throw new BadRequestException('preferredContactChannel must be CHAT, EMAIL or PHONE');
    }

    let orderId: string | undefined;
    if (body.orderId) {
      orderId = (await this.findOrderForCustomer(body.orderId, email)).order.id;
    }

    const lower = category.toLowerCase();
    const ticket = await this.supportService.createSupportTicket({
      orderId,
      category,
      subject: `[Agentforce Case] ${category}`,
      description: `${summary} (Preferred channel: ${channel})`,
      customerEmail: email,
      customerName: name || email,
      priority: lower.includes('wrong') || lower.includes('missing') ? 'HIGH' : 'NORMAL'
    } as any);

    const synced = !!ticket.salesforceCaseId;
    return {
      success: true,
      ticketReference: ticket.id,
      // Only a real Service Cloud case id; null when the case was not created there.
      caseNumber: ticket.salesforceCaseId || null,
      syncedToServiceCloud: synced,
      status: 'RECORDED',
      message: synced
        ? 'Support request recorded and sent to the Service Cloud queue.'
        : `Support request recorded (reference ${ticket.id}). It has not been created in Service Cloud yet; the team will follow up by email.`
    };
  }

  private requireTurnIdentity(turn?: AgentTurnIdentity): AgentTurnIdentity {
    if (!turn || !turn.sessionId) {
      throw new UnauthorizedException('A valid active x-turn-token is required for this agent operation.');
    }
    return turn;
  }

  private requireAuthenticatedTurn(turn?: AgentTurnIdentity): AgentTurnIdentity {
    const ident = this.requireTurnIdentity(turn);
    if (!ident.userId) {
      throw new UnauthorizedException('Authentication required: please sign in to view or modify your orders.');
    }
    return ident;
  }

  private async ensureCartToken(ident: AgentTurnIdentity): Promise<string | undefined> {
    if (ident.userId) return undefined;
    if (ident.cartToken) return ident.cartToken;
    const generated = newGuestToken();
    await this.prisma.chatSession
      ?.update?.({
        where: { id: ident.sessionId },
        data: { cartToken: generated }
      })
      .catch(() => null);
    ident.cartToken = generated;
    return generated;
  }

  async getCartSummary(turn?: AgentTurnIdentity) {
    if (!this.cartService) {
      throw new BadRequestException('Cart service is unavailable.');
    }
    const ident = this.requireTurnIdentity(turn);
    const guestToken = await this.ensureCartToken(ident);
    const cart = await this.cartService.getOrCreateCart(ident.userId || undefined, guestToken);
    return {
      success: true,
      itemCount: cart.itemCount,
      subtotal: cart.subtotal,
      currency: 'USD',
      checkoutUrl: '/checkout',
      items: (cart.items || []).map((i: any) => ({
        id: i.id,
        menuItemId: i.menuItemId,
        name: i.name || i.menuItem?.name,
        quantity: i.quantity,
        unitPrice: i.unitPrice,
        lineTotal: i.lineTotal
      }))
    };
  }

  async addItemToCart(
    turn: AgentTurnIdentity | undefined,
    body: {
      menuItemId?: string;
      itemName?: string;
      quantity?: number;
      variantId?: string;
      spiceLevel?: string;
      specialInstructions?: string;
    }
  ) {
    if (!this.cartService) {
      throw new BadRequestException('Cart service is unavailable.');
    }
    const ident = this.requireTurnIdentity(turn);
    const lookup = String(body?.menuItemId || body?.itemName || '').trim();
    if (!lookup) {
      throw new BadRequestException('menuItemId or itemName is required.');
    }
    const qty = body?.quantity === undefined ? 1 : Number(body.quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) {
      throw new BadRequestException('quantity must be a whole number between 1 and 20.');
    }

    const menuItem = await this.prisma.menuItem.findFirst({
      where: {
        isAvailable: true,
        OR: [
          { id: lookup },
          { slug: lookup.toLowerCase() },
          { name: { equals: lookup, mode: 'insensitive' } },
          { name: { contains: lookup, mode: 'insensitive' } }
        ]
      }
    });
    if (!menuItem) {
      throw new NotFoundException(`Menu item "${lookup}" is unavailable or not found on the published menu.`);
    }

    const guestToken = await this.ensureCartToken(ident);
    const cart = await this.cartService.addItem({
      userId: ident.userId || undefined,
      sessionToken: guestToken,
      menuItemId: menuItem.id,
      quantity: qty,
      variantId: body?.variantId,
      spiceLevel: body?.spiceLevel,
      specialInstructions: body?.specialInstructions
    });

    return {
      success: true,
      itemAdded: {
        menuItemId: menuItem.id,
        name: menuItem.name,
        quantity: qty,
        unitPrice: menuItem.basePrice
      },
      itemCount: cart.itemCount,
      subtotal: cart.subtotal,
      currency: 'USD',
      checkoutUrl: '/checkout',
      items: (cart.items || []).map((i: any) => ({
        id: i.id,
        menuItemId: i.menuItemId,
        name: i.name || i.menuItem?.name,
        quantity: i.quantity,
        unitPrice: i.unitPrice,
        lineTotal: i.lineTotal
      }))
    };
  }

  async getActiveOrdersForTurn(turn?: AgentTurnIdentity) {
    const ident = this.requireAuthenticatedTurn(turn);
    const orders = await this.prisma.order.findMany({
      where: {
        userId: ident.userId!,
        status: { notIn: TERMINAL_ORDER_STATUSES }
      },
      include: { items: true },
      orderBy: { createdAt: 'desc' }
    });

    const mapped = await Promise.all(
      orders.map(async (o: any) => {
        const refundPercentage = await this.policyService.refundPercentFor(o.status);
        const canReschedule = ['PENDING_PAYMENT', 'PAID', 'CONFIRMED', 'ACCEPTED'].includes(o.status);
        return {
          orderId: o.id,
          orderNumber: o.orderNumber,
          status: o.status,
          deliverySlot: o.deliverySlot,
          eta: o.deliverySlot,
          suggestedNextSlot: OrdersService.resolveDeliverySlot('next available slot', o.deliverySlot),
          availableSlots: canReschedule ? [...AVAILABLE_DELIVERY_SLOTS] : [],
          total: o.total,
          currency: 'USD',
          canReschedule,
          canCancel: refundPercentage !== null,
          refundPercentage: refundPercentage ?? 0,
          items: (o.items || []).map((i: any) => ({
            name: i.name,
            quantity: i.quantity,
            unitPrice: i.unitPrice
          }))
        };
      })
    );

    await this.recordOrderReview(ident, orders);

    return {
      success: true,
      authenticated: true,
      orders: mapped
    };
  }

  // ---------------------------------------------------------------------------
  // Two-step confirmation, enforced by the server rather than by the prompt.
  // getActiveOrders shows the customer each order's status and refund tier; that showing is recorded
  // against the chat turn. A confirmed cancel/reschedule is accepted only if the same chat session was
  // shown that order, in the same status, in an EARLIER turn. So the customer must have seen the
  // consequences and replied in a new message: one (possibly prompt-injected) message cannot look up
  // and cancel an order in a single turn, and a changed status/refund tier needs a fresh review.
  // ---------------------------------------------------------------------------

  private reviewKey(sessionId: string, orderId: string) {
    return `agent-order-review:${sessionId}:${orderId}`;
  }

  private async recordOrderReview(ident: AgentTurnIdentity, orders: any[]) {
    for (const o of orders) {
      const key = this.reviewKey(ident.sessionId, o.id);
      const responseBody = JSON.stringify({ turnId: ident.turnId, status: o.status, shownAt: new Date().toISOString() });
      await this.prisma.idempotencyRecord.deleteMany({ where: { key } });
      try {
        await this.prisma.idempotencyRecord.create({ data: { key, scope: REVIEW_SCOPE, responseBody, statusCode: 200 } });
      } catch {
        // a concurrent call recorded the same review; either row is valid
      }
    }
  }

  private async requirePriorReview(ident: AgentTurnIdentity, order: any, action: 'cancel' | 'reschedule') {
    const row = await this.prisma.idempotencyRecord.findUnique({ where: { key: this.reviewKey(ident.sessionId, order.id) } });
    let review: { turnId?: string; status?: string; shownAt?: string } | null = null;
    try {
      review = row ? JSON.parse(row.responseBody) : null;
    } catch {
      review = null;
    }
    const fresh = !!review?.shownAt && Date.now() - new Date(review.shownAt).getTime() <= REVIEW_TTL_MS;
    if (!review || !fresh || review.status !== order.status || review.turnId === ident.turnId) {
      throw new ConflictException(
        `CONFIRMATION_NEEDS_REVIEW: Before you can ${action} order ${order.orderNumber}, call getActiveOrders to show the customer its current status and refund tier, then ask them to confirm. Only call ${action === 'cancel' ? 'cancelOrder' : 'rescheduleOrder'} with confirmation = true after they confirm in their next message.`
      );
    }
  }

  private async consumeReview(ident: AgentTurnIdentity, orderId: string) {
    await this.prisma.idempotencyRecord.deleteMany({ where: { key: this.reviewKey(ident.sessionId, orderId) } });
  }

  async rescheduleOrderForTurn(
    turn: AgentTurnIdentity | undefined,
    orderNumberOrId: string,
    body: { newDeliverySlot?: string; deliverySlot?: string; reason?: string }
  ) {
    const ident = this.requireAuthenticatedTurn(turn);
    const newSlot = String(body?.newDeliverySlot || body?.deliverySlot || '').trim();
    if (!newSlot || newSlot.length > 120) {
      throw new BadRequestException('newDeliverySlot is required.');
    }

    const order = await this.prisma.order.findFirst({
      where: {
        userId: ident.userId!,
        OR: [{ orderNumber: orderNumberOrId }, { id: orderNumberOrId }]
      }
    });
    if (!order) {
      throw new NotFoundException('Order not found or inaccessible');
    }

    await this.requirePriorReview(ident, order, 'reschedule');
    const resolvedSlot = OrdersService.resolveDeliverySlot(newSlot, order.deliverySlot);
    const updated: any = await this.ordersService.rescheduleOrder(
      order.id,
      resolvedSlot,
      body?.reason || 'Rescheduled via Agentforce concierge'
    );
    await this.consumeReview(ident, order.id);
    return {
      success: true,
      orderId: updated.id,
      orderNumber: updated.orderNumber,
      status: updated.status,
      previousDeliverySlot: order.deliverySlot,
      deliverySlot: updated.deliverySlot,
      availableSlots: [...AVAILABLE_DELIVERY_SLOTS],
      message: `Order ${updated.orderNumber} rescheduled to delivery slot "${updated.deliverySlot}".`
    };
  }

  async cancelOrderForTurn(
    turn: AgentTurnIdentity | undefined,
    orderNumberOrId: string,
    body: { confirmation?: boolean; reason?: string }
  ) {
    const ident = this.requireAuthenticatedTurn(turn);
    if (body?.confirmation !== true) {
      throw new BadRequestException('Explicit confirmation (confirmation: true) is required to cancel an order.');
    }

    const order = await this.prisma.order.findFirst({
      where: {
        userId: ident.userId!,
        OR: [{ orderNumber: orderNumberOrId }, { id: orderNumberOrId }]
      }
    });
    if (!order) {
      throw new NotFoundException('Order not found or inaccessible');
    }

    await this.requirePriorReview(ident, order, 'cancel');
    const eligiblePercent = await this.policyService.refundPercentFor(order.status);
    await this.consumeReview(ident, order.id);
    const cancelled: any = await this.ordersService.cancelOrder(
      order.id,
      body?.reason || 'Customer requested cancellation via Agentforce concierge',
      { createdBy: 'AGENTFORCE' }
    );
    const outcome = cancelled?.refundOutcome as { accepted: boolean; status: string; amount: number } | null | undefined;
    const refundAmount = outcome?.accepted ? outcome.amount : 0;

    return {
      success: true,
      orderId: order.id,
      orderNumber: order.orderNumber,
      status: 'CANCELLED',
      refundPercentage: eligiblePercent ?? 0,
      refundAmount,
      refundStatus: !outcome || outcome.status === 'NONE' ? 'NO_PAYMENT_TAKEN' : outcome.status,
      message:
        refundAmount > 0
          ? `Order ${order.orderNumber} cancelled (${eligiblePercent ?? 0}% policy tier, $${refundAmount.toFixed(2)} refund initiated).`
          : `Order ${order.orderNumber} cancelled under our cancellation policy.`
    };
  }
}
