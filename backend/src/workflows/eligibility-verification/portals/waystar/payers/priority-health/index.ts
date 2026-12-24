import type { WaystarPayerHandler } from "../types";
import { parseWaystarEligibilityResult } from "../eligibility-result-parser";

export const priorityHealthPayer: WaystarPayerHandler = {
  id: "priority-health",
  name: "Priority Health",
  portalPayerName: "Priority Health (38217)",
  insuranceNameAliases: [
    "Priority Health",
    "Priority Health (38217)",
  ],
  requiredFields: ["memberId", "patientFirstName", "patientLastName", "dateOfBirth"],
  parseResult(payload, row) {
    return parseWaystarEligibilityResult(payload, row, "priority-health");
  },
};
