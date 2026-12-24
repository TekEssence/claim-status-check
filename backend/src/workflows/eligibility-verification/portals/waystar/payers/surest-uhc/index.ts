import type { WaystarPayerHandler } from "../types";
import { unitedHealthcareAllStatesPayer } from "../united-healthcare-all-states";

/**
 * Surest (UHC) is a UnitedHealthcare payer, so it reuses the complete
 * UnitedHealthcare of All States eligibility flow. Only the Waystar payer
 * identity (portal dropdown entry) and the incoming insurance-name aliases
 * differ.
 */
export const surestUhcPayer: WaystarPayerHandler = {
  ...unitedHealthcareAllStatesPayer,
  id: "surest-uhc",
  name: "Surest (UHC)",
  portalPayerName: "Surest (25463)",
  insuranceNameAliases: [
    "Surest(UHC)",
    "Surest UHC",
    "Surest (UHC)",
    "Surest",
    "Surest (25463)",
  ],
  parseResult(payload, row) {
    const result = unitedHealthcareAllStatesPayer.parseResult(payload, row);
    return {
      ...result,
      payerId: "surest-uhc",
    };
  },
};

export { splitWaystarCoverageDateRange } from "../united-healthcare-all-states";
