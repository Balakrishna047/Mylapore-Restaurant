import { Controller, Post, Body, UseGuards, BadRequestException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { SupportService } from './support.service';
import { OptionalJwtAuthGuard } from '../common/jwt-auth.guard';
import { CurrentUser } from '../common/current-user.decorator';
import { SupportMessageSchema } from '@mylapore/validation';

@ApiTags('Support & Agentforce')
@Controller('support')
export class SupportController {
  constructor(private readonly supportService: SupportService) {}

  @Post('chat')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Chat with Agentforce AI Concierge (Deprecated: use /chat/turn)', deprecated: true })
  async chat(
    @Body() body: any,
    @CurrentUser('email') userEmail?: string
  ) {
    const validated = SupportMessageSchema.parse(body);
    return this.supportService.processChat(validated.message, validated.orderNumber, userEmail);
  }

  @Post('tickets')
  @UseGuards(OptionalJwtAuthGuard)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({ summary: 'Submit customer support ticket / Salesforce Service Case' })
  async createTicket(
    @Body() body: any,
    @CurrentUser('email') userEmail?: string,
    @CurrentUser('name') userName?: string
  ) {
    const email = String(body?.customerEmail || userEmail || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      throw new BadRequestException('A valid email address is required so we can reply to you.');
    }
    const description = typeof body?.description === 'string' ? body.description.trim() : '';
    if (description.length < 10 || description.length > 2000) {
      throw new BadRequestException('Please describe the issue (10 to 2000 characters).');
    }
    const subject = typeof body?.subject === 'string' && body.subject.trim() ? body.subject.trim().slice(0, 150) : 'Order Support Request';
    const priority = ['LOW', 'NORMAL', 'HIGH', 'URGENT'].includes(String(body?.priority)) ? body.priority : 'NORMAL';

    return this.supportService.createSupportTicket({
      orderId: body.orderId,
      customerName: String(body.customerName || userName || email).trim().slice(0, 100),
      customerEmail: email,
      customerPhone: typeof body.customerPhone === 'string' ? body.customerPhone.slice(0, 40) : undefined,
      subject,
      description,
      priority
    });
  }
}
