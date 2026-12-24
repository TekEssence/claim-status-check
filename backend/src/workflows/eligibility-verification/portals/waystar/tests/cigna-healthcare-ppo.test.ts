import assert from "node:assert/strict";
import test from "node:test";
import { getWaystarPayer, matchWaystarPayer } from "../payer-registry";

test("Cigna HealthCare PPO matches exact Excel payer name and aliases", () => {
  assert.equal(matchWaystarPayer("Cigna HealthCare PPO")?.id, "cigna-healthcare-ppo");
  assert.equal(matchWaystarPayer("Cigna Health Care PPO")?.id, "cigna-healthcare-ppo");

  const payer = getWaystarPayer("cigna-healthcare-ppo");
  assert.equal(payer.name, "Cigna HealthCare PPO");
  assert.equal(payer.portalPayerName, "Cigna Health Plans (62308)");
  assert.equal(payer.credentialProject, "FL2");
});

test("Cigna HealthCare PPO delegates parsing and preserves payerId", () => {
  const payer = getWaystarPayer("cigna-healthcare-ppo");
  const result = payer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    subscriberCoverageInformation: {
      insuranceType: "Commercial",
    },
    healthBenefitPlanCoverage: {
      eligibilityBeginDate: "01/01/2026",
      planStatus: "Active",
      planType: "PPO",
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.payerId, "cigna-healthcare-ppo");
  assert.equal(result.coverageStatus, "active");
  assert.equal(result.planType, "PPO");
  assert.equal(result.insuranceType, "Commercial");
  assert.equal(result.effectiveDate, "01/01/2026");
});

test("Cigna HealthCare PPO does not alter existing Cigna Open Access Plus matching", () => {
  assert.equal(matchWaystarPayer("Cigna Open Access Plus")?.id, "cigna-open-access-plus");
  assert.equal(matchWaystarPayer("Cigna")?.id, "cigna-open-access-plus");
  assert.equal(matchWaystarPayer("Cigna PPO")?.id, "cigna-open-access-plus");
});
