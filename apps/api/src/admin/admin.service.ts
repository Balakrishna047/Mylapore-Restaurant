import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PolicyService } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class AdminService {
  constructor(private prisma: PrismaService, private policyService: PolicyService) {}

  async getDashboardMetrics() {
    const orders = await this.prisma.order.findMany({
      include: { items: true },
      orderBy: { createdAt: 'desc' }
    });

    const totalOrders = orders.length;
    const confirmedOrders = orders.filter((o) => ['CONFIRMED', 'ACCEPTED', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY', 'DELIVERED', 'COMPLETED'].includes(o.status));
    const gmv = confirmedOrders.reduce((sum, o) => sum + o.total, 0);

    const activeKitchenQueue = orders.filter((o) =>
      ['CONFIRMED', 'ACCEPTED', 'PREPARING'].includes(o.status)
    );

    const readyForDeliveryQueue = orders.filter((o) =>
      ['READY', 'OUT_FOR_DELIVERY'].includes(o.status)
    );

    const recentOrders = orders.slice(0, 10).map((o) => ({
      id: o.id,
      orderNumber: o.orderNumber,
      customerName: o.guestName,
      customerPhone: o.guestPhone,
      status: o.status,
      total: o.total,
      deliverySlot: o.deliverySlot,
      createdAt: o.createdAt,
      itemsCount: o.items.reduce((acc, i) => acc + i.quantity, 0)
    }));

    const totalCustomers = await this.prisma.user.count({ where: { role: 'CUSTOMER' } });
    const totalMenuItems = await this.prisma.menuItem.count();
    const outOfStockItems = await this.prisma.menuItem.count({ where: { isAvailable: false } });

    return {
      totalRevenue: Number(gmv.toFixed(2)),
      totalOrders,
      activeKitchenCount: activeKitchenQueue.length,
      readyDeliveryCount: readyForDeliveryQueue.length,
      totalCustomers,
      totalMenuItems,
      outOfStockItems,
      recentOrders,
      activeKitchenOrders: activeKitchenQueue.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        status: o.status,
        customerName: o.guestName,
        deliverySlot: o.deliverySlot,
        items: o.items.map((i) => `${i.quantity}x ${i.name} (${i.optionsSummary || 'Standard'})`),
        notes: o.notes,
        createdAt: o.createdAt
      }))
    };
  }

  async toggleDishStock(actorId: string | undefined, itemId: string) {
    const item = await this.prisma.menuItem.findUnique({ where: { id: itemId } });
    if (!item) throw new NotFoundException('Dish not found');

    const updated = await this.prisma.menuItem.update({
      where: { id: itemId },
      data: { isAvailable: !item.isAvailable }
    });

    await this.prisma.auditLog.create({
      data: {
        userId: actorId || null,
        action: updated.isAvailable ? 'RESTOCKED_ITEM' : '86_ITEM_OUT_OF_STOCK',
        entity: 'MenuItem',
        entityId: item.id,
        payload: JSON.stringify({ name: item.name, isAvailable: updated.isAvailable })
      }
    });

    return updated;
  }

  async createMenuItem(actorId: string | undefined, data: {
    name: string;
    description: string;
    categoryId: string;
    basePrice: number;
    image: string;
    spiceLevel?: string;
    dietaryTags?: string[] | string;
    allergens?: string[] | string;
    ingredients?: string[] | string;
    isBlastChilled?: boolean;
    nutritionServing?: string;
    reheatingInstructions?: string;
  }) {
    if (!data.name || !data.categoryId || data.basePrice === undefined || !data.image) {
      throw new BadRequestException('Name, categoryId, basePrice, and image are required');
    }
    const price = Number(data.basePrice);
    if (!Number.isFinite(price) || price <= 0 || price > 10000) {
      throw new BadRequestException('basePrice must be a positive number');
    }

    let slug = data.name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');

    const existingSlug = await this.prisma.menuItem.findUnique({ where: { slug } });
    if (existingSlug) {
      slug = `${slug}-${Math.random().toString(36).substring(2, 6)}`;
    }

    const dietaryTags = Array.isArray(data.dietaryTags)
      ? JSON.stringify(data.dietaryTags)
      : typeof data.dietaryTags === 'string'
      ? data.dietaryTags
      : JSON.stringify(['VEGETARIAN']);

    const allergens = Array.isArray(data.allergens)
      ? JSON.stringify(data.allergens)
      : typeof data.allergens === 'string'
      ? data.allergens
      : JSON.stringify([]);

    const ingredients = Array.isArray(data.ingredients)
      ? JSON.stringify(data.ingredients)
      : typeof data.ingredients === 'string'
      ? data.ingredients
      : JSON.stringify([]);

    const created = await this.prisma.menuItem.create({
      data: {
        slug,
        name: data.name,
        description: data.description || `${data.name} prepared freshly with authentic South Indian ingredients.`,
        categoryId: data.categoryId,
        basePrice: price,
        image: data.image,
        spiceLevel: (data.spiceLevel || 'MEDIUM').toUpperCase(),
        dietaryTags,
        allergens,
        ingredients,
        isBlastChilled: data.isBlastChilled ?? true,
        nutritionServing: data.nutritionServing || '1 serving',
        reheatingInstructions: data.reheatingInstructions || 'Refrigerate at <=40°F (4°C). Reheat thoroughly before consuming.',
        // No rating / review count / order badge: those are only ever shown when backed by real records.
        rating: null,
        reviewCount: 0,
        orderCountBadge: null,
        isAvailable: true
      },
      include: { category: true }
    });

    await this.prisma.auditLog.create({
      data: {
        userId: actorId || null,
        action: 'CREATED_MENU_ITEM',
        entity: 'MenuItem',
        entityId: created.id,
        payload: JSON.stringify({ name: created.name, basePrice: created.basePrice, slug: created.slug })
      }
    });

    return created;
  }

  async updateMenuItem(
    actorId: string | undefined,
    itemId: string,
    data: {
      name?: string;
      description?: string;
      categoryId?: string;
      basePrice?: number;
      image?: string;
      spiceLevel?: string;
      dietaryTags?: string[] | string;
      allergens?: string[] | string;
      ingredients?: string[] | string;
      isBlastChilled?: boolean;
      nutritionServing?: string;
      reheatingInstructions?: string;
      isAvailable?: boolean;
    }
  ) {
    const item = await this.prisma.menuItem.findUnique({ where: { id: itemId } });
    if (!item) throw new NotFoundException('Dish not found');

    const updateData: any = {};
    if (data.name !== undefined) updateData.name = data.name;
    if (data.description !== undefined) updateData.description = data.description;
    if (data.categoryId !== undefined) updateData.categoryId = data.categoryId;
    if (data.basePrice !== undefined) {
      const price = Number(data.basePrice);
      if (!Number.isFinite(price) || price <= 0 || price > 10000) throw new BadRequestException('basePrice must be a positive number');
      updateData.basePrice = price;
    }
    if (data.image !== undefined) updateData.image = data.image;
    if (data.spiceLevel !== undefined) updateData.spiceLevel = data.spiceLevel.toUpperCase();
    if (data.isBlastChilled !== undefined) updateData.isBlastChilled = data.isBlastChilled;
    if (data.nutritionServing !== undefined) updateData.nutritionServing = data.nutritionServing;
    if (data.reheatingInstructions !== undefined) updateData.reheatingInstructions = data.reheatingInstructions;
    if (data.isAvailable !== undefined) updateData.isAvailable = data.isAvailable;

    if (data.dietaryTags !== undefined) {
      updateData.dietaryTags = Array.isArray(data.dietaryTags)
        ? JSON.stringify(data.dietaryTags)
        : data.dietaryTags;
    }
    if (data.allergens !== undefined) {
      updateData.allergens = Array.isArray(data.allergens)
        ? JSON.stringify(data.allergens)
        : data.allergens;
    }
    if (data.ingredients !== undefined) {
      updateData.ingredients = Array.isArray(data.ingredients)
        ? JSON.stringify(data.ingredients)
        : data.ingredients;
    }

    const updated = await this.prisma.menuItem.update({
      where: { id: itemId },
      data: updateData,
      include: { category: true }
    });

    await this.prisma.auditLog.create({
      data: {
        userId: actorId || null,
        action: 'UPDATED_MENU_ITEM',
        entity: 'MenuItem',
        entityId: item.id,
        payload: JSON.stringify({
          previousPrice: item.basePrice,
          newPrice: updated.basePrice,
          name: updated.name,
          updatedFields: Object.keys(updateData)
        })
      }
    });

    return updated;
  }

  async deleteMenuItem(actorId: string | undefined, itemId: string) {
    const item = await this.prisma.menuItem.findUnique({ where: { id: itemId } });
    if (!item) throw new NotFoundException('Dish not found');

    const ordersCount = await this.prisma.orderItem.count({ where: { menuItemId: itemId } });
    if (ordersCount > 0) {
      // Dish is referenced in order history: archive safely
      const archived = await this.prisma.menuItem.update({
        where: { id: itemId },
        data: { isAvailable: false }
      });
      await this.prisma.auditLog.create({
        data: {
          userId: actorId || null,
          action: 'ARCHIVED_MENU_ITEM',
          entity: 'MenuItem',
          entityId: itemId,
          payload: JSON.stringify({ reason: 'Referenced in orders, marked out-of-stock' })
        }
      });
      return { success: true, action: 'ARCHIVED', item: archived, message: 'Dish archived and marked unavailable to preserve customer order history.' };
    }

    await this.prisma.menuItem.delete({ where: { id: itemId } });
    await this.prisma.auditLog.create({
      data: {
        userId: actorId || null,
        action: 'DELETED_MENU_ITEM',
        entity: 'MenuItem',
        entityId: itemId,
        payload: JSON.stringify({ name: item.name })
      }
    });

    return { success: true, action: 'DELETED', message: 'Dish deleted successfully from menu.' };
  }

  private slugify(name: string) {
    return name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  }

  async createCategory(actorId: string | undefined, data: { name: string; icon: string; description?: string; displayOrder?: number; slug?: string }) {
    if (!data?.name || !data?.icon) throw new BadRequestException('name and icon are required');
    const created = await this.prisma.menuCategory.create({
      data: {
        name: data.name.trim(),
        slug: this.slugify(data.slug || data.name),
        icon: data.icon,
        description: data.description || null,
        displayOrder: Number.isFinite(Number(data.displayOrder)) ? Number(data.displayOrder) : 0
      }
    });
    await this.prisma.auditLog.create({ data: { userId: actorId || null, action: 'CREATED_MENU_CATEGORY', entity: 'MenuCategory', entityId: created.id, payload: JSON.stringify({ name: created.name }) } });
    return created;
  }

  async updateCategory(actorId: string | undefined, id: string, data: { name?: string; icon?: string; description?: string; displayOrder?: number }) {
    const existing = await this.prisma.menuCategory.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Category not found');
    const upd: any = {};
    if (data.name !== undefined) upd.name = data.name.trim();
    if (data.icon !== undefined) upd.icon = data.icon;
    if (data.description !== undefined) upd.description = data.description;
    if (data.displayOrder !== undefined) upd.displayOrder = Number(data.displayOrder) || 0;
    const updated = await this.prisma.menuCategory.update({ where: { id }, data: upd });
    await this.prisma.auditLog.create({ data: { userId: actorId || null, action: 'UPDATED_MENU_CATEGORY', entity: 'MenuCategory', entityId: id, payload: JSON.stringify({ updatedFields: Object.keys(upd) }) } });
    return updated;
  }

  async listPolicies() {
    return this.policyService.listAll();
  }

  async setPolicy(actorId: string | undefined, key: string, value: string) {
    if (typeof value !== 'string' || !value.trim() || value.length > 2000) {
      throw new BadRequestException('value must be a non-empty string up to 2000 characters');
    }
    if (key.startsWith('refund.percent.')) {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0 || n > 100) throw new BadRequestException('Refund percentage must be between 0 and 100');
    }
    try {
      const row = await this.policyService.set(key, value.trim(), actorId);
      await this.prisma.auditLog.create({ data: { userId: actorId || null, action: 'UPDATED_POLICY', entity: 'PolicySetting', entityId: key, payload: JSON.stringify({ key }) } });
      return row;
    } catch (e: any) {
      throw new BadRequestException(e.message);
    }
  }

  async getAuditLogs() {
    return this.prisma.auditLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50
    });
  }
}
