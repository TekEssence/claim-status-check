import type { EligibilityResult } from "../../types";

export function medRevenueDisplayCoverageStatus(result: EligibilityResult | undefined): string {
  if (!result) return "";
  const planStatus = String(result.planStatus ?? "").trim();
  if (/\b(?:subscriber|member)\s+not\s+found\b/i.test(planStatus)) {
    return "Subscriber Not Found";
  }
  if (result.metadata?.medRevenueMedicarePartBStatus) {
    return String(result.metadata.medRevenueMedicarePartBStatus);
  }
  if (result.coverageStatus === "active" || result.coverageStatus === "inactive") {
    return result.coverageStatus;
  }
  if (planStatus) {
    return planStatus;
  }
  return String(result.coverageStatus ?? "");
}
