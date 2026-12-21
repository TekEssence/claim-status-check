import type { WaystarPayerHandler } from "../types";
import { parseWaystarEligibilityResult } from "../eligibility-result-parser";

export const curativeFirstHealthPayer: WaystarPayerHandler = {
  id: "curative-first-health",
  name: "Curative First Health",
  portalPayerName: "Mediview Curative (CURTV)",
  insuranceNameAliases: ["curative first health",
    "Curative First Health",
  ],
  credentialProject: "FL2",
  requiredFields: ["memberId", "patientFirstName", "patientLastName", "dateOfBirth"],
  parseResult(payload, row) {
    return parseWaystarEligibilityResult(payload, row, "curative-first-health");
  },
};
