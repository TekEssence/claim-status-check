import assert from "node:assert/strict";
import test from "node:test";
import { getWaystarPayer, matchWaystarPayer, matchWaystarPayerByPortalName } from "../payer-registry";
import { describeEligibilityExtraction } from "../scraper";
import type { EligibilityResult } from "../../../types";

test("registers Aetna Medicare in the Waystar payer registry", () => {
  const payer = getWaystarPayer("aetna-medicare");
  assert.equal(payer.id, "aetna-medicare");
  assert.equal(payer.portalPayerName, "Aetna (60054)");
  assert.deepEqual(payer.requiredFields, ["memberId", "patientFirstName", "patientLastName", "dateOfBirth"]);
});

test("matches Aetna Medicare without conflicting with Aetna Medicare PPO", () => {
  assert.equal(matchWaystarPayer("Aetna Medicare")?.id, "aetna-medicare");
  assert.equal(matchWaystarPayer("Aetna Medicare PPO")?.id, "aetna-medicare-ppo");
  assert.equal(matchWaystarPayerByPortalName("Aetna (60054)")?.id, "aetna-medicare");
});

test("reports compact output fields for Aetna Medicare", () => {
  const result: EligibilityResult = {
    rowIndex: 2,
    payerId: "aetna-medicare",
    coverageStatus: "active",
    effectiveDate: "01/01/2026",
    terminationDate: "12/31/2026",
    relationshipToSubscriber: "Self",
    planType: "PPO",
    insuranceType: "Medicare",
    benefits: [],
  };

  assert.deepEqual(describeEligibilityExtraction(result), {
    extracted: ["Coverage Status", "Eff Date", "End Date", "Relationship to Subscriber", "Plan Type", "Bot Insurance Type"],
    missing: [],
  });
});
