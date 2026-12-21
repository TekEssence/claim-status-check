import type { WaystarPayerHandler } from "../../types";
import { unitedHealthcareAllStatesPayer } from "..";

export const uhcNhpHmoPayer: WaystarPayerHandler = {
  ...unitedHealthcareAllStatesPayer,
  id: "uhc-nhp-hmo",
  name: "UHC NHP HMO",
  portalPayerName: "UHC NHP HMO (87726)",
  insuranceNameAliases: [
    "uhc nhp hmo",
    "united healthcare nhp hmo",
    "unitedhealthcare nhp hmo",
    "nhp hmo uhc",
    "nhp hmo united healthcare",
    "uhc nhp hmo (87726)",
    "united healthcare nhp hmo (87726)",
  ],
};