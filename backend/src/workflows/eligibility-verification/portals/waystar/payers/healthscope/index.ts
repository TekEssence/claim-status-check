import type { WaystarPayerHandler } from "../types";
import { parseWaystarEligibilityResult } from "../eligibility-result-parser";

export const healthscopePayer: WaystarPayerHandler = {
  id: "healthscope",
  name: "HealthScope",
  portalPayerName: "HealthScope (40026)",
  insuranceNameAliases: [
    "HealthScope",
    "HealthScope (40026)",
  ],
  requiredFields: ["memberId", "patientFirstName", "patientLastName", "dateOfBirth"],
  parseResult(payload, row) {
    return parseWaystarEligibilityResult(payload, row, "healthscope");
  },
};
