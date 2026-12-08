import { Controller, Get, Post, Body, Headers, HttpCode, Req, ForbiddenException, BadRequestException, UseGuards } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { PaymentsService } from './payments.service';
import { StripeAdapter } from './stripe.adapter';
import { JwtAuthGuard } from '../common/jwt-auth.guard';

@ApiTags('Payments')
@Controller('payments')
export class PaymentsController {
  constructor(
    private readonly paymentsService: PaymentsService,
    private readonly stripeAdapter: StripeAdapter
  ) {}

  @Get('config')
  @ApiOperation({ summary: 'Public payment configuration: mode and Stripe publishable key' })
  getConfig() {
    return this.paymentsService.getPublicConfig();
  }

  @Post('stripe-webhook')
  @HttpCode(200)
  @ApiOperation({ summary: 'Stripe webhook listener; verifies the signature over the raw request body' })
  async handleWebhook(
    @Req() req: RawBodyRequest<any>,
    @Headers('stripe-signature') signature?: string
  ) {
    return this.paymentsService.handleWebhook(req.rawBody, signature);
  }

  /**
   * Demo-only confirmation. Allowed ONLY while Stripe is not configured (simulated mode, no money moves)
   * and ONLY for simulated pi_sim_* intents. Once a real Stripe key is set, orders become paid solely
   * through a verified Stripe webhook.
   */
  @Post('test-confirm')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Demo mode only: confirm a simulated (pi_sim_*) payment (authenticated users only)' })
  async testConfirm(@Body('paymentIntentId') paymentIntentId: string) {
    if (!this.stripeAdapter.isSimulated()) {
      throw new ForbiddenException('Simulated payment confirmation is disabled when Stripe is configured.');
    }
    if (typeof paymentIntentId !== 'string' || !/^pi_sim_[0-9]+_[0-9]+$/.test(paymentIntentId)) {
      throw new BadRequestException('Only simulated payment intents can be confirmed in demo mode.');
    }
    await this.paymentsService.confirmOrderPayment(paymentIntentId);
    return { success: true, simulated: true, message: 'Demo payment confirmed (no real charge was made).' };
  }
}
