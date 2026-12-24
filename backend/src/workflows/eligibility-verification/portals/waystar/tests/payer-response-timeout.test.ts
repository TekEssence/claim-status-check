import test from "node:test";
import assert from "node:assert/strict";
import type { Frame, Page } from "playwright-core";
import {
  WAYSTAR_PAYER_RESPONSE_TIMEOUT_MS,
  waitForWaystarEligibilityOutcome,
} from "../portal";
import { isWaystarInquiryTimeout } from "../scraper";
import {
  activeResponseFrame,
  clearResponseFrame,
  rememberResponseFrame,
} from "../frame-discovery";

test("WAYSTAR_PAYER_RESPONSE_TIMEOUT_MS is set to 40 seconds", () => {
  assert.equal(WAYSTAR_PAYER_RESPONSE_TIMEOUT_MS, 40_000);
});

test("waitForWaystarEligibilityOutcome returns stalled on timeout without closing the page", async () => {
  let pageClosed = false;
  const fakeFrame = {
    isDetached: () => false,
    name: () => "",
    url: () => "https://portal.waystar.com/inquiry",
    evaluate: async () => ({
      state: "waiting",
      overallStatus: "",
      sectionStatuses: "",
      sectionHeaderCount: 0,
      hasCoverageDetails: false,
      bodyLength: 120,
    }),
  } as unknown as Frame;

  const fakePage = {
    url: () => "https://portal.waystar.com/inquiry",
    mainFrame: () => fakeFrame,
    isClosed: () => pageClosed,
    frames: () => [fakeFrame],
    waitForTimeout: async () => {},
    close: async () => {
      pageClosed = true;
    },
  } as unknown as Page;

  const outcome = await waitForWaystarEligibilityOutcome(fakePage, 15);
  assert.equal(outcome, "stalled");
  assert.equal(pageClosed, false);
});

test("isWaystarInquiryTimeout does not classify the 40-second payer response timeout as retryable", () => {
  assert.equal(isWaystarInquiryTimeout("Payer response timed out after 40 seconds."), false);
  assert.equal(isWaystarInquiryTimeout("Waystar eligibility inquiry timed out at the payer."), true);
  assert.equal(isWaystarInquiryTimeout("Waystar eligibility inquiry timed out while waiting for the payer response."), true);
  assert.equal(isWaystarInquiryTimeout("Invalid member ID"), false);
});

test("40-second payer response timeout records row failure and immediately continues to the next row", () => {
  const rows = [
    { originalIndex: 2, patient: "Row 2" },
    { originalIndex: 3, patient: "Row 3" },
  ];
  const processedOrder: number[] = [];
  const rowErrors = new Map<number, string>();
  const timeoutRetryCounts = new Map<number, number>();
  const WAYSTAR_ROW_RETRY_LIMIT = 2;

  for (const row of rows) {
    processedOrder.push(row.originalIndex);
    if (row.originalIndex === 2) {
      const message = "Payer response timed out after 40 seconds.";
      const timeoutRetries = timeoutRetryCounts.get(row.originalIndex) ?? 0;
      if (isWaystarInquiryTimeout(message) && timeoutRetries < WAYSTAR_ROW_RETRY_LIMIT) {
        timeoutRetryCounts.set(row.originalIndex, timeoutRetries + 1);
        rows.push(row);
        continue;
      }
      rowErrors.set(row.originalIndex, message);
    }
  }

  assert.deepEqual(processedOrder, [2, 3]);
  assert.equal(rowErrors.get(2), "Payer response timed out after 40 seconds.");
  assert.equal(timeoutRetryCounts.size, 0);
});

test("clearResponseFrame clears any remembered response frame to prevent stale responses", async () => {
  const fakeFrame = {
    isDetached: () => false,
    url: () => "https://portal.waystar.com/response",
  } as unknown as Frame;
  const fakePage = {
    frames: () => [fakeFrame],
  } as unknown as Page;

  await rememberResponseFrame(fakePage, fakeFrame);
  assert.equal(activeResponseFrame(fakePage), fakeFrame);

  clearResponseFrame(fakePage);
  assert.equal(activeResponseFrame(fakePage), undefined);
});
