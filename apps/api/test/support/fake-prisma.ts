/**
 * Minimal in-memory stand-in for PrismaService, used by the e2e tests (no database needed).
 * It implements only what the application code under test uses: CRUD, simple `where` operators,
 * nested creates for order/cart, and the relation `include`s the services request.
 */
import { randomUUID } from 'crypto';

type Row = Record<string, any>;

const DEFAULTS: Record<string, () => Row> = {
  order: () => ({ status: 'PENDING_PAYMENT', orderType: 'DELIVERY', discount: 0, tax: 0, deliveryFee: 0, tip: 0, paymentStatus: 'REQUIRES_PAYMENT_METHOD' }),
  payment: () => ({ status: 'SUCCEEDED', paymentMethod: 'CARD', currency: 'USD' }),
  refund: () => ({ status: 'SUCCEEDED', stripeRefundId: null, paymentId: null }),
  user: () => ({ role: 'CUSTOMER', phone: null }),
  cart: () => ({ userId: null, sessionToken: null }),
  cartItem: () => ({ quantity: 1, variantId: null, spiceLevel: null, specialInstructions: null }),
  chatSession: () => ({ status: 'ACTIVE', outletId: 'outlet-mylapore-001', userId: null, cartToken: null, lockedUntil: null, agentSessionId: null, agentSequence: 0, agentSessionStartedAt: null }),
  chatTurn: () => ({ status: 'COMPLETED', agentText: null }),
  chatDisplayBlock: () => ({ catalogVersion: 'v1.0.0-pilot' }),
  supportTicket: () => ({ priority: 'NORMAL', status: 'OPEN', salesforceCaseId: null, orderId: null, customerPhone: null, sentiment: null }),
  menuItem: () => ({ isAvailable: true, isBlastChilled: true, spiceLevel: 'MEDIUM', rating: null, reviewCount: 0, orderCountBadge: null }),
  integrationEvent: () => ({ status: 'PENDING', retryCount: 0, maxRetries: 5, nextRetryAt: new Date() }),
  restaurant: () => ({ minimumOrder: 15, deliveryFee: 4.99, freeDeliveryThreshold: 45, taxRate: 0.0825, isAcceptingOrders: true }),
  coupon: () => ({ isActive: true, usageCount: 0 })
};

// relation name -> { model, local key on this row, foreign key on the other row, many? }
const RELATIONS: Record<string, Record<string, { model: string; fk: string; kind: 'one' | 'many'; localKey?: string }>> = {
  order: {
    items: { model: 'orderItem', fk: 'orderId', kind: 'many' },
    history: { model: 'orderStatusHistory', fk: 'orderId', kind: 'many' },
    payments: { model: 'payment', fk: 'orderId', kind: 'many' },
    refunds: { model: 'refund', fk: 'orderId', kind: 'many' },
    user: { model: 'user', fk: 'id', kind: 'one', localKey: 'userId' }
  },
  orderItem: { menuItem: { model: 'menuItem', fk: 'id', kind: 'one', localKey: 'menuItemId' } },
  payment: {
    order: { model: 'order', fk: 'id', kind: 'one', localKey: 'orderId' },
    refunds: { model: 'refund', fk: 'paymentId', kind: 'many' }
  },
  refund: {
    payment: { model: 'payment', fk: 'id', kind: 'one', localKey: 'paymentId' },
    order: { model: 'order', fk: 'id', kind: 'one', localKey: 'orderId' }
  },
  cart: { items: { model: 'cartItem', fk: 'cartId', kind: 'many' } },
  cartItem: {
    cart: { model: 'cart', fk: 'id', kind: 'one', localKey: 'cartId' },
    menuItem: { model: 'menuItem', fk: 'id', kind: 'one', localKey: 'menuItemId' }
  },
  menuItem: {
    category: { model: 'menuCategory', fk: 'id', kind: 'one', localKey: 'categoryId' },
    variants: { model: 'menuItemVariant', fk: 'menuItemId', kind: 'many' }
  },
  menuCategory: { menuItems: { model: 'menuItem', fk: 'categoryId', kind: 'many' } },
  chatSession: {
    turns: { model: 'chatTurn', fk: 'sessionId', kind: 'many' },
    user: { model: 'user', fk: 'id', kind: 'one', localKey: 'userId' }
  },
  chatTurn: { session: { model: 'chatSession', fk: 'id', kind: 'one', localKey: 'sessionId' } }
};

const MODELS = [
  'user', 'customerAddress', 'restaurant', 'menuCategory', 'menuItem', 'menuItemVariant', 'cart', 'cartItem', 'order', 'orderItem',
  'orderStatusHistory', 'payment', 'refund', 'coupon', 'supportTicket', 'auditLog', 'idempotencyRecord', 'integrationEvent',
  'chatSession', 'chatTurn', 'chatDisplayBlock', 'policySetting'
];

export function createFakePrisma() {
  const tables: Record<string, Row[]> = {};
  MODELS.forEach((m) => (tables[m] = []));

  function matchesOp(value: any, cond: any): boolean {
    if (cond === null) return value === null || value === undefined;
    if (cond instanceof Date || typeof cond !== 'object') return value === cond || (value instanceof Date && cond instanceof Date && value.getTime() === cond.getTime());
    if ('equals' in cond && !(matchesOp(value, cond.equals))) return false;
    if ('in' in cond && !cond.in.includes(value)) return false;
    if ('not' in cond && matchesOp(value, cond.not)) return false;
    if ('lt' in cond && !(value != null && value < cond.lt)) return false;
    if ('lte' in cond && !(value != null && value <= cond.lte)) return false;
    if ('gt' in cond && !(value != null && value > cond.gt)) return false;
    if ('gte' in cond && !(value != null && value >= cond.gte)) return false;
    if ('startsWith' in cond && !String(value ?? '').startsWith(String(cond.startsWith))) return false;
    if ('contains' in cond) {
      const a = String(value ?? '');
      const b = String(cond.contains);
      if (cond.mode === 'insensitive' ? !a.toLowerCase().includes(b.toLowerCase()) : !a.includes(b)) return false;
    }
    return true;
  }

  function matches(model: string, row: Row, where: Row = {}): boolean {
    return Object.entries(where).every(([key, cond]) => {
      if (key === 'OR') return (cond as Row[]).some((w) => matches(model, row, w));
      if (key === 'AND') return (cond as Row[]).every((w) => matches(model, row, w));
      if (key === 'NOT') return !matches(model, row, cond as Row);
      const rel = RELATIONS[model]?.[key];
      if (rel && cond && typeof cond === 'object') {
        const related = tables[rel.model].filter((r) => r[rel.fk] === row[rel.localKey || 'id']);
        return related.some((r) => matches(rel.model, r, cond as Row));
      }
      return matchesOp(row[key], cond);
    });
  }

  function withIncludes(model: string, row: Row | null, include?: Row): Row | null {
    if (!row) return null;
    const out: Row = { ...row };
    if (!include) return out;
    for (const [name, spec] of Object.entries(include)) {
      if (!spec) continue;
      if (name === '_count') {
        const counts: Row = {};
        for (const relName of Object.keys((spec as Row).select || {})) {
          const r = RELATIONS[model]?.[relName];
          counts[relName] = r ? tables[r.model].filter((x) => x[r.fk] === row[r.localKey || 'id']).length : 0;
        }
        out._count = counts;
        continue;
      }
      const rel = RELATIONS[model]?.[name];
      if (!rel) continue;
      const nested = typeof spec === 'object' ? (spec as Row).include : undefined;
      let related = tables[rel.model].filter((r) => r[rel.fk] === row[rel.localKey || 'id']);
      if (typeof spec === 'object' && (spec as Row).orderBy) related = sortRows(related, (spec as Row).orderBy);
      const shaped = related.map((r) => withIncludes(rel.model, r, nested) as Row);
      out[name] = rel.kind === 'many' ? shaped : shaped[0] ?? null;
    }
    return out;
  }

  function sortRows(rows: Row[], orderBy: any): Row[] {
    const specs = Array.isArray(orderBy) ? orderBy : [orderBy];
    return [...rows].sort((a, b) => {
      for (const spec of specs) {
        const [k, dir] = Object.entries(spec)[0] as [string, string];
        if (a[k] < b[k]) return dir === 'desc' ? 1 : -1;
        if (a[k] > b[k]) return dir === 'desc' ? -1 : 1;
      }
      return 0;
    });
  }

  function applyUpdate(row: Row, data: Row) {
    for (const [k, v] of Object.entries(data)) {
      if (v && typeof v === 'object' && !(v instanceof Date) && 'increment' in (v as Row)) row[k] = (row[k] || 0) + (v as Row).increment;
      else row[k] = v;
    }
    row.updatedAt = new Date();
  }

  function build(model: string): any {
    const insert = (data: Row): Row => {
      const { items, history, variants, ...scalar } = data;
      const row: Row = { id: randomUUID(), createdAt: new Date(), updatedAt: new Date(), ...(DEFAULTS[model]?.() || {}), ...scalar };
      if (model === 'order') {
        for (const f of ['guestName', 'guestEmail', 'guestPhone', 'userId', 'stripePaymentIntentId', 'notes', 'deliveryAddressText']) if (row[f] === undefined) row[f] = null;
      }
      // unique constraints used by the app
      const uniq: Record<string, string[]> = { user: ['email'], order: ['orderNumber'], payment: ['stripePaymentIntentId'], cart: ['sessionToken'], chatSession: ['sessionToken'], menuItem: ['slug'], menuCategory: ['slug', 'name'], idempotencyRecord: ['key'] };
      for (const f of uniq[model] || []) {
        if (row[f] != null && tables[model].some((r) => r[f] === row[f])) {
          throw Object.assign(new Error(`Unique constraint failed on ${model}.${f}`), { code: 'P2002' });
        }
      }
      tables[model].push(row);
      const nest = (relName: string, val: any) => {
        const rel = RELATIONS[model][relName];
        const list = Array.isArray(val.create) ? val.create : [val.create];
        list.forEach((d: Row) => client[rel.model].create({ data: { ...d, [rel.fk]: row.id } }));
      };
      if (items?.create) nest('items', items);
      if (history?.create) nest('history', history);
      if (variants?.create) {
        const list = Array.isArray(variants.create) ? variants.create : [variants.create];
        list.forEach((d: Row) => client.menuItemVariant.create({ data: { ...d, menuItemId: row.id } }));
      }
      return row;
    };

    return {
      create: async ({ data, include }: Row) => withIncludes(model, insert(data), include),
      findUnique: async ({ where, include }: Row) => withIncludes(model, tables[model].find((r) => matches(model, r, where)) || null, include),
      findFirst: async ({ where, include, orderBy }: Row = {}) => {
        let rows = tables[model].filter((r) => matches(model, r, where));
        if (orderBy) rows = sortRows(rows, orderBy);
        return withIncludes(model, rows[0] || null, include);
      },
      findMany: async ({ where, include, orderBy, take }: Row = {}) => {
        let rows = tables[model].filter((r) => matches(model, r, where));
        if (orderBy) rows = sortRows(rows, orderBy);
        if (take) rows = rows.slice(0, take);
        return rows.map((r) => withIncludes(model, r, include));
      },
      count: async ({ where }: Row = {}) => tables[model].filter((r) => matches(model, r, where)).length,
      update: async ({ where, data, include }: Row) => {
        const row = tables[model].find((r) => matches(model, r, where));
        if (!row) throw Object.assign(new Error(`${model} not found`), { code: 'P2025' });
        applyUpdate(row, data);
        return withIncludes(model, row, include);
      },
      updateMany: async ({ where, data }: Row) => {
        const rows = tables[model].filter((r) => matches(model, r, where));
        rows.forEach((r) => applyUpdate(r, data));
        return { count: rows.length };
      },
      upsert: async ({ where, create, update }: Row) => {
        const row = tables[model].find((r) => matches(model, r, where));
        if (row) {
          applyUpdate(row, update);
          return { ...row };
        }
        return { ...insert(create) };
      },
      delete: async ({ where }: Row) => {
        const i = tables[model].findIndex((r) => matches(model, r, where));
        if (i < 0) throw Object.assign(new Error('not found'), { code: 'P2025' });
        return tables[model].splice(i, 1)[0];
      },
      deleteMany: async ({ where }: Row = {}) => {
        const keep = tables[model].filter((r) => !matches(model, r, where));
        const count = tables[model].length - keep.length;
        tables[model] = keep;
        return { count };
      }
    };
  }

  const client: Record<string, any> = {};
  MODELS.forEach((m) => (client[m] = build(m)));
  client.$transaction = async (arg: any) => (typeof arg === 'function' ? arg(client) : Promise.all(arg));
  client.$connect = async () => undefined;
  client.$disconnect = async () => undefined;
  client.onModuleInit = async () => undefined;
  client.onModuleDestroy = async () => undefined;
  client.__tables = tables;
  return client;
}
