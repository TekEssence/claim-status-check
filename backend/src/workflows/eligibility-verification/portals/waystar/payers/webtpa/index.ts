import type { WaystarPayerHandler } from "../types";
import { parseWaystarEligibilityResult } from "../eligibility-result-parser";

export const webtpaPayer: WaystarPayerHandler = {
  id: "webtpa",
  name: "WEBTPA",
  portalPayerName: "WEBTPA (75261)",
  insuranceNameAliases: ["WEBTPA"],
  credentialProject: "FL2",
  requiredFields: ["memberId", "patientFirstName", "patientLastName", "dateOfBirth"],
  parseResult(payload, row) {
    return parseWaystarEligibilityResult(payload, row, "webtpa");
  },
};
