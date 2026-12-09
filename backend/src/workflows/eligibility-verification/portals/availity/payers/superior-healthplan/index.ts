import type { AvailityEligibilityPayerHandler } from "../types";
import { runSuperiorHealthplanAvailityEligibilityWorkflow } from "./workflow";

export const superiorHealthplanAvailityEligibilityPayer: AvailityEligibilityPayerHandler = {
  id: "superior-healthplan",
  name: "SUPERIOR HEALTHPLAN",
  run: runSuperiorHealthplanAvailityEligibilityWorkflow,
};