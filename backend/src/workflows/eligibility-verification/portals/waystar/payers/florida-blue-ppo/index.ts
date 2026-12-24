import type { WaystarPayerHandler } from "../types";
import { bcbsPpoPayer } from "../bcbs-ppo";

/**
 * Florida Blue PPO reuses the complete BCBS PPO Waystar flow and portal payer.
 * Only the payer identity and input aliases differ.
 */
export const floridaBluePpoPayer: WaystarPayerHandler = {
  ...bcbsPpoPayer,
  id: "florida-blue-ppo",
  name: "Florida Blue PPO (SB590)",
  portalPayerName: "BCBS Florida (SB590)",
  insuranceNameAliases: ["florida blue ppo (sb590)", "florida blue ppo plan"],
  parseResult(payload, row) {
    return { ...bcbsPpoPayer.parseResult(payload, row), payerId: "florida-blue-ppo" };
  },
};
