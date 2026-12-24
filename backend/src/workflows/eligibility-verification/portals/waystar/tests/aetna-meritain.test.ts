import assert from "node:assert/strict";
import test from "node:test";
import { getWaystarPayer, matchWaystarPayer, matchWaystarPayerByPortalName } from "../payer-registry";
import { payerSearchTerms, isExactWaystarPayerMatch } from "../portal";
import { describeEligibilityExtraction } from "../scraper";
import type { EligibilityResult } from "../../../types";

test("registers Aetna Meritain in the Waystar payer registry", () => {
  const payer = getWaystarPayer("aetna-meritain");
  assert.equal(payer.id, "aetna-meritain");
  assert.equal(payer.name, "Aetna Meritain");
  assert.equal(payer.portalPayerName, "National General (Aetna/Meritain) (41124)");
  assert.equal(payer.credentialProject, undefined);
  assert.deepEqual(payer.requiredFields, ["memberId", "patientFirstName", "patientLastName", "dateOfBirth"]);
});

test("matches Aetna Meritain by Excel name, alias, and Waystar dropdown name", () => {
  assert.equal(matchWaystarPayer("Aetna Meritain")?.id, "aetna-meritain");
  assert.equal(matchWaystarPayer("Meritain")?.id, "aetna-meritain");
  assert.equal(matchWaystarPayer("National General (Aetna/Meritain) (41124)")?.id, "aetna-meritain");
  assert.equal(matchWaystarPayerByPortalName("National General (Aetna/Meritain) (41124)")?.id, "aetna-meritain");
});

test("parses Aetna Meritain payload using shared Waystar parser", () => {
  const payer = getWaystarPayer("aetna-meritain");
  const parsed = payer.parseResult(
    {
      overallStatus: "Active Coverage",
      healthBenefitPlanCoverage: {
        planType: "PPO",
        eligibilityBeginDate: "01/01/2026",
      },
      subscriberCoverageInformation: {
        insuranceType: "Commercial",
      },
      patientInformation: {
        relationshipToSubscriber: "Self",
      },
    },
    { originalIndex: 2, raw: {} },
  );

  assert.equal(parsed.payerId, "aetna-meritain");
  assert.equal(parsed.coverageStatus, "active");
  assert.equal(parsed.planType, "PPO");
  assert.equal(parsed.insuranceType, "Commercial");
  assert.equal(parsed.relationshipToSubscriber, "Self");
});

test("reports compact output fields for Aetna Meritain", () => {
  const result: EligibilityResult = {
    rowIndex: 2,
    payerId: "aetna-meritain",
    coverageStatus: "active",
    effectiveDate: "01/01/2026",
    terminationDate: "12/31/2026",
    relationshipToSubscriber: "Self",
    planType: "PPO",
    insuranceType: "Commercial",
    benefits: [],
  };

  assert.deepEqual(describeEligibilityExtraction(result), {
    extracted: ["Coverage Status", "Eff Date", "End Date", "Relationship to Subscriber", "Plan Type", "Bot Insurance Type"],
    missing: [],
  });
});

test("searches National General first and verifies exact 41124 match for Aetna Meritain", () => {
  const target = "National General (Aetna/Meritain) (41124)";
  assert.deepEqual(payerSearchTerms(target), ["National General", target]);
  assert.equal(isExactWaystarPayerMatch(target, target), true);
  assert.equal(isExactWaystarPayerMatch("CHAMPVA VA-HAC", target), false);
});
