import type { WaystarPayerHandler } from "../types";
import { parseWaystarEligibilityResult } from "../eligibility-result-parser";

export const unitedHealthcareAllStatesPayer: WaystarPayerHandler = {
  id: "united-healthcare-all-states",
  name: "United Healthcare of All States",
  portalPayerName: "UHC (87726)",
  insuranceNameAliases: [
    "united healthcare of all states",
    "united healthcare all states",
    "united healthcare medicare solutions ppo",
    "uhcaarp medicare solutions ppo",
    "united healthcare medicare solutions hmo",
    "uhc mcr advantage ppo",
    "uhc choice plus",
    "uhc aarp mcr complete focus hmo",
    "united healthcare",
    "United HealthCare",
    "uhc",
    "uhc aarp medicare solutions ppo",
    "uhc aarp mcr advantage ppo",
    "united healthcare medicare solutions ppo",
    "unitedhealthcare medicare solutions ppo",
    "uhc mcr advantage ppo",
    "aarp medicare solutions ppo",
    "aarp mcr advantage ppo",
    "uhc aarp ppo",
    "uhc all states",
    "surest",
    "surest uhc",
    "surest (uhc)",
    "UHC MCD DUAL COMPLETE-PPO",
    "United Healthcare Medicare Advantage",
    "United Healthcare All Savers",
    "UHC GOLDEN RULE",
  ],
  credentialProject: "FL2",
  requiredFields: ["memberId", "patientFirstName", "patientLastName", "dateOfBirth"],
  parseResult(payload, row) {
    const result = parseWaystarEligibilityResult(payload, row, "united-healthcare-all-states");
    const coverage = (result.metadata?.subscriberCoverageInformation ?? {}) as {
      planDate?: unknown;
      planBeginDate?: unknown;
      planEndDate?: unknown;
    };
    const healthCoverage = (result.metadata?.healthBenefitPlanCoverage ?? {}) as {
      eligibilityBeginDate?: unknown;
    };
    const dateRange = splitWaystarCoverageDateRange(coverage.planBeginDate);
    const effectiveDate =
      asText(healthCoverage.eligibilityBeginDate) ??
      (asText(coverage.planDate) ? result.effectiveDate : undefined) ??
      dateRange.effectiveDate ??
      result.effectiveDate;
    return {
      rowIndex: result.rowIndex,
      payerId: result.payerId,
      coverageStatus: result.coverageStatus,
      effectiveDate,
      terminationDate: asText(coverage.planEndDate) ?? dateRange.endDate ?? result.terminationDate,
      otherInsurance: result.otherInsurance,
      otherInsuranceEffectiveDate: result.otherInsuranceEffectiveDate,
      relationshipToSubscriber: result.relationshipToSubscriber || row.relationshipToSubscriber || "Self",
      planType: result.coverageDescription,
      insuranceType: result.insuranceType,
      planStatus: result.planStatus,
      metadata: result.metadata,
      benefits: [],
    };
  },
};

export function splitWaystarCoverageDateRange(value: unknown): {
  effectiveDate?: string;
  endDate?: string;
} {
  const text = asText(value);
  if (!text) return {};
  const [effectiveDate, endDate] = text.split(/\s+to\s+/i, 2);
  return { effectiveDate: asText(effectiveDate), endDate: asText(endDate) };
}
function asText(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  const text = String(value).trim();
  return text || undefined;
}
