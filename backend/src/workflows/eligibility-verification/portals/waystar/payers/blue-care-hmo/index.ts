
import type { WaystarPayerHandler } from "../types";
import { parseWaystarEligibilityResult } from "../eligibility-result-parser";

export const blueCareHmoPayer: WaystarPayerHandler = {
  id: "blue-care-hmo",
  name: "BlueCare HMO",
    
  // Exact payer name displayed in Waystar
  portalPayerName: "Florida Blue Medicare (FBM01)",

  // Names used to identify this payer from input records
  insuranceNameAliases: [
    "bluecare hmo",
    "blue care hmo",
    "bluecare",
    "florida blue medicare",
    "florida blue medicare fbm01",
  ],

  // Reuse BCBS PPO credential project
  credentialProject: "FL2",

  requiredFields: [
    "memberId",
    "patientFirstName",
    "patientLastName",
    "dateOfBirth",
  ],

  // Reuse the common Waystar eligibility parser
  parseResult(payload, row) {
    return parseWaystarEligibilityResult(
      payload,
      row,
      "blue-care-hmo",
    );
  },
};
