import { Controller, Post, Get, Body, Param, Headers, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiHeader, ApiSecurity, ApiQuery } from '@nestjs/swagger';
import { AgentService } from './agent.service';
import { AgentforceApiKeyGuard } from '../common/agentforce-api-key.guard';
import { AgentTurnTokenGuard, RequiresTurnToken } from '../common/agent-turn-token.guard';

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
}
