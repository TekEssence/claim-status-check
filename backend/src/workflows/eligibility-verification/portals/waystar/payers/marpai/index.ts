import type { WaystarPayerHandler } from "../types";
import { parseWaystarEligibilityResult } from "../eligibility-result-parser";

export const marpaiPayer: WaystarPayerHandler = {
  id: "marpai",
  name: "Marpai",
  portalPayerName: "Marpai health (35245)",
  insuranceNameAliases: [
    "marpai",
    "marpai health plan",
    "marpai health plan (35245)",
  ],
  serviceTypeCode: "30",
  requiredFields: ["memberId", "patientFirstName", "patientLastName", "dateOfBirth"],
  parseResult(payload, row) {
    return parseWaystarEligibilityResult(payload, row, "marpai");
  },
};
