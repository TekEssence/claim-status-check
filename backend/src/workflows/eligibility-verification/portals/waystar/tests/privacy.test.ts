import assert from "node:assert/strict";
import test from "node:test";
import { safeWaystarDiagnostic } from "../scraper";

test("Waystar diagnostics omit patient values", () => {
  const diagnostic = safeWaystarDiagnostic("Waystar Member ID did not fill correctly. Expected TEST-12345, found TEST-67890.");
  assert.equal(diagnostic, "Waystar Member ID entry failed.");
  assert.doesNotMatch(diagnostic, /TEST-|12345|67890/);

  assert.equal(
    safeWaystarDiagnostic("Unexpected portal response for patient Jane Example, DOB 01/02/1980"),
    "Waystar eligibility step failed.",
  );
  assert.equal(
    safeWaystarDiagnostic("Waystar rejected the configured verification answer."),
    "Waystar rejected the configured verification answer.",
  );
  assert.equal(
    safeWaystarDiagnostic("Waystar Verify action received no response after submission attempts."),
    "Waystar Verify action received no response.",
  );
});
