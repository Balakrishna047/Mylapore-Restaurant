import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/** Policy keys. Text keys hold customer-facing copy; numeric keys drive refund logic. */
export const POLICY_KEYS = {
  refundBeforeKitchen: 'refund.percent.beforeKitchen', // PENDING_PAYMENT / PAID / CONFIRMED
  refundAccepted: 'refund.percent.accepted', // ACCEPTED
  refundExtra: 'policy.refund.extra', // optional extra text (damaged items etc.)
  freshness: 'policy.freshness',
  reheating: 'policy.reheating',
  delivery: 'policy.delivery',
  catering: 'policy.catering',
  allergen: 'policy.allergen'
} as const;

export const TEXT_POLICY_KEYS: string[] = [
  POLICY_KEYS.refundExtra,
  POLICY_KEYS.freshness,
  POLICY_KEYS.reheating,
  POLICY_KEYS.delivery,
  POLICY_KEYS.catering,
  POLICY_KEYS.allergen
];

export interface RefundTiers {
  beforeKitchen: number; // percent 0-100
  accepted: number;
}

/**
 * One source of truth for policy values used by chat answers, the cancellation engine and the agent
 * gateway. Values live in the PolicySetting table (admin editable). A missing text value means
 * "not configured": callers must say so instead of inventing an answer.
 * The refund percentages fall back to the business rule that has always been enforced (100 / 50).
 */
@Injectable()
export class PolicyService {
  private cache: { at: number; map: Map<string, string> } | null = null;

  constructor(private prisma: PrismaService) {}

  private async load(): Promise<Map<string, string>> {
    if (this.cache && Date.now() - this.cache.at < 30_000) return this.cache.map;
    const rows = await this.prisma.policySetting.findMany();
    const map = new Map<string, string>(rows.map((r: any) => [r.key, r.value]));
    this.cache = { at: Date.now(), map };
    return map;
  }

  invalidate() {
    this.cache = null;
  }

  async getText(key: string): Promise<string | null> {
    const v = (await this.load()).get(key);
    return v && v.trim() ? v.trim() : null;
  }

  async getNumber(key: string, fallback: number): Promise<number> {
    const v = (await this.load()).get(key);
    const n = v === undefined ? NaN : Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 100 ? n : fallback;
  }

  async getRefundTiers(): Promise<RefundTiers> {
    return {
      beforeKitchen: await this.getNumber(POLICY_KEYS.refundBeforeKitchen, 100),
      accepted: await this.getNumber(POLICY_KEYS.refundAccepted, 50)
    };
  }

  /** Percent (0-100) refundable when cancelling an order in `status`; null when cancellation is not allowed. */
  async refundPercentFor(status: string): Promise<number | null> {
    const tiers = await this.getRefundTiers();
    if (['PENDING_PAYMENT', 'PAID', 'CONFIRMED'].includes(status)) return tiers.beforeKitchen;
    if (status === 'ACCEPTED') return tiers.accepted;
    return null;
  }

  async refundPolicyText(): Promise<string> {
    const t = await this.getRefundTiers();
    const extra = await this.getText(POLICY_KEYS.refundExtra);
    return (
      `• **${t.beforeKitchen}% refund** if cancelled before the kitchen accepts the order.\n` +
      `• **${t.accepted}% refund** once the kitchen has accepted it but not started cooking.\n` +
      `• **No cancellation** once the order is being prepared or is out for delivery.` +
      (extra ? `\n• ${extra}` : '')
    );
  }

  /** Restaurant contact details from the Restaurant record (null fields when none is configured). */
  async getContact(): Promise<{ phone: string | null; email: string | null; name: string | null }> {
    const r = await this.prisma.restaurant.findFirst();
    return { phone: r?.phone ?? null, email: r?.email ?? null, name: r?.name ?? null };
  }

  async contactLine(): Promise<string> {
    const c = await this.getContact();
    const parts = [c.email ? `email **${c.email}**` : null, c.phone ? `call **${c.phone}**` : null].filter(Boolean);
    return parts.length ? `please ${parts.join(' or ')}` : 'please contact the restaurant directly';
  }

  async listAll() {
    return this.prisma.policySetting.findMany({ orderBy: { key: 'asc' } });
  }

  async set(key: string, value: string, updatedBy?: string) {
    const known = [POLICY_KEYS.refundBeforeKitchen, POLICY_KEYS.refundAccepted, ...TEXT_POLICY_KEYS];
    if (!known.includes(key)) throw new Error(`Unknown policy key: ${key}`);
    const row = await this.prisma.policySetting.upsert({
      where: { key },
      create: { key, value, updatedBy: updatedBy || null },
      update: { value, updatedBy: updatedBy || null }
    });
    this.invalidate();
    return row;
  }
}
