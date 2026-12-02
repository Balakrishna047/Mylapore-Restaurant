import { Controller, Post, Get, Patch, Body, Param, Headers, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiHeader, ApiSecurity, ApiQuery } from '@nestjs/swagger';
import { AgentService } from './agent.service';
import { AgentforceApiKeyGuard } from '../common/agentforce-api-key.guard';
import { AgentTurnTokenGuard, AgentTurnIdentity, RequiresTurnToken } from '../common/agent-turn-token.guard';

@ApiTags('Agent Gateway')
@ApiSecurity('agentforce-key')
@ApiHeader({
  name: 'x-agentforce-api-key',
  required: true,
  description: 'Salesforce Agentforce Named Credential Secret Key'
})
@ApiHeader({
  name: 'x-turn-token',
  required: false,
  description: 'Per-turn capability the chat BFF passed to Agentforce as turn_token. Validated when present; required per AGENT_TURN_TOKEN_MODE.'
})
@UseGuards(AgentforceApiKeyGuard, AgentTurnTokenGuard)
@Controller('agent')
export class AgentController {
  constructor(private readonly agentService: AgentService) {}

  @Post('menu/categories')
  @ApiOperation({
    summary: 'List published menu categories for the verified session outlet',
    operationId: 'agentforceListMenuCategories'
  })
  @ApiResponse({ status: 200, description: 'Menu categories' })
  async listMenuCategories(@Body() body: { outletId?: string }) {
    return this.agentService.listMenuCategories(body);
  }

  @Get('menu/categories')
  @ApiOperation({
    summary: 'List published menu categories for the verified session outlet (GET)',
    operationId: 'agentforceGetMenuCategories'
  })
  @ApiResponse({ status: 200, description: 'Menu categories' })
  async getMenuCategories() {
    return this.agentService.listMenuCategories({});
  }

  @Post('menu/search')
  @ApiOperation({
    summary: 'Search menu for the verified session outlet',
    operationId: 'agentforceSearchMenu'
  })
  @ApiResponse({ status: 200, description: 'Menu search results' })
  async searchMenu(
    @Body()
    body: {
      outletId?: string;
      query?: string;
      dietaryTags?: string[];
      limit?: number;
    }
  ) {
    return this.agentService.searchMenu(body);
  }

  @Get('menu/items/:itemId')
  @ApiOperation({
    summary: 'Get menu item details',
    operationId: 'agentforceGetMenuItemDetails'
  })
  @ApiResponse({ status: 200, description: 'Item details' })
  async getMenuItemDetails(@Param('itemId') itemId: string) {
    return this.agentService.getMenuItemDetails(itemId);
  }

  @Get('orders/:orderId')
  @ApiOperation({
    summary: 'Get order status for verified caller',
    operationId: 'agentforceGetOrderStatus'
  })
  @ApiResponse({ status: 200, description: 'Order status' })
  @ApiQuery({ name: 'customerEmail', required: true, description: 'Email the customer used for the order; must match' })
  async getOrderStatus(@Param('orderId') orderId: string, @Query('customerEmail') customerEmail?: string) {
    return this.agentService.getOrderStatus(orderId, customerEmail);
  }

  @RequiresTurnToken()
  @Post('orders/:orderId/cancellation-preview')
  @ApiOperation({
    summary: 'Preview order cancellation eligibility and consequences',
    operationId: 'agentforcePreviewCancellation'
  })
  @ApiResponse({ status: 200, description: 'Cancellation preview' })
  async previewCancellation(@Param('orderId') orderId: string, @Body() body: { customerEmail?: string }) {
    return this.agentService.previewCancellation(orderId, body?.customerEmail);
  }

  @RequiresTurnToken()
  @Post('orders/:orderId/cancellation')
  @ApiOperation({
    summary: 'Submit confirmed cancellation request',
    operationId: 'agentforceSubmitCancellation'
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false, description: 'Client-generated idempotency key' })
  @ApiResponse({ status: 202, description: 'Cancellation request accepted' })
  async submitCancellation(
    @Param('orderId') orderId: string,
    @Body() body: { previewId: string; confirmation: boolean; reasonCode?: string; customerEmail?: string },
    @Headers('Idempotency-Key') idempotencyKey?: string
  ) {
    return this.agentService.submitCancellation(orderId, body, idempotencyKey);
  }

  @RequiresTurnToken()
  @Post('support/cases')
  @ApiOperation({
    summary: 'Create support case via Agentforce',
    operationId: 'agentforceCreateSupportCase'
  })
  @ApiResponse({ status: 202, description: 'Support case submitted' })
  async createSupportCase(
    @Body()
    body: {
      orderId?: string;
      category: string;
      summary: string;
      preferredContactChannel?: string;
      customerEmail?: string;
      customerName?: string;
    }
  ) {
    return this.agentService.createSupportCase(body);
  }

  @RequiresTurnToken()
  @Get('cart')
  @ApiOperation({
    summary: 'Get cart summary bound to the active turn token and session user/guest',
    operationId: 'agentforceGetCart'
  })
  async getCart(@Req() req: any) {
    return this.agentService.getCartSummary(req.agentTurn as AgentTurnIdentity | undefined);
  }

  @RequiresTurnToken()
  @Post('cart/items')
  @ApiOperation({
    summary: 'Add an item to the active session cart (verified by x-turn-token)',
    operationId: 'agentforceAddCartItem'
  })
  async addCartItem(
    @Req() req: any,
    @Body()
    body: {
      menuItemId?: string;
      itemName?: string;
      quantity?: number;
      variantId?: string;
      spiceLevel?: string;
      specialInstructions?: string;
    }
  ) {
    return this.agentService.addItemToCart(req.agentTurn as AgentTurnIdentity | undefined, body);
  }

  @RequiresTurnToken()
  @Get('orders/active')
  @ApiOperation({
    summary: 'List active orders for the authenticated chat session user',
    operationId: 'agentforceGetActiveOrders'
  })
  async getActiveOrders(@Req() req: any) {
    return this.agentService.getActiveOrdersForTurn(req.agentTurn as AgentTurnIdentity | undefined);
  }

  @RequiresTurnToken()
  @Patch('orders/:orderNumber/reschedule')
  @ApiOperation({
    summary: 'Reschedule delivery slot for an authenticated user order (cutoff enforced)',
    operationId: 'agentforceRescheduleOrder'
  })
  async rescheduleOrder(
    @Req() req: any,
    @Param('orderNumber') orderNumber: string,
    @Body() body: { newDeliverySlot?: string; deliverySlot?: string; reason?: string }
  ) {
    return this.agentService.rescheduleOrderForTurn(
      req.agentTurn as AgentTurnIdentity | undefined,
      orderNumber,
      body
    );
  }

  @RequiresTurnToken()
  @Post('orders/:orderNumber/cancel')
  @ApiOperation({
    summary: 'Cancel an authenticated user order enforcing PolicyService refund tiers and cutoff rules',
    operationId: 'agentforceCancelOrderByNumber'
  })
  async cancelOrder(
    @Req() req: any,
    @Param('orderNumber') orderNumber: string,
    @Body() body: { confirmation?: boolean; reason?: string }
  ) {
    return this.agentService.cancelOrderForTurn(
      req.agentTurn as AgentTurnIdentity | undefined,
      orderNumber,
      body
    );
  }
}
