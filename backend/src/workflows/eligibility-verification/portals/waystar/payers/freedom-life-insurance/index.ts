import type { WaystarPayerHandler } from "../types";
import { parseWaystarEligibilityResult } from "../eligibility-result-parser";

export const freedomLifeInsurancePayer: WaystarPayerHandler = {
  id: "freedom-life-insurance",
  name: "Freedom Life Insurance",
  portalPayerName: "Freedom Health plan (41212)",
  insuranceNameAliases: [
    "Freedom life insurance",
    "Freedom Health plan",
    "Freedom Health plan (41212)",
  ],
  requiredFields: ["memberId", "patientFirstName", "patientLastName", "dateOfBirth"],
  parseResult(payload, row) {
    return parseWaystarEligibilityResult(payload, row, "freedom-life-insurance");
  },
};
