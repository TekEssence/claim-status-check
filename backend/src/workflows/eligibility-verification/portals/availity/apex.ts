import type { AvailityEligibilityPayerId } from "./input-routing";
import { parseAetnaEffectiveDate } from "./payers/aetna-medicare/result-parser";
import { runBcbsAvailityEligibilityWorkflow } from "./payers/bcbs/workflow";
import type { AvailityEligibilityPayerHandler, AvailityEligibilityPayerWorkflowInput } from "./payers/types";

function runApexAetna(input: AvailityEligibilityPayerWorkflowInput) {
  return runBcbsAvailityEligibilityWorkflow(input, {
    apex: true,
    payerSelection: "AETNA (COMMERCIAL & MEDICARE)",
    skipProviderType: true,
    skipPlaceOfService: true,
    ensureHealthBenefitPlanCoverage: true,
    useCoverageBenefitDatesFallback: true,
    parsePayerOverrides: (text) => ({ effectiveDate: parseAetnaEffectiveDate(text) }),
  });
}

function runApexInquiry(input: AvailityEligibilityPayerWorkflowInput, payerSelection: string) {
  return runBcbsAvailityEligibilityWorkflow(input, {
    apex: true,
    payerSelection,
    skipProviderType: true,
    skipPlaceOfService: true,
    usePlanBeginDateFallback: true,
  });
}

const apexPayers: Partial<Record<AvailityEligibilityPayerId, AvailityEligibilityPayerHandler>> = {
  "aetna-medicare": { id: "aetna-medicare", name: "Aetna Medicare", run: runApexAetna },
  humana: { id: "humana", name: "Humana", run: (input) => runApexInquiry(input, "Humana") },
  "anthem-ca": { id: "anthem-ca", name: "Blue Cross Anthem", run: (input) => runApexInquiry(input, "ANTHEM - CA") },
  "health-net": { id: "health-net", name: "Health Net", run: (input) => runApexInquiry(input, "Healthnet") },
};

export function getApexAvailityPayer(payerId: AvailityEligibilityPayerId): AvailityEligibilityPayerHandler {
  const payer = apexPayers[payerId];
  if (!payer) throw new Error(`Unsupported Apex Availity payer: ${payerId}.`);
  return payer;
}
