import type { WaystarPayerHandler } from "../types";
import { parseWaystarEligibilityResult } from "../eligibility-result-parser";

export const aetnaMeritainPayer: WaystarPayerHandler = {
  id: "aetna-meritain",
  name: "Aetna Meritain",
  portalPayerName: "National General (Aetna/Meritain) (41124)",
  insuranceNameAliases: [
    "Aetna Meritain",
    "National General (Aetna/Meritain) (41124)",
    "Meritain",
  ],
  requiredFields: ["memberId", "patientFirstName", "patientLastName", "dateOfBirth"],
  parseResult(payload, row) {
    return parseWaystarEligibilityResult(payload, row, "aetna-meritain");
  },
};
