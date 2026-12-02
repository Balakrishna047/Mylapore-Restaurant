import { PolicyController } from './policy.controller';
import { PolicyService } from './policy.service';

describe('PolicyController', () => {
  it('returns public refund tiers, policy text, pickup flag, and contact from PolicyService', async () => {
    const mockPrisma: any = {
      policySetting: {
        findMany: jest.fn().mockResolvedValue([
          { key: 'refund.percent.beforeKitchen', value: '100' },
          { key: 'refund.percent.accepted', value: '50' },
          { key: 'policy.freshness', value: 'Blast-chilled within 90 minutes of cooking.' }
        ])
      },
      restaurant: {
        findFirst: jest.fn().mockResolvedValue({
          name: 'Mylapore Express',
          phone: '(925) 238-3736',
          email: 'support@mylaporeexpress.com'
        })
      }
    };

    const controller = new PolicyController(new PolicyService(mockPrisma));
    const res = await controller.getPublicPolicies();

    expect(res.refundTiers).toEqual({ beforeKitchen: 100, accepted: 50 });
    expect(res.refundPolicyText).toContain('100% refund');
    expect(res.refundPolicyText).toContain('50% refund');
    expect(res.freshness).toBe('Blast-chilled within 90 minutes of cooking.');
    expect(res.reheating).toBeNull();
    expect(res.pickupAvailable).toBe(true);
    expect(res.contact).toEqual({
      name: 'Mylapore Express',
      phone: '(925) 238-3736',
      email: 'support@mylaporeexpress.com'
    });
    expect(res.contactLine).toContain('support@mylaporeexpress.com');
  });
});
