import type { WaystarPayerHandler } from "../types";
import { unitedHealthcareAllStatesPayer } from "../united-healthcare-all-states";

/**
 * Golden Rule is a UnitedHealthcare payer, so it reuses the complete
 * UnitedHealthcare of All States eligibility flow. Only the Waystar payer
 * identity (portal dropdown entry) and the incoming insurance-name aliases
 * differ.
 */
export const goldenRuleUhcPayer: WaystarPayerHandler = {
  ...unitedHealthcareAllStatesPayer,
  id: "golden-rule-uhc",
  name: "GOLDEN RULE UHC",
  portalPayerName: "Golden Rule Insurance Company (37602)",
  insuranceNameAliases: [
    ...unitedHealthcareAllStatesPayer.insuranceNameAliases,
    "UHC GOLDEN RULE",
    "UHC Golden Rule",
    "UHC Golden Rule (37602)",
    "Golden Rule",
    "Golden Rule Insurance",
    "Golden Rule Insurance Company",
    "Golden Rule Insurance Company (37602)",
  ],
  parseResult(payload, row) {
    const result = unitedHealthcareAllStatesPayer.parseResult(payload, row);
    return {
      ...result,
      payerId: "golden-rule-uhc",
    };
  },
};

export { splitWaystarCoverageDateRange } from "../united-healthcare-all-states";
