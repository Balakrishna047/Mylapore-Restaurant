import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SalesforceAdapter } from '../integrations/salesforce.adapter';
import { OutboxService } from '../integrations/outbox.service';

@Injectable()
export class SupportService {
  private logger = new Logger(SupportService.name);

  constructor(
    private prisma: PrismaService,
    private salesforceAdapter: SalesforceAdapter,
    private outboxService: OutboxService
  ) {}

  /**
   * Deprecated legacy endpoint (use /chat/turn). It used to read orders by number for anyone who asked,
   * which leaked order details. It now never touches orders or policy copy.
   */
  async processChat(_userMessage: string, _orderNumberRef?: string, _customerEmail?: string) {
    return {
      reply:
        'This legacy support chat is retired. Please use the chat assistant on the site for menu questions. ' +
        'To check or manage an order, open Orders and sign in, or enter your order number with the email used at checkout.',
      quickReplies: ['Browse Menu', 'Track Order']
    };
  }

  async createSupportTicket(data: {
    orderId?: string;
    customerName: string;
    customerEmail: string;
    customerPhone?: string;
    subject: string;
    description: string;
    priority?: string;
  }) {
    // Only attach the ticket to an order that belongs to this email.
    let linkedOrderId: string | null = null;
    if (data.orderId) {
      const o = await this.prisma.order.findFirst({ where: { OR: [{ id: data.orderId }, { orderNumber: data.orderId }] } });
      if (o && o.guestEmail && o.guestEmail.trim().toLowerCase() === data.customerEmail.trim().toLowerCase()) linkedOrderId = o.id;
    }

    // 1. Sync or create Case in Salesforce Service Cloud
    const sfResult = await this.salesforceAdapter.createServiceCase({
      subject: data.subject,
      description: data.description,
      customerEmail: data.customerEmail,
      customerName: data.customerName,
      priority: data.priority,
      orderNumber: data.orderId
    });

    const sfCaseNumber = sfResult.salesforceCaseId
      ? (await this.salesforceAdapter.getCaseNumberById?.(sfResult.salesforceCaseId).catch(() => null)) ?? null
      : null;

    // 2. Persist in local PostgreSQL
    const ticket = await this.prisma.supportTicket.create({
      data: {
        orderId: linkedOrderId,
        customerName: data.customerName,
        customerEmail: data.customerEmail,
        customerPhone: data.customerPhone || null,
        subject: data.subject,
        description: data.description,
        priority: data.priority || 'NORMAL',
        salesforceCaseId: sfResult.salesforceCaseId,
        sentiment: data.description.toLowerCase().includes('angry') || data.description.toLowerCase().includes('wrong') ? 'NEGATIVE' : 'NEUTRAL'
      }
    });

    // 3. Emit outbox event
    await this.outboxService.emitEvent('SUPPORT_CASE_CREATED', 'TICKET', ticket.id, {
      id: ticket.id,
      orderId: ticket.orderId,
      orderNumber: data.orderId,
      customerName: ticket.customerName,
      customerEmail: ticket.customerEmail,
      subject: ticket.subject,
      description: ticket.description,
      priority: ticket.priority,
      salesforceCaseId: sfResult.salesforceCaseId
    });

    return {
      ...ticket,
      salesforceCaseNumber: sfCaseNumber
    };
  }
}
