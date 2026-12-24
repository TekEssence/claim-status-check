import assert from "node:assert/strict";
import test from "node:test";
import { luminareHealthPayer } from "..";
import { getWaystarPayer, matchWaystarPayer } from "../../../payer-registry";
import { routeWaystarRowsByPayer } from "../../../input";

test("luminareHealthPayer registers the dedicated Waystar portal payer name and required fields", () => {
  assert.equal(luminareHealthPayer.id, "luminare-health");
  assert.equal(luminareHealthPayer.name, "Luminare Health");
  assert.equal(
    luminareHealthPayer.portalPayerName,
    "Luminare Health AZ,IL,IN,MD,MN,NC,PA(fka Trustmark Health Benefits) (35182)",
  );
  assert.deepEqual(luminareHealthPayer.requiredFields, [
    "memberId",
    "patientFirstName",
    "patientLastName",
    "dateOfBirth",
  ]);
  assert.equal(getWaystarPayer("luminare-health"), luminareHealthPayer);
});

test("routes incoming Luminare Health payer name and aliases to luminare-health", () => {
  assert.equal(matchWaystarPayer("Luminare Health")?.id, "luminare-health");
  assert.equal(matchWaystarPayer("Luminare Health (35182)")?.id, "luminare-health");
  assert.equal(
    matchWaystarPayer("Luminare Health AZ,IL,IN,MD,MN,NC,PA(fka Trustmark Health Benefits) (35182)")?.id,
    "luminare-health",
  );

  const routing = routeWaystarRowsByPayer([
    { Payer: "Luminare Health", "Member ID": "LUM-123" },
  ]);
  assert.deepEqual(
    routing.batches.map((batch) => [batch.payerId, batch.payerName]),
    [["luminare-health", "Luminare Health"]],
  );
  assert.equal(routing.unsupportedRows.length, 0);
});

test("luminareHealthPayer delegates parsing to shared parseWaystarEligibilityResult", () => {
  const result = luminareHealthPayer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    subscriberCoverageInformation: {
      planBeginDate: "01/01/2026",
      insuranceType: "Commercial",
    },
    healthBenefitPlanCoverage: {
      coverageDescription: "LUMINARE PPO",
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.payerId, "luminare-health");
  assert.equal(result.coverageStatus, "active");
  assert.equal(result.insuranceType, "Commercial");
});

test("searches Luminare Health first and verifies exact 35182 match without matching other Luminare IDs", async () => {
  const { isExactWaystarPayerMatch, payerSearchTerms } = await import("../../../portal");
  const target = "Luminare Health AZ,IL,IN,MD,MN,NC,PA(fka Trustmark Health Benefits) (35182)";
  assert.deepEqual(payerSearchTerms(target), ["Luminare Health", target]);
  assert.equal(isExactWaystarPayerMatch(target, target), true);
  assert.equal(
    isExactWaystarPayerMatch("Luminare Health Internal(fka Trustmark Health Benefits) (35187)", target),
    false,
  );
  assert.equal(
    isExactWaystarPayerMatch("Luminare Health Internal(fka Trustmark Health Benefits) (38225)", target),
    false,
  );
});
