import test from "node:test";
import assert from "node:assert/strict";
import { closeWaystarInquiryWindows, isWaystarInquiryTimeout } from "../scraper";

test("isWaystarInquiryTimeout recognizes payer timeout messages", () => {
  assert.equal(isWaystarInquiryTimeout("Waystar eligibility inquiry timed out at the payer."), true);
  assert.equal(isWaystarInquiryTimeout("Waystar eligibility inquiry timed out while waiting for the payer response."), true);
  assert.equal(isWaystarInquiryTimeout("Waystar payer selection failed."), false);
});

test("closeWaystarInquiryWindows safely handles closed main page", async () => {
  const closedPage = {
    isClosed: () => true,
    context: () => {
      throw new Error("Target page, context or browser has been closed");
    },
  } as unknown as Parameters<typeof closeWaystarInquiryWindows>[0];

  await assert.doesNotReject(() => closeWaystarInquiryWindows(closedPage));
});

test("closeWaystarInquiryWindows closes secondary pages without throwing if one fails", async () => {
  let closedSecondary = false;
  const mainPage = {
    isClosed: () => false,
    context: () => ({
      pages: () => [
        mainPage,
        {
          isClosed: () => false,
          close: async () => {
            closedSecondary = true;
          },
        },
        {
          isClosed: () => false,
          close: async () => {
            throw new Error("already closed");
          },
        },
      ],
    }),
  } as unknown as Parameters<typeof closeWaystarInquiryWindows>[0];

  await closeWaystarInquiryWindows(mainPage);
  assert.equal(closedSecondary, true);
});
