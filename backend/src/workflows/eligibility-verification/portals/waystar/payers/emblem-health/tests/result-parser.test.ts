import assert from "node:assert/strict";
import test from "node:test";
import { emblemHealthPayer } from "..";
import { getWaystarPayer, matchWaystarPayer } from "../../../payer-registry";
import { routeWaystarRowsByPayer } from "../../../input";

test("emblemHealthPayer registers the dedicated Waystar portal payer name and required fields", () => {
  assert.equal(emblemHealthPayer.id, "emblem-health");
  assert.equal(emblemHealthPayer.name, "Emblem Health plan");
  assert.equal(emblemHealthPayer.portalPayerName, "Emblem Health(55247)");
  assert.deepEqual(emblemHealthPayer.requiredFields, [
    "memberId",
    "patientFirstName",
    "patientLastName",
    "dateOfBirth",
  ]);
  assert.equal(getWaystarPayer("emblem-health"), emblemHealthPayer);
});

test("routes incoming Emblem Health payer name and aliases to emblem-health", () => {
  assert.equal(matchWaystarPayer("Emblem Health plan")?.id, "emblem-health");
  assert.equal(matchWaystarPayer("Emblem Health")?.id, "emblem-health");
  assert.equal(matchWaystarPayer("Emblem Health(55247)")?.id, "emblem-health");

  const routing = routeWaystarRowsByPayer([
    { Payer: "Emblem Health plan", "Member ID": "EMB-123" },
  ]);
  assert.deepEqual(
    routing.batches.map((batch) => [batch.payerId, batch.payerName]),
    [["emblem-health", "Emblem Health plan"]],
  );
  assert.equal(routing.unsupportedRows.length, 0);
});

test("emblemHealthPayer delegates parsing to shared parseWaystarEligibilityResult", () => {
  const result = emblemHealthPayer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    subscriberCoverageInformation: {
      insuranceType: "Commercial",
    },
    healthBenefitPlanCoverage: {
      coverageDescription: "EMBLEM HEALTH PPO",
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.payerId, "emblem-health");
  assert.equal(result.coverageStatus, "active");
  assert.equal(result.insuranceType, "Commercial");
});
