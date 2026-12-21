import type { WaystarPayerHandler } from "../../types";
import { unitedHealthcareAllStatesPayer } from "..";

export const unitedHealthcarePayer: WaystarPayerHandler = {
  ...unitedHealthcareAllStatesPayer,
  id: "united-healthcare",
  name: "United HealthCare",
  portalPayerName: "UHC (87726)",
  portalPayerNameAliases: ["United Healthcare(87726)"],
  insuranceNameAliases: ["United HealthCare"],
};
