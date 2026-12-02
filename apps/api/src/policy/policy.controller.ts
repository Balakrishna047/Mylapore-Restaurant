import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { POLICY_KEYS, PolicyService } from './policy.service';

@ApiTags('Policies')
@Controller('policies')
export class PolicyController {
  constructor(private readonly policyService: PolicyService) {}

  @Get()
  @ApiOperation({ summary: 'Get public store policies, refund tiers, and support contact' })
  @ApiResponse({ status: 200, description: 'Public store policies returned' })
  async getPublicPolicies() {
    const [
      refundTiers,
      refundPolicyText,
      refundExtra,
      freshness,
      reheating,
      delivery,
      catering,
      allergen,
      contact,
      contactLine
    ] = await Promise.all([
      this.policyService.getRefundTiers(),
      this.policyService.refundPolicyText(),
      this.policyService.getText(POLICY_KEYS.refundExtra),
      this.policyService.getText(POLICY_KEYS.freshness),
      this.policyService.getText(POLICY_KEYS.reheating),
      this.policyService.getText(POLICY_KEYS.delivery),
      this.policyService.getText(POLICY_KEYS.catering),
      this.policyService.getText(POLICY_KEYS.allergen),
      this.policyService.getContact(),
      this.policyService.contactLine()
    ]);

    return {
      refundTiers,
      refundPolicyText,
      refundExtra,
      freshness,
      reheating,
      delivery,
      catering,
      allergen,
      pickupAvailable: true,
      contact,
      contactLine
    };
  }
}
