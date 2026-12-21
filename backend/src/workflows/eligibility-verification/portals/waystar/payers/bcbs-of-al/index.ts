import type { WaystarPayerHandler } from "../types";
import { parseWaystarEligibilityResult } from "../eligibility-result-parser";

export const bcbsOfAlPayer: WaystarPayerHandler = {
  id: "bcbs-of-al",
  name: "BCBS OF AL",
  portalPayerName: "BCBS OF Alabama (SB510)",
  insuranceNameAliases: [
    "bcbs of al",
    "bcbs of alabama",
    "bcbs of alabama (sb510)",
  ],
  serviceTypeCode: "30",
  requiredFields: ["memberId", "patientFirstName", "patientLastName", "dateOfBirth"],
  parseResult(payload, row) {
    return parseWaystarEligibilityResult(payload, row, "bcbs-of-al");
  },
};
