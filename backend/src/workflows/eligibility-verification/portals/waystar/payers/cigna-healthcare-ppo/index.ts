import type { WaystarPayerHandler } from "../types";
import { cignaOpenAccessPlusPayer } from "../cigna-open-access-plus";

/**
 * Cigna HealthCare PPO reuses the Cigna Open Access Plus Waystar flow and
 * portal payer ("Cigna Health Plans (62308)").
 */
export const cignaHealthcarePpoPayer: WaystarPayerHandler = {
  ...cignaOpenAccessPlusPayer,
  id: "cigna-healthcare-ppo",
  name: "Cigna HealthCare PPO",
  portalPayerName: "Cigna Health Plans (62308)",
  insuranceNameAliases: [
    "cigna healthcare ppo",
    "cigna health care ppo",
  ],
  parseResult(payload, row) {
    return {
      ...cignaOpenAccessPlusPayer.parseResult(payload, row),
      payerId: "cigna-healthcare-ppo",
    };
  },
};
