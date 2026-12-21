import type { WaystarPayerHandler } from "../types";
import { parseWaystarEligibilityResult } from "../eligibility-result-parser";

export const tricarePayer: WaystarPayerHandler = {
  id: "tricare",
  name: "TRICARE",
  portalPayerName: "TRICARE (99727)",
  insuranceNameAliases: [
    "tricare",
    "tricare (99727)",
  ],
  requiredFields: ["memberId", "patientFirstName", "patientLastName", "dateOfBirth"],
  parseResult(payload, row) {
    return parseWaystarEligibilityResult(payload, row, "tricare");
  },
};
