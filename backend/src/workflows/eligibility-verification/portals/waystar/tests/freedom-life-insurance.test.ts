import assert from "node:assert/strict";
import test from "node:test";
import { getWaystarPayer, matchWaystarPayer, matchWaystarPayerByPortalName } from "../payer-registry";
import { describeEligibilityExtraction } from "../scraper";
import type { EligibilityResult } from "../../../types";

test("registers Freedom Life Insurance in the Waystar payer registry", () => {
  const payer = getWaystarPayer("freedom-life-insurance");
  assert.equal(payer.id, "freedom-life-insurance");
  assert.equal(payer.portalPayerName, "Freedom Health plan (41212)");
  assert.deepEqual(payer.requiredFields, ["memberId", "patientFirstName", "patientLastName", "dateOfBirth"]);
});

test("matches Freedom Life Insurance by Excel name and Waystar dropdown name", () => {
  assert.equal(matchWaystarPayer("Freedom life insurance")?.id, "freedom-life-insurance");
  assert.equal(matchWaystarPayer("Freedom Health plan (41212)")?.id, "freedom-life-insurance");
  assert.equal(matchWaystarPayerByPortalName("Freedom Health plan (41212)")?.id, "freedom-life-insurance");
});

test("reports compact output fields for Freedom Life Insurance", () => {
  const result: EligibilityResult = {
    rowIndex: 2,
    payerId: "freedom-life-insurance",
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
