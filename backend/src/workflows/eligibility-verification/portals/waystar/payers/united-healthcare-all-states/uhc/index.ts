import type { WaystarPayerHandler } from "../../types";
import { unitedHealthcareAllStatesPayer } from "..";

export const uhcPayer: WaystarPayerHandler = {
  ...unitedHealthcareAllStatesPayer,
  id: "uhc",
  name: "UHC",
  portalPayerName: "UHC (87726)",
  insuranceNameAliases: [
    "uhc",
    "united healthcare",
    "unitedhealthcare",
    "united health care",
    "uhc (87726)",
    "united healthcare (87726)",

  ],
};