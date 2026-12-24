import assert from "node:assert/strict";
import test from "node:test";
import { healthscopePayer } from "..";
import { getWaystarPayer, matchWaystarPayer } from "../../../payer-registry";
import { routeWaystarRowsByPayer } from "../../../input";

test("healthscopePayer registers the dedicated Waystar portal payer name and required fields", () => {
  assert.equal(healthscopePayer.id, "healthscope");
  assert.equal(healthscopePayer.name, "HealthScope");
  assert.equal(healthscopePayer.portalPayerName, "HealthScope (40026)");
  assert.deepEqual(healthscopePayer.requiredFields, [
    "memberId",
    "patientFirstName",
    "patientLastName",
    "dateOfBirth",
  ]);
  assert.equal(getWaystarPayer("healthscope"), healthscopePayer);
});

test("routes incoming HealthScope payer name and aliases to healthscope", () => {
  assert.equal(matchWaystarPayer("HealthScope")?.id, "healthscope");
  assert.equal(matchWaystarPayer("HealthScope (40026)")?.id, "healthscope");

  const routing = routeWaystarRowsByPayer([
    { Payer: "HealthScope", "Member ID": "HS-123" },
  ]);
  assert.deepEqual(
    routing.batches.map((batch) => [batch.payerId, batch.payerName]),
    [["healthscope", "HealthScope"]],
  );
  assert.equal(routing.unsupportedRows.length, 0);
});

test("healthscopePayer delegates parsing to shared parseWaystarEligibilityResult", () => {
  const result = healthscopePayer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    subscriberCoverageInformation: {
      insuranceType: "Commercial",
    },
    healthBenefitPlanCoverage: {
      coverageDescription: "HEALTHSCOPE PPO",
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.payerId, "healthscope");
  assert.equal(result.coverageStatus, "active");
  assert.equal(result.insuranceType, "Commercial");
});
