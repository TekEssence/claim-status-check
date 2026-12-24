import assert from "node:assert/strict";
import test from "node:test";
import { applyWaystarResultDefaults, describeEligibilityExtraction } from "../scraper";
import type { EligibilityResult } from "../../../types";

function compactResult(payerId: string): EligibilityResult {
  return {
    rowIndex: 2,
    payerId,
    coverageStatus: "active",
    effectiveDate: "01/01/2026",
    terminationDate: "12/31/2026",
    relationshipToSubscriber: "Self",
    planType: "PPO",
    planName: "UNITEDHEALTHCARE CHOICE PLUS",
    insuranceType: "Commercial",
    benefits: [],
  };
}

test("reports only compact output fields for BCBS PPO", () => {
  assert.deepEqual(describeEligibilityExtraction(compactResult("bcbs-ppo")), {
    extracted: ["Coverage Status", "Eff Date", "End Date", "Relationship to Subscriber", "Plan Type", "Bot Insurance Type"],
    missing: [],
  });
});

test("reports only compact output fields for Cigna Open Access Plus", () => {
  assert.deepEqual(describeEligibilityExtraction(compactResult("cigna-open-access-plus")), {
    extracted: ["Coverage Status", "Eff Date", "End Date", "Relationship to Subscriber", "Plan Type", "Bot Insurance Type"],
    missing: [],
  });
});

test("reports only compact output fields for AV Med", () => {
  assert.deepEqual(describeEligibilityExtraction(compactResult("av-med")), {
    extracted: ["Coverage Status", "Eff Date", "End Date", "Relationship to Subscriber", "Plan Type", "Bot Insurance Type"],
    missing: [],
  });
});

test("reports only compact output fields for Humana Medicare PPO", () => {
  assert.deepEqual(describeEligibilityExtraction(compactResult("humana-medicare-ppo")), {
    extracted: ["Coverage Status", "Eff Date", "End Date", "Relationship to Subscriber", "Plan Type", "Bot Insurance Type"],
    missing: [],
  });
});

test("reports only compact output fields for UMR", () => {
  assert.deepEqual(describeEligibilityExtraction(compactResult("umr")), {
    extracted: ["Coverage Status", "Eff Date", "End Date", "Relationship to Subscriber", "Plan Type", "Bot Insurance Type"],
    missing: [],
  });
});

test("reports only compact output fields for Aetna Open Access", () => {
  assert.deepEqual(describeEligibilityExtraction(compactResult("aetna-open-access")), {
    extracted: ["Coverage Status", "Eff Date", "End Date", "Relationship to Subscriber", "Plan Type", "Bot Insurance Type"],
    missing: [],
  });
});

test("Aetna extraction reporting uses field names, never patient values", () => {
  const result = compactResult("aetna");
  result.patientName = "SYNTHETIC MEMBER";
  result.memberId = "SYNTHETIC-ID";
  result.dateOfBirth = "01/02/1980";

  const report = describeEligibilityExtraction(result);
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes("SYNTHETIC MEMBER"), false);
  assert.equal(serialized.includes("SYNTHETIC-ID"), false);
  assert.equal(serialized.includes("01/02/1980"), false);
  assert.deepEqual(report, {
    extracted: ["Coverage Status", "Eff Date", "End Date", "Relationship to Subscriber", "Plan Type", "Bot Insurance Type"],
    missing: [],
  });
});

test("defaults a missing Waystar relationship to Self", () => {
  const result = compactResult("cigna-open-access-plus");
  result.relationshipToSubscriber = undefined;

  assert.equal(
    applyWaystarResultDefaults(result, { originalIndex: 2, raw: {} }).relationshipToSubscriber,
    "Self",
  );
});

test("preserves an explicit input relationship when the portal omits it", () => {
  const result = compactResult("bcbs-ppo");
  result.relationshipToSubscriber = undefined;

  assert.equal(
    applyWaystarResultDefaults(result, {
      originalIndex: 2,
      relationshipToSubscriber: "Child",
      raw: {},
    }).relationshipToSubscriber,
    "Child",
  );
});

test("treats Plan Type and Bot Insurance Type as optional for HealthScope", () => {
  const result = compactResult("healthscope");
  result.planType = undefined;
  result.insuranceType = undefined;

  assert.deepEqual(describeEligibilityExtraction(result), {
    extracted: ["Coverage Status", "Eff Date", "End Date", "Relationship to Subscriber"],
    missing: [],
  });
});

test("still reports missing required fields for HealthScope when Coverage Status is error", () => {
  const result = compactResult("healthscope");
  result.coverageStatus = "error";
  result.planType = undefined;
  result.insuranceType = undefined;

  assert.deepEqual(describeEligibilityExtraction(result), {
    extracted: ["Eff Date", "End Date", "Relationship to Subscriber"],
    missing: ["Coverage Status"],
  });
});

test("keeps Plan Type and Bot Insurance Type required for other payers", () => {
  const result = compactResult("bcbs-ppo");
  result.planType = undefined;
  result.insuranceType = undefined;

  assert.deepEqual(describeEligibilityExtraction(result), {
    extracted: ["Coverage Status", "Eff Date", "End Date", "Relationship to Subscriber"],
    missing: ["Plan Type", "Bot Insurance Type"],
  });
});

test("does not report Subscriber Not Found as extracted Coverage Status or default relationship to Self", () => {
  const result = compactResult("freedom-life-insurance");
  result.coverageStatus = "Subscriber Not Found" as EligibilityResult["coverageStatus"];
  result.relationshipToSubscriber = undefined;
  result.planType = undefined;
  result.insuranceType = undefined;

  const defaulted = applyWaystarResultDefaults(result, { originalIndex: 2, raw: {} });
  assert.equal(defaulted.relationshipToSubscriber, undefined);
  assert.deepEqual(describeEligibilityExtraction(defaulted), {
    extracted: ["Eff Date", "End Date"],
    missing: ["Coverage Status", "Relationship to Subscriber", "Plan Type", "Bot Insurance Type"],
  });
});

test("preserves extraction and Self default for inactive coverage", () => {
  const result = compactResult("bcbs-ppo");
  result.coverageStatus = "inactive";
  result.relationshipToSubscriber = undefined;

  const defaulted = applyWaystarResultDefaults(result, { originalIndex: 2, raw: {} });
  assert.equal(defaulted.relationshipToSubscriber, "Self");
  assert.deepEqual(describeEligibilityExtraction(defaulted), {
    extracted: ["Coverage Status", "Eff Date", "End Date", "Relationship to Subscriber", "Plan Type", "Bot Insurance Type"],
    missing: [],
  });
});