import { Controller, Post, Body, UseGuards, UnauthorizedException } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { OrdersService } from './orders.service';
import { JwtAuthGuard } from '../common/jwt-auth.guard';
import { CurrentUser } from '../common/current-user.decorator';
import { CheckoutQuoteSchema, CreateOrderRequestSchema } from '@mylapore/validation';

@ApiTags('Checkout')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('checkout')
export class CheckoutController {
  constructor(private readonly ordersService: OrdersService) {}

  @Post('quote')
  @ApiOperation({ summary: 'Calculate verified server-side totals, tax, and delivery fee (authenticated users only)' })
  async getQuote(
    @Body() body: any,
    @CurrentUser('id') userId?: string
  ) {
    if (!userId) {
      throw new UnauthorizedException('Please sign in to calculate checkout totals.');
    }
    const validated = CheckoutQuoteSchema.parse(body);
    return this.ordersService.quoteCheckout({
      userId,
      orderType: validated.orderType,
      couponCode: validated.couponCode,
      tip: validated.tip
    });
  }

  @Post('create-intent')
  @ApiOperation({ summary: 'Create order in PENDING_PAYMENT state and generate Stripe PaymentIntent (authenticated users only)' })
  async createIntent(
    @Body() body: any,
    @CurrentUser('id') userId?: string
  ) {
    if (!userId) {
      throw new UnauthorizedException('Please sign in to place an order.');
    }
    const validated = CreateOrderRequestSchema.parse(body);
    return this.ordersService.createOrder({
      userId,
      orderType: validated.orderType,
      deliveryAddressText: validated.deliveryAddressText,
      deliverySlot: validated.deliverySlot,
      couponCode: validated.couponCode,
      tip: validated.tip,
      specialInstructions: validated.specialInstructions,
      guestName: validated.guestName,
      guestEmail: validated.guestEmail,
      guestPhone: validated.guestPhone
    });
  }
}
