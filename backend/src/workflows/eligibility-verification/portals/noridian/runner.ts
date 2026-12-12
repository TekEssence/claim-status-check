import type { AutomationRunner } from "../../../types";
import type { EligibilityRunInput } from "../../types";
import { createApexNoridianEligibilityRunner, type ApexNoridianRunInput } from "./apex";
import { createNoridianEligibilityRunner } from "./scraper";

export function createProjectNoridianEligibilityRunner(): AutomationRunner<EligibilityRunInput | ApexNoridianRunInput> {
  const medrevenue = createNoridianEligibilityRunner();
  const apex = createApexNoridianEligibilityRunner();

  return {
    ...medrevenue,
    validateInput(input) {
      const runner = input instanceof FormData && input.get("projectId") === "apex" ? apex : medrevenue;
      return runner.validateInput(input);
    },
    run(input, context) {
      return input.projectId === "apex" ? apex.run(input, context) : medrevenue.run(input, context);
    },
  };
}
