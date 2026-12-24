import test from "node:test";
import assert from "node:assert/strict";
import { getWaystarPayer } from "../../../payer-registry";
import { payerSearchTerms } from "../../../portal";
import { marpaiPayer } from "../index";

test("MARPAI resolves by id from payer registry", () => {
  const byId = getWaystarPayer("marpai");
  assert.equal(byId.id, "marpai");
  assert.equal(byId.portalPayerName, "Marpai health (35245)");
});

test("MARPAI configuration matches Waystar requirements", () => {
  assert.equal(marpaiPayer.id, "marpai");
  assert.equal(marpaiPayer.portalPayerName, "Marpai health (35245)");
  assert.equal(marpaiPayer.serviceTypeCode, "30");
  assert.deepEqual(marpaiPayer.requiredFields, [
    "memberId",
    "patientFirstName",
    "patientLastName",
    "dateOfBirth",
  ]);
});

test("MARPAI uses exact portalPayerName for Waystar payer search", () => {
  assert.deepEqual(payerSearchTerms(marpaiPayer.portalPayerName), [
    "Marpai health (35245)",
  ]);
});

test("MARPAI parseResult extracts active coverage status", () => {
  const result = marpaiPayer.parseResult(
    {
      overallStatus: "Active Coverage",
      coverageStatus: "active",
      payerResponse: "Active",
      subscriber: {
        memberId: "M123456789",
        firstName: "Jane",
        lastName: "Doe",
        dateOfBirth: "01/15/1980",
      },
      sections: [],
    },
    {
      originalIndex: 2,
      rowIndex: 2,
      primaryInsuranceName: "Marpai",
      memberId: "M123456789",
      patientFirstName: "Jane",
      patientLastName: "Doe",
      dateOfBirth: "01/15/1980",
    },
  );

  assert.equal(result.payerId, "marpai");
  assert.equal(result.coverageStatus, "active");
});
