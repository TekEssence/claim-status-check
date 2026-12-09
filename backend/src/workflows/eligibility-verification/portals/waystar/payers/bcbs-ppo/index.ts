import type { WaystarPayerHandler } from "../types";
import { parseWaystarEligibilityResult } from "../eligibility-result-parser";

export const bcbsPpoPayer: WaystarPayerHandler = {
  id: "bcbs-ppo",
  name: "BCBS PPO",
  portalPayerName: "BCBS Florida (SB590)",
  insuranceNameAliases: [
    "bcbs ppo",
    "anthem bcbs",
    "florida blue ppo",
    "florida blue options",
    "florida blue medicare ppo",
    "bcbs of all states commercial federal",
    "bcbs federal employee plan ppo",
    "bcbs",
    "bcbs mi mcr plus ppo",
    "anthem medicare preferred (ppo)",
    "bcbs blue mcr advantage ppo",
    "florida blue hmo blue care",
  ],
  credentialProject: "FL2",
  requiredFields: ["memberId", "patientFirstName", "patientLastName", "dateOfBirth"],
  parseResult(payload, row) {
    return parseWaystarEligibilityResult(payload, row, "bcbs-ppo");
  },
};
