import type { WaystarPayerHandler } from "../types";
import { parseWaystarEligibilityResult } from "../eligibility-result-parser";

export const luminareHealthPayer: WaystarPayerHandler = {
  id: "luminare-health",
  name: "Luminare Health",
  portalPayerName: "Luminare Health AZ,IL,IN,MD,MN,NC,PA(fka Trustmark Health Benefits) (35182)",
  insuranceNameAliases: [
    "Luminare Health",
    "Luminare Health (35182)",
    "Luminare Health AZ,IL,IN,MD,MN,NC,PA(fka Trustmark Health Benefits) (35182)",
  ],
  requiredFields: ["memberId", "patientFirstName", "patientLastName", "dateOfBirth"],
  parseResult(payload, row) {
    return parseWaystarEligibilityResult(payload, row, "luminare-health");
  },
};
