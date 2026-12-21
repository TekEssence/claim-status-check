import type { WaystarPayerHandler } from "../../types";
import { unitedHealthcareAllStatesPayer } from "..";

export const uhcAarpMedicareSolutionsPpoPayer: WaystarPayerHandler = {
  ...unitedHealthcareAllStatesPayer,
  id: "uhc-aarp-medicare-solutions-ppo",
  name: "UHCAARP Medicare Solutions PPO",
  portalPayerName: "UHC (87726)",
  insuranceNameAliases: [
    "uhcaarp medicare solutions ppo",
    "uhc aarp medicare solutions ppo",
    "uhc aarp mcr advantage ppo",
    "united healthcare medicare solutions ppo",
    "unitedhealthcare medicare solutions ppo",
    "uhc mcr advantage ppo",
    "aarp medicare solutions ppo",
    "aarp mcr advantage ppo",
    "uhc aarp ppo",
  ],
};