import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export interface CategoryButton {
  id: string;
  name: string;
  slug: string;
  icon: string;
  itemCount: number;
  actionPayload: {
    type: 'FILTER_CATEGORY';
    categorySlug: string;
    categoryName: string;
  };
}

export interface MenuItemCardData {
  id: string;
  slug: string;
  name: string;
  description: string;
  imageUrl: string;
  priceFormatted: string;
  priceMinor: number;
  currency: string;
  categoryName: string;
  dietaryTags: string[];
  spiceLevel: string;
  isBlastChilled: boolean;
  orderCountBadge?: string;
  actionPayload: {
    type: 'VIEW_ITEM_DETAIL';
    itemId: string;
    itemSlug: string;
  };
}

export interface MenuItemDetailData {
  id: string;
  slug: string;
  name: string;
  description: string;
  imageUrl: string;
  priceFormatted: string;
  priceMinor: number;
  currency: string;
  categoryName: string;
  dietaryTags: string[];
  spiceLevel: string;
  allergens: string[];
  /** false = allergens not reviewed (an empty list never means allergen-free). */
  allergensReviewed: boolean;
  ingredients: string[];
  nutritionServing: string;
  reheatingInstructions: string;
  isBlastChilled: boolean;
}

@Injectable()
export class DisplayBlockService {
  private static readonly VERSION_TTL_MS = 60_000;
  private versionCache: { value: string; expiresAt: number } | null = null;

  constructor(private prisma: PrismaService) {}

  formatPrice(basePrice: number): { priceFormatted: string; priceMinor: number } {
    const priceMinor = Math.round(basePrice * 100);
    const priceFormatted = `$${(priceMinor / 100).toFixed(2)}`;
    return { priceFormatted, priceMinor };
  }

  parseArrayString(value?: string | null): string[] {
    if (!value) return [];
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [value];
    } catch {
      return value.split(',').map((s) => s.trim()).filter(Boolean);
    }
  }

  buildCategoryButtonsBlock(categories: any[]): { type: string; payload: { categories: CategoryButton[] } } {
    const buttons: CategoryButton[] = categories.map((cat) => ({
      id: cat.id,
      name: cat.name,
      slug: cat.slug,
      icon: cat.icon || '🍛',
      itemCount: cat._count?.menuItems ?? cat.menuItems?.length ?? 0,
      actionPayload: {
        type: 'FILTER_CATEGORY',
        categorySlug: cat.slug,
        categoryName: cat.name
      }
    }));

    return {
      type: 'category_buttons',
      payload: { categories: buttons }
    };
  }

  buildMenuItemListBlock(items: any[]): { type: string; payload: { items: MenuItemCardData[]; count: number } } {
    const cardItems: MenuItemCardData[] = items.map((item) => {
      const { priceFormatted, priceMinor } = this.formatPrice(item.basePrice);
      return {
        id: item.id,
        slug: item.slug,
        name: item.name,
        description: item.description,
        imageUrl: item.image,
        priceFormatted,
        priceMinor,
        currency: 'USD',
        categoryName: item.category?.name || 'Mylapore Specials',
        dietaryTags: this.parseArrayString(item.dietaryTags),
        spiceLevel: item.spiceLevel || 'MEDIUM',
        isBlastChilled: item.isBlastChilled ?? true,
        orderCountBadge: item.orderCountBadge || undefined,
        actionPayload: {
          type: 'VIEW_ITEM_DETAIL',
          itemId: item.id,
          itemSlug: item.slug
        }
      };
    });

    return {
      type: 'menu_item_list',
      payload: {
        items: cardItems,
        count: cardItems.length
      }
    };
  }

  buildMenuItemDetailBlock(item: any): { type: string; payload: MenuItemDetailData } {
    const { priceFormatted, priceMinor } = this.formatPrice(item.basePrice);
    return {
      type: 'menu_item_detail',
      payload: {
        id: item.id,
        slug: item.slug,
        name: item.name,
        description: item.description,
        imageUrl: item.image,
        priceFormatted,
        priceMinor,
        currency: 'USD',
        categoryName: item.category?.name || 'Mylapore Specials',
        dietaryTags: this.parseArrayString(item.dietaryTags),
        spiceLevel: item.spiceLevel || 'MEDIUM',
        allergens: this.parseArrayString(item.allergens),
        allergensReviewed: this.parseArrayString(item.allergens).length > 0,
        ingredients: this.parseArrayString(item.ingredients),
        nutritionServing: item.nutritionServing || '1 serving',
        reheatingInstructions:
          item.reheatingInstructions ||
          'Refrigerate at <=40°F (4°C). Reheat thoroughly to 165°F before consuming.',
        isBlastChilled: item.isBlastChilled ?? true
      }
    };
  }

  private async resolveCatalogVersion(explicitVersion?: string): Promise<string> {
    if (explicitVersion && explicitVersion.trim()) {
      return explicitVersion.trim();
    }
    const now = Date.now();
    if (this.versionCache && now < this.versionCache.expiresAt) {
      return this.versionCache.value;
    }
    try {
      const latest = await this.prisma?.menuItem?.findFirst?.({
        where: { isAvailable: true },
        orderBy: { updatedAt: 'desc' },
        select: { updatedAt: true }
      });
      if (latest?.updatedAt) {
        const iso = new Date(latest.updatedAt).toISOString();
        if (iso.length >= 10) {
          const version = `live-${iso.slice(0, 10)}`;
          this.versionCache = { value: version, expiresAt: now + DisplayBlockService.VERSION_TTL_MS };
          return version;
        }
      }
    } catch {
      // Minimal test mocks may omit menuItem.findFirst; fall back cleanly.
    }
    return 'UNVERSIONED';
  }

  async persistDisplayBlocks(
    sessionId: string,
    turnId: string,
    requestId: string,
    blocks: Array<{ type: string; payload: any }>,
    catalogVersion?: string
  ) {
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours TTL
    const resolvedVersion = blocks.length > 0 ? await this.resolveCatalogVersion(catalogVersion) : 'UNVERSIONED';

    const createdBlocks = [];
    for (const block of blocks) {
      const record = await this.prisma.chatDisplayBlock.create({
        data: {
          sessionId,
          turnId,
          requestId,
          catalogVersion: resolvedVersion,
          type: block.type,
          payload: JSON.stringify(block.payload),
          expiresAt
        }
      });
      createdBlocks.push({
        id: record.id,
        turnId: record.turnId,
        requestId: record.requestId,
        catalogVersion: record.catalogVersion,
        type: record.type,
        payload: block.payload,
        createdAt: record.createdAt,
        expiresAt: record.expiresAt
      });
    }

    return createdBlocks;
  }
}
