import assert from "node:assert/strict";
import test from "node:test";
import { getWaystarPayer, matchWaystarPayer } from "../payer-registry";

test("Aetna Life Insurance Company matches exact Excel payer name and aliases", () => {
  assert.equal(matchWaystarPayer("Aetna Life Insurance Company")?.id, "aetna-life-insurance");
  assert.equal(matchWaystarPayer("Aetna Life Insurance")?.id, "aetna-life-insurance");
  assert.equal(matchWaystarPayer("Aetna Life")?.id, "aetna-life-insurance");

  const payer = getWaystarPayer("aetna-life-insurance");
  assert.equal(payer.name, "Aetna Life Insurance Company");
  assert.equal(payer.portalPayerName, "Aetna (60054)");
});

test("Aetna Life Insurance Company delegates parsing to Aetna and preserves payerId", () => {
  const payer = getWaystarPayer("aetna-life-insurance");
  const result = payer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    subscriberInformation: {
      patientName: "TEST MEMBER",
      memberId: "TESTAET123",
      dateOfBirth: "01/02/1980",
      relationshipToSubscriber: "Self",
    },
    subscriberCoverageInformation: {
      insuranceType: "Commercial",
    },
    healthBenefitPlanCoverage: {
      eligibilityBeginDate: "01/01/2026",
      planStatus: "Active",
      planType: "PPO",
    },
    general: {
      primaryCareProvider: "SHOULD BE CLEARED",
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.payerId, "aetna-life-insurance");
  assert.equal(result.coverageStatus, "active");
  assert.equal(result.planType, "PPO");
  assert.equal(result.insuranceType, "Commercial");
  assert.equal(result.effectiveDate, "01/01/2026");
  assert.equal(result.primaryCareProvider, undefined);
});

test("Aetna Life Insurance Company does not alter existing Aetna payer matching", () => {
  assert.equal(matchWaystarPayer("Aetna")?.id, "aetna");
  assert.equal(matchWaystarPayer("Aetna Open Access")?.id, "aetna-open-access");
  assert.equal(matchWaystarPayer("Aetna POS")?.id, "aetna-pos");
});
