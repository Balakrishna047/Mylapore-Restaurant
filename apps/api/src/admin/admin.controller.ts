import { Controller, Get, Post, Patch, Put, Delete, Param, Body, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { AdminService } from './admin.service';
import { JwtAuthGuard } from '../common/jwt-auth.guard';
import { RolesGuard } from '../common/roles.guard';
import { Roles } from '../common/roles.decorator';
import { CurrentUser } from '../common/current-user.decorator';

@ApiTags('Admin Operations & KDS')
@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('SUPER_ADMIN', 'RESTAURANT_ADMIN', 'KITCHEN_MANAGER')
@ApiBearerAuth()
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Get('dashboard')
  @ApiOperation({ summary: 'Get kitchen queue, order volume, revenue & KDS tickets' })
  async getDashboard() {
    return this.adminService.getDashboardMetrics();
  }

  @Patch('inventory/:itemId/toggle')
  @ApiOperation({ summary: 'Toggle dish 86 (out-of-stock) or restock' })
  async toggleStock(@CurrentUser('id') actorId: string, @Param('itemId') itemId: string) {
    return this.adminService.toggleDishStock(actorId, itemId);
  }

  @Post('menu/items')
  @Roles('SUPER_ADMIN', 'RESTAURANT_ADMIN', 'KITCHEN_MANAGER')
  @ApiOperation({ summary: 'Create a new menu dish item with pricing, image, and dietary tags' })
  async createMenuItem(@CurrentUser('id') actorId: string, @Body() body: any) {
    return this.adminService.createMenuItem(actorId, body);
  }

  @Patch('menu/items/:id')
  @Roles('SUPER_ADMIN', 'RESTAURANT_ADMIN', 'KITCHEN_MANAGER')
  @ApiOperation({ summary: 'Update dish price, image, name, dietary tags, spice level, or details' })
  async updateMenuItem(@CurrentUser('id') actorId: string, @Param('id') id: string, @Body() body: any) {
    return this.adminService.updateMenuItem(actorId, id, body);
  }

  @Delete('menu/items/:id')
  @Roles('SUPER_ADMIN', 'RESTAURANT_ADMIN')
  @ApiOperation({ summary: 'Delete or archive a menu dish item' })
  async deleteMenuItem(@CurrentUser('id') actorId: string, @Param('id') id: string) {
    return this.adminService.deleteMenuItem(actorId, id);
  }

  @Post('menu/categories')
  @Roles('SUPER_ADMIN', 'RESTAURANT_ADMIN')
  @ApiOperation({ summary: 'Create a menu category' })
  async createCategory(@CurrentUser('id') actorId: string, @Body() body: any) {
    return this.adminService.createCategory(actorId, body);
  }

  @Patch('menu/categories/:id')
  @Roles('SUPER_ADMIN', 'RESTAURANT_ADMIN')
  @ApiOperation({ summary: 'Update a menu category' })
  async updateCategory(@CurrentUser('id') actorId: string, @Param('id') id: string, @Body() body: any) {
    return this.adminService.updateCategory(actorId, id, body);
  }

  @Get('policies')
  @Roles('SUPER_ADMIN', 'RESTAURANT_ADMIN')
  @ApiOperation({ summary: 'List policy settings shared by chat, UI and agent prompts' })
  async listPolicies() {
    return this.adminService.listPolicies();
  }

  @Put('policies/:key')
  @Roles('SUPER_ADMIN', 'RESTAURANT_ADMIN')
  @ApiOperation({ summary: 'Set one policy value (refund tiers, delivery, freshness, reheating, catering...)' })
  async setPolicy(@CurrentUser('id') actorId: string, @Param('key') key: string, @Body('value') value: string) {
    return this.adminService.setPolicy(actorId, key, value);
  }

  @Get('audit-logs')
  @Roles('SUPER_ADMIN')
  @ApiOperation({ summary: 'View immutable system audit logs' })
  async getAuditLogs() {
    return this.adminService.getAuditLogs();
  }
}
