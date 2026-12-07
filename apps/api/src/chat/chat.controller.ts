import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  Headers,
  UseGuards,
  Query,
  BadRequestException
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiHeader, ApiBearerAuth } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsString, IsNotEmpty, IsOptional } from 'class-validator';
import { ChatService } from './chat.service';
import { SessionLockGuard } from './session-lock.guard';
import { OptionalJwtAuthGuard } from '../common/jwt-auth.guard';
import { CurrentUser } from '../common/current-user.decorator';

export class CreateSessionDto {
  @IsString()
  @IsOptional()
  sessionToken?: string;

  @IsString()
  @IsOptional()
  outletId?: string;

  @IsString()
  @IsOptional()
  cartToken?: string;
}

export class ExecuteTurnDto {
  @IsString()
  @IsNotEmpty()
  message!: string;

  @IsString()
  @IsOptional()
  turnToken?: string;
}

@ApiTags('Chat BFF')
@Controller('chat')
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  @Post('session')
  @UseGuards(OptionalJwtAuthGuard)
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Initialize or resume a guest or authenticated customer chat session',
    operationId: 'chatCreateSession'
  })
  @ApiResponse({ status: 200, description: 'Session created or resumed with greeting' })
  async createSession(
    @Body() body: CreateSessionDto,
    @CurrentUser() user?: { id: string; email?: string; name?: string } | null,
    @Headers('x-session-token') cartSessionToken?: string
  ) {
    return this.chatService.createOrResumeSession(body?.sessionToken, body?.outletId, user, body?.cartToken || cartSessionToken);
  }

  @Post('turn')
  @UseGuards(SessionLockGuard)
  @Throttle({ default: { limit: 25, ttl: 60000 } })
  @ApiOperation({
    summary: 'Execute a conversational turn with Agentforce & Grounded Backend',
    operationId: 'chatExecuteTurn'
  })
  @ApiHeader({
    name: 'x-chat-session-token',
    required: true,
    description: 'Active session token'
  })
  @ApiResponse({ status: 200, description: 'Agent turn completed with verified display blocks' })
  @ApiResponse({ status: 423, description: 'Session is currently processing another turn' })
  async executeTurn(
    @Headers('x-chat-session-token') sessionToken: string,
    @Body() body: ExecuteTurnDto
  ) {
    if (!sessionToken) {
      throw new BadRequestException('Header x-chat-session-token is required');
    }
    return this.chatService.executeTurn(sessionToken, body.message);
  }

  @Get('display/:turnId')
  @ApiOperation({
    summary: 'Retrieve verified immutable display blocks for a specific turn',
    operationId: 'chatGetDisplayBlocks'
  })
  @ApiResponse({ status: 200, description: 'Display blocks array' })
  @ApiHeader({ name: 'x-chat-session-token', required: true, description: 'Session that owns the turn' })
  async getDisplayBlocks(
    @Param('turnId') turnId: string,
    @Headers('x-chat-session-token') sessionToken?: string
  ) {
    if (!sessionToken) throw new BadRequestException('Header x-chat-session-token is required');
    return this.chatService.getDisplayBlocksByTurn(turnId, sessionToken);
  }

  @Get('simple-menu/categories')
  @ApiOperation({
    summary: 'Direct simple menu category retrieval',
    operationId: 'chatGetSimpleMenuCategories'
  })
  @ApiResponse({ status: 200, description: 'Categories list' })
  async getSimpleMenuCategories() {
    return this.chatService.getSimpleMenuCategories();
  }

  @Get('simple-menu/items')
  @ApiOperation({
    summary: 'Direct simple menu item retrieval with filters',
    operationId: 'chatGetSimpleMenuItems'
  })
  @ApiResponse({ status: 200, description: 'Menu items list' })
  async getSimpleMenuItems(
    @Query('categorySlug') categorySlug?: string,
    @Query('query') query?: string
  ) {
    return this.chatService.getSimpleMenuItems(categorySlug, query);
  }

  @Post('executive/connect')
  @Throttle({ default: { limit: 8, ttl: 60000 } })
  @ApiOperation({
    summary: 'Connect an active chat session to a live customer executive via Salesforce Enhanced Chat (MIAW)',
    operationId: 'chatConnectExecutive'
  })
  @ApiHeader({ name: 'x-chat-session-token', required: true, description: 'Active session token' })
  async connectExecutive(
    @Headers('x-chat-session-token') sessionToken: string,
    @Body() body?: { reason?: string; caseNumber?: string }
  ) {
    if (!sessionToken) throw new BadRequestException('Header x-chat-session-token is required');
    return this.chatService.connectExecutive(sessionToken, body);
  }

  @Post('executive/message')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @ApiOperation({
    summary: 'Send a customer message to the active Salesforce Enhanced Chat executive session',
    operationId: 'chatSendExecutiveMessage'
  })
  @ApiHeader({ name: 'x-chat-session-token', required: true, description: 'Active session token' })
  async sendExecutiveMessage(
    @Headers('x-chat-session-token') sessionToken: string,
    @Body() body: ExecuteTurnDto
  ) {
    if (!sessionToken) throw new BadRequestException('Header x-chat-session-token is required');
    return this.chatService.sendExecutiveMessage(sessionToken, body.message);
  }

  @Get('executive/messages')
  @Throttle({ default: { limit: 45, ttl: 60000 } })
  @ApiOperation({
    summary: 'Poll live replies from the Salesforce Service Console customer executive',
    operationId: 'chatGetExecutiveMessages'
  })
  @ApiHeader({ name: 'x-chat-session-token', required: true, description: 'Active session token' })
  async getExecutiveMessages(
    @Headers('x-chat-session-token') sessionToken: string,
    @Query('after') after?: string
  ) {
    if (!sessionToken) throw new BadRequestException('Header x-chat-session-token is required');
    const afterTs = after ? Number(after) || 0 : 0;
    return this.chatService.getExecutiveMessages(sessionToken, afterTs);
  }

  @Post('executive/disconnect')
  @ApiOperation({
    summary: 'Close the active Salesforce Enhanced Chat executive session and return to AI Concierge',
    operationId: 'chatDisconnectExecutive'
  })
  @ApiHeader({ name: 'x-chat-session-token', required: true, description: 'Active session token' })
  async disconnectExecutive(@Headers('x-chat-session-token') sessionToken: string) {
    if (!sessionToken) throw new BadRequestException('Header x-chat-session-token is required');
    return this.chatService.disconnectExecutive(sessionToken);
  }
}
