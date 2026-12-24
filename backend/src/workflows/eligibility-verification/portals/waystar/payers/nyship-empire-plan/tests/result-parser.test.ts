import assert from "node:assert/strict";
import test from "node:test";
import { nyshipEmpirePlanPayer } from "..";
import { getWaystarPayer, matchWaystarPayer } from "../../../payer-registry";
import { routeWaystarRowsByPayer } from "../../../input";

test("nyshipEmpirePlanPayer reuses the UnitedHealthcare eligibility contract", () => {
  const result = nyshipEmpirePlanPayer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    subscriberCoverageInformation: {
      planBeginDate: "01/01/2026 to 12/31/2026",
      insuranceType: "Commercial",
    },
    healthBenefitPlanCoverage: {
      coverageDescription: "EMPIRE PLAN",
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.payerId, "nyship-empire-plan");
  assert.equal(result.coverageStatus, "active");
  assert.equal(result.effectiveDate, "01/01/2026");
  assert.equal(result.terminationDate, "12/31/2026");
  assert.equal(result.relationshipToSubscriber, "Self");
  assert.equal(result.planType, "EMPIRE PLAN");
  assert.equal(result.insuranceType, "Commercial");
  assert.deepEqual(result.benefits, []);
});

test("nyshipEmpirePlanPayer registers the dedicated Waystar portal payer name", () => {
  assert.equal(nyshipEmpirePlanPayer.id, "nyship-empire-plan");
  assert.equal(nyshipEmpirePlanPayer.name, "NYSHIP EMPIRE PLAN");
  assert.equal(nyshipEmpirePlanPayer.portalPayerName, "Empire plan (87726)");
  assert.equal(getWaystarPayer("nyship-empire-plan"), nyshipEmpirePlanPayer);
});

test("routes incoming NYSHIP EMPIRE PLAN and aliases to nyship-empire-plan", () => {
  assert.equal(matchWaystarPayer("NYSHIP EMPIRE PLAN")?.id, "nyship-empire-plan");
  assert.equal(matchWaystarPayer("NYSHIP Empire Plan")?.id, "nyship-empire-plan");
  assert.equal(matchWaystarPayer("Empire plan")?.id, "nyship-empire-plan");
  assert.equal(matchWaystarPayer("Empire plan (87726)")?.id, "nyship-empire-plan");

  const routing = routeWaystarRowsByPayer([
    { Payer: "NYSHIP EMPIRE PLAN", "Member ID": "NY-123" },
  ]);
  assert.deepEqual(
    routing.batches.map((batch) => [batch.payerId, batch.payerName]),
    [["nyship-empire-plan", "NYSHIP EMPIRE PLAN"]],
  );
  assert.equal(routing.unsupportedRows.length, 0);
});
