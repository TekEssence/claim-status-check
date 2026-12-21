import type { WaystarPayerHandler } from "../types";
import { parseWaystarEligibilityResult } from "../eligibility-result-parser";

export const freedomHealthcarePayer: WaystarPayerHandler = {
  id: "freedom-healthcare",
  name: "Freedom Life Insurance",
  portalPayerName: "Freedom Health plan (41212)",
  insuranceNameAliases: ["freedom healthcare", "freedom health plan", "freedom life insurance",
    "Freedom life insurance",
  ],
  credentialProject: "FL2",
  requiredFields: ["memberId", "patientFirstName", "patientLastName", "dateOfBirth"],
  parseResult(payload, row) {
    return parseWaystarEligibilityResult(payload, row, "freedom-healthcare");
  },
};
