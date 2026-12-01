/**
 * One-time production import of the menu catalog.
 *
 *   node dist/prisma/import-menu.js [--file path.json] [--dry-run] [--overwrite] [--clear-unbacked-marketing] [--yes]
 *
 * - Source: apps/api/data/menu.catalog.json (review/edit it first). After this import the admin UI
 *   (/admin/menu/*, /admin/policies/*) is the source of truth; do not re-run with --overwrite casually.
 * - Safe by default: only CREATES missing categories (by slug), dishes (by slug), the restaurant record
 *   (if none exists) and policy keys (if absent). Existing rows are left untouched unless --overwrite.
 * - Never deletes anything and never touches users, orders, carts or coupons.
 * - --clear-unbacked-marketing resets rating/reviewCount/orderCountBadge on existing dishes, because the
 *   old seed invented them and no review/order-count records back them.
 * - In production the run must be confirmed with --yes.
 */
import { PrismaClient } from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';

const prisma = new PrismaClient();

function flag(name: string): boolean {
  return process.argv.includes(name);
}
function option(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const dryRun = flag('--dry-run');
  const overwrite = flag('--overwrite');
  const clearMarketing = flag('--clear-unbacked-marketing');
  if (process.env.NODE_ENV === 'production' && !flag('--yes') && !dryRun) {
    throw new Error('Refusing to write to production without --yes (use --dry-run to preview).');
  }

  const file = path.resolve(option('--file') || path.join(__dirname, '../../data/menu.catalog.json'));
  const catalog = JSON.parse(fs.readFileSync(file, 'utf8'));
  console.log(`${dryRun ? '[DRY RUN] ' : ''}Importing ${file}`);

  const counts = { categories: 0, items: 0, updated: 0, policies: 0, restaurant: 0, cleared: 0 };

  // Restaurant record
  if (catalog.restaurant && (await prisma.restaurant.count()) === 0) {
    counts.restaurant = 1;
    if (!dryRun) await prisma.restaurant.create({ data: catalog.restaurant });
  }

  // Policies (only keys that are not set yet)
  for (const [key, value] of Object.entries<string>(catalog.policies || {})) {
    const existing = await prisma.policySetting.findUnique({ where: { key } });
    if (!existing) {
      counts.policies++;
      if (!dryRun) await prisma.policySetting.create({ data: { key, value: String(value), updatedBy: 'import-menu' } });
    }
  }

  // Categories
  const catIds = new Map<string, string>();
  for (const c of catalog.categories as any[]) {
    const existing = await prisma.menuCategory.findUnique({ where: { slug: c.slug } });
    if (existing) {
      catIds.set(c.slug, existing.id);
      if (overwrite && !dryRun) await prisma.menuCategory.update({ where: { slug: c.slug }, data: c });
      continue;
    }
    counts.categories++;
    if (dryRun) {
      catIds.set(c.slug, `dry-${c.slug}`);
    } else {
      catIds.set(c.slug, (await prisma.menuCategory.create({ data: c })).id);
    }
  }

  // Dishes
  for (const it of catalog.items as any[]) {
    const { variants, categorySlug, ...rest } = it;
    const categoryId = catIds.get(categorySlug);
    if (!categoryId) throw new Error(`Dish ${it.slug}: unknown categorySlug ${categorySlug}`);
    if (!(Number(rest.basePrice) > 0)) throw new Error(`Dish ${it.slug}: basePrice must be positive`);

    const data = {
      ...rest,
      categoryId,
      dietaryTags: JSON.stringify(rest.dietaryTags || []),
      // An empty list means "allergens not reviewed" - it is stored as-is and never presented as allergen-free.
      allergens: JSON.stringify(rest.allergens || []),
      ingredients: JSON.stringify(rest.ingredients || [])
    };

    const existing = await prisma.menuItem.findUnique({ where: { slug: it.slug } });
    if (!existing) {
      counts.items++;
      if (!dryRun) await prisma.menuItem.create({ data: { ...data, variants: { create: variants || [] } } });
    } else if (overwrite) {
      counts.updated++;
      if (!dryRun) await prisma.menuItem.update({ where: { slug: it.slug }, data });
    }
  }

  if (clearMarketing) {
    counts.cleared = await prisma.menuItem.count({
      where: { OR: [{ rating: { not: null } }, { reviewCount: { gt: 0 } }, { orderCountBadge: { not: null } }] }
    });
    if (!dryRun) {
      await prisma.menuItem.updateMany({ data: { rating: null, reviewCount: 0, orderCountBadge: null } });
    }
  }

  console.log(`${dryRun ? '[DRY RUN] would apply' : 'Applied'}:`, counts);
}

main()
  .catch((e) => {
    console.error('Import failed:', e.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
