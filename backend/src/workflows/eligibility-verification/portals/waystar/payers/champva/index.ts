import type { WaystarPayerHandler } from "../types";
import { parseWaystarEligibilityResult } from "../eligibility-result-parser";

export const champVAPayer: WaystarPayerHandler = {
  id: "champva",
  name: "ChampVA",
  portalPayerName: "CHAMPVA VA-HAC (84146)",
  insuranceNameAliases: ["champva",
    "ChampVA",
    "ChampVA VA-HAC",

  ],
  credentialProject: "FL2",
  serviceTypeCode: "30",
  requiredFields: ["memberId", "patientFirstName", "patientLastName", "dateOfBirth"],
  parseResult(payload, row) {
    return parseWaystarEligibilityResult(payload, row, "champva");
  },
};
