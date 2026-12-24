import type { WaystarPayerHandler } from "../types";
import { parseWaystarEligibilityResult } from "../eligibility-result-parser";

export const medisharePayer: WaystarPayerHandler = {
  id: "medishare",
  name: "Medishare",
  portalPayerName: "Medishare (59355)",
  insuranceNameAliases: [
    "Medishare",
    "Medishare (59355)",
  ],
  requiredFields: ["memberId", "patientFirstName", "patientLastName", "dateOfBirth"],
  parseResult(payload, row) {
    return parseWaystarEligibilityResult(payload, row, "medishare");
  },
};
