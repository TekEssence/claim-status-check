import type { WaystarPayerHandler } from "../types";
import { parseWaystarEligibilityResult } from "../eligibility-result-parser";

export const emblemHealthPayer: WaystarPayerHandler = {
  id: "emblem-health",
  name: "Emblem Health plan",
  portalPayerName: "Emblem Health(55247)",
  insuranceNameAliases: [
    "Emblem Health plan",
    "Emblem Health",
    "Emblem Health(55247)",
  ],
  requiredFields: ["memberId", "patientFirstName", "patientLastName", "dateOfBirth"],
  parseResult(payload, row) {
    return parseWaystarEligibilityResult(payload, row, "emblem-health");
  },
};
