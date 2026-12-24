import assert from "node:assert/strict";
import test from "node:test";
import { parseWaystarEligibilityResult } from "../payers/eligibility-result-parser";
import { formatWaystarCoverageStatus } from "../output";
import { waitForInquiryControls, WaystarSubscriberNotFoundError } from "../portal";

test("normal Active response is preserved regardless of Excel Coverage Status", () => {
  const result = parseWaystarEligibilityResult({
    overallStatus: "ACTIVE COVERAGE",
  }, { originalIndex: 1, raw: { "Coverage Status": "Inactive" } }, "emblem-health");

  assert.equal(result.coverageStatus, "active");
});

test("normal Inactive response is preserved regardless of Excel Coverage Status", () => {
  const result = parseWaystarEligibilityResult({
    overallStatus: "INACTIVE",
  }, { originalIndex: 1, raw: { "Coverage Status": "Active" } }, "emblem-health");

  assert.equal(result.coverageStatus, "inactive");
});

test("Subscriber Not Found response is detected regardless of Excel Active or Inactive", () => {
  const fromActiveExcel = parseWaystarEligibilityResult({
    overallStatus: "Subscriber Not Found",
  }, { originalIndex: 1, raw: { "Coverage Status": "Active" } }, "emblem-health");
  const fromInactiveExcel = parseWaystarEligibilityResult({
    overallStatus: "Subscriber Not Found",
  }, { originalIndex: 2, raw: { "Coverage Status": "Inactive" } }, "emblem-health");

  assert.equal(fromActiveExcel.coverageStatus, "Subscriber Not Found");
  assert.equal(fromInactiveExcel.coverageStatus, "Subscriber Not Found");
  assert.equal(formatWaystarCoverageStatus(fromActiveExcel), "Subscriber Not Found");
  assert.equal(formatWaystarCoverageStatus(fromInactiveExcel), "Subscriber Not Found");
});

test("waitForInquiryControls throws WaystarSubscriberNotFoundError on HTMLResponse.aspx with Subscriber Not Found", async () => {
  const mockPage = {
    isClosed: () => false,
    url: () => "https://eligibility.zirmed.com/Response/3.0/HTMLResponse.aspx",
    mainFrame: () => ({
      locator: () => ({ first: () => ({ isVisible: async () => false }) }),
    }),
    frames: () => [],
    locator: () => ({ innerText: async () => "Eligibility Response: Subscriber Not Found" }),
    waitForTimeout: async () => {},
  } as unknown as Parameters<typeof waitForInquiryControls>[0];

  await assert.rejects(
    () => waitForInquiryControls(mockPage, 500),
    WaystarSubscriberNotFoundError,
  );
});

test("waitForInquiryControls still throws timeout error when payer search controls are missing without Subscriber Not Found", async () => {
  const mockPage = {
    isClosed: () => false,
    url: () => "https://eligibility.zirmed.com/Inquiry/Index.aspx",
    mainFrame: () => ({
      locator: () => ({ first: () => ({ isVisible: async () => false }) }),
    }),
    frames: () => [],
    locator: () => ({ innerText: async () => "Loading..." }),
    waitForTimeout: async () => {},
  } as unknown as Parameters<typeof waitForInquiryControls>[0];

  await assert.rejects(
    () => waitForInquiryControls(mockPage, 100),
    /neither payer search control became visible/,
  );
});
