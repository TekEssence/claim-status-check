import assert from "node:assert/strict";
import test from "node:test";
import { priorityHealthPayer } from "..";
import { getWaystarPayer, matchWaystarPayer } from "../../../payer-registry";
import { routeWaystarRowsByPayer } from "../../../input";

test("priorityHealthPayer registers the dedicated Waystar portal payer name and required fields", () => {
  assert.equal(priorityHealthPayer.id, "priority-health");
  assert.equal(priorityHealthPayer.name, "Priority Health");
  assert.equal(priorityHealthPayer.portalPayerName, "Priority Health (38217)");
  assert.deepEqual(priorityHealthPayer.requiredFields, [
    "memberId",
    "patientFirstName",
    "patientLastName",
    "dateOfBirth",
  ]);
  assert.equal(getWaystarPayer("priority-health"), priorityHealthPayer);
});

test("routes incoming Priority Health payer name and aliases to priority-health", () => {
  assert.equal(matchWaystarPayer("Priority Health")?.id, "priority-health");
  assert.equal(matchWaystarPayer("Priority Health (38217)")?.id, "priority-health");

  const routing = routeWaystarRowsByPayer([
    { Payer: "Priority Health", "Member ID": "PH-123" },
  ]);
  assert.deepEqual(
    routing.batches.map((batch) => [batch.payerId, batch.payerName]),
    [["priority-health", "Priority Health"]],
  );
  assert.equal(routing.unsupportedRows.length, 0);
});

test("priorityHealthPayer delegates normal extraction to shared parseWaystarEligibilityResult", () => {
  const result = priorityHealthPayer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    subscriberCoverageInformation: {
      insuranceType: "Commercial",
    },
    healthBenefitPlanCoverage: {
      coverageDescription: "PRIORITY HEALTH HMO",
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.payerId, "priority-health");
  assert.equal(result.coverageStatus, "active");
  assert.equal(result.insuranceType, "Commercial");
});

test("priorityHealthPayer leaves missing eligibility fields undefined without fabricating values", () => {
  const result = priorityHealthPayer.parseResult({
    overallStatus: "INACTIVE",
  }, { originalIndex: 3, raw: {} });

  assert.equal(result.payerId, "priority-health");
  assert.equal(result.coverageStatus, "inactive");
  assert.equal(result.effectiveDate, undefined);
  assert.equal(result.terminationDate, undefined);
  assert.equal(result.planType, undefined);
});
