import { Controller, Get, Post, Patch, Param, Body, Query, UseGuards, Headers } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiHeader, ApiQuery } from '@nestjs/swagger';
import { OrdersService } from './orders.service';
import { OptionalJwtAuthGuard, JwtAuthGuard } from '../common/jwt-auth.guard';
import { RolesGuard } from '../common/roles.guard';
import { Roles } from '../common/roles.decorator';
import { CurrentUser } from '../common/current-user.decorator';
import { RescheduleOrderSchema, CancelOrderSchema } from '@mylapore/validation';

/**
 * Every order route checks ownership:
 * staff -> any order; signed-in customer -> own orders; guest -> x-order-access-token from checkout
 * (or ?email= matching the checkout email for read-only lookup). Everyone else gets 404.
 */
@ApiTags('Orders')
@Controller('orders')
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Get()
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: "List the signed-in customer's orders (staff: all orders). Anonymous callers get an empty list." })
  async listOrders(
    @CurrentUser() user?: { id: string; role?: string } | null,
    @Query('status') status?: string
  ) {
    return this.ordersService.listOrdersForRequester({ user }, status);
  }

  // Tight limit: this is the guest lookup (order number + email), so it must not be enumerable.
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @Get(':idOrNumber')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Get order details, if the caller owns the order' })
  @ApiHeader({ name: 'x-order-access-token', required: false, description: 'Token returned at checkout' })
  @ApiQuery({ name: 't', required: false, description: 'Order access token (link from checkout)' })
  @ApiQuery({ name: 'email', required: false, description: 'Guest lookup: the email used at checkout' })
  async getOrder(
    @Param('idOrNumber') idOrNumber: string,
    @CurrentUser() user?: { id: string; role?: string } | null,
    @Headers('x-order-access-token') headerToken?: string,
    @Headers('x-order-email') headerEmail?: string,
    @Query('t') queryToken?: string,
    @Query('email') queryEmail?: string
  ) {
    return this.ordersService.getOrderForRequester(idOrNumber, {
      user,
      accessToken: headerToken || queryToken,
      email: headerEmail || queryEmail
    });
  }

  @Post(':id/reschedule')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiHeader({ name: 'x-order-access-token', required: false })
  @ApiOperation({ summary: 'Reschedule delivery time slot for an eligible order the caller owns' })
  async rescheduleOrder(
    @Param('id') id: string,
    @Body() body: any,
    @CurrentUser() user?: { id: string; role?: string } | null,
    @Headers('x-order-access-token') accessToken?: string
  ) {
    const validated = RescheduleOrderSchema.parse(body);
    return this.ordersService.rescheduleOrderForRequester(id, { user, accessToken }, validated.newDeliverySlot, validated.reason);
  }

  @Post(':id/cancel')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiHeader({ name: 'x-order-access-token', required: false })
  @ApiOperation({ summary: 'Cancel an order the caller owns and compute milestone-gated refund' })
  async cancelOrder(
    @Param('id') id: string,
    @Body() body: any,
    @CurrentUser() user?: { id: string; role?: string } | null,
    @Headers('x-order-access-token') accessToken?: string
  ) {
    const validated = CancelOrderSchema.parse(body);
    return this.ordersService.cancelOrderForRequester(id, { user, accessToken }, validated.reason);
  }

  @Patch(':id/status')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('SUPER_ADMIN', 'RESTAURANT_ADMIN', 'KITCHEN_MANAGER', 'DELIVERY_MANAGER')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Advance order state (Staff/Kitchen action)' })
  async advanceStatus(
    @Param('id') id: string,
    @Body('status') nextStatus: string,
    @Body('note') note?: string,
    @CurrentUser('name') userName?: string
  ) {
    return this.ordersService.advanceStatus(id, nextStatus, note, userName || 'STAFF');
  }
}
