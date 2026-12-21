import type { WaystarPayerHandler } from "../../types";
import { unitedHealthcareAllStatesPayer } from "..";

export const unitedHealthcareCommunityPlanNonParPayer: WaystarPayerHandler = {
  ...unitedHealthcareAllStatesPayer,
  id: "united-healthcare-community-plan-non-par",
  name: "United Healthcare Community Plan-NON PAR",
  portalPayerName: "United Healthcare Community Plan-NON PAR (87726)",
  insuranceNameAliases: [
    "united healthcare community plan",
    "united healthcare community plan-non par",
    "unitedhealthcare community plan",
    "uhc community plan",
    "uhc community plan-non par",
    "united healthcare community plan non par",
    "unitedhealthcare community plan non par",
    "community plan-non par uhc",
    "community plan non par united healthcare",
  ],
};