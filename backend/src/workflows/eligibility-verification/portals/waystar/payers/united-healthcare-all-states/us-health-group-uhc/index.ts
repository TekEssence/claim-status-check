import type { WaystarPayerHandler } from "../../types";
import { unitedHealthcareAllStatesPayer } from "..";

export const usHealthGroupUhcPayer: WaystarPayerHandler = {
  ...unitedHealthcareAllStatesPayer,
  id: "us-health-group-uhc",
  name: "US Health Group UHC Company",
  portalPayerName: "UHC (87726)",
  insuranceNameAliases: ["US Health Group UHC Company"],
};
