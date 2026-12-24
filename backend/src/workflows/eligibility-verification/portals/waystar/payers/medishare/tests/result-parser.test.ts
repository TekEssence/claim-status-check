import assert from "node:assert/strict";
import test from "node:test";
import { medisharePayer } from "..";
import { getWaystarPayer, matchWaystarPayer } from "../../../payer-registry";
import { routeWaystarRowsByPayer } from "../../../input";

test("medisharePayer registers the dedicated Waystar portal payer name and required fields", () => {
  assert.equal(medisharePayer.id, "medishare");
  assert.equal(medisharePayer.name, "Medishare");
  assert.equal(medisharePayer.portalPayerName, "Medishare (59355)");
  assert.deepEqual(medisharePayer.requiredFields, [
    "memberId",
    "patientFirstName",
    "patientLastName",
    "dateOfBirth",
  ]);
  assert.equal(getWaystarPayer("medishare"), medisharePayer);
});

test("routes incoming Medishare payer name and aliases to medishare", () => {
  assert.equal(matchWaystarPayer("Medishare")?.id, "medishare");
  assert.equal(matchWaystarPayer("Medishare (59355)")?.id, "medishare");

  const routing = routeWaystarRowsByPayer([
    { Payer: "Medishare", "Member ID": "MED-123" },
  ]);
  assert.deepEqual(
    routing.batches.map((batch) => [batch.payerId, batch.payerName]),
    [["medishare", "Medishare"]],
  );
  assert.equal(routing.unsupportedRows.length, 0);
});

test("medisharePayer delegates parsing to shared parseWaystarEligibilityResult", () => {
  const result = medisharePayer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    subscriberCoverageInformation: {
      insuranceType: "Commercial",
    },
    healthBenefitPlanCoverage: {
      coverageDescription: "MEDISHARE",
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.payerId, "medishare");
  assert.equal(result.coverageStatus, "active");
  assert.equal(result.insuranceType, "Commercial");
});
