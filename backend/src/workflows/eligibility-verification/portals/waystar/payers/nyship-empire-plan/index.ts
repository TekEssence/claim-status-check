import type { WaystarPayerHandler } from "../types";
import { unitedHealthcareAllStatesPayer } from "../united-healthcare-all-states";

/**
 * NYSHIP EMPIRE PLAN is a UnitedHealthcare-backed payer (87726), so it reuses
 * the UnitedHealthcare of All States eligibility flow. Only the Waystar payer
 * identity (portal dropdown entry) and the incoming insurance-name aliases
 * differ.
 */
export const nyshipEmpirePlanPayer: WaystarPayerHandler = {
  ...unitedHealthcareAllStatesPayer,
  id: "nyship-empire-plan",
  name: "NYSHIP EMPIRE PLAN",
  portalPayerName: "Empire plan (87726)",
  insuranceNameAliases: [
    "NYSHIP EMPIRE PLAN",
    "NYSHIP Empire Plan",
    "Empire plan",
    "Empire plan (87726)",
  ],
  parseResult(payload, row) {
    const result = unitedHealthcareAllStatesPayer.parseResult(payload, row);
    return {
      ...result,
      payerId: "nyship-empire-plan",
    };
  },
};

export { splitWaystarCoverageDateRange } from "../united-healthcare-all-states";
