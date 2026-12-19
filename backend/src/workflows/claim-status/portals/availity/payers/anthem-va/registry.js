"use strict";

const logger = require("../../utils/logger");
const { waitForSearchTabs } = require("../../pages/claim-status-hipaa.page");
const { getClaimStatusFrame } = require("../../pages/navigation.page");
const { runHipaaProviderSearch } = require("../../workflows/shared-claim-workflow");
const serviceDatesWorkflow = require("./tabs/service-date/workflow");

const ANTHEM_VA_PROVIDERS = [
  "POTOMAC HEALTHCARE SOLUTIONS, LLC - 1477934727 - 275080822"
];

async function isServiceDatesTabVisible(page) {
  const frame = await getClaimStatusFrame(page, 5000).catch(() => null);
  if (!frame) return false;
  return frame
    .locator("button[role='tab']:has-text('Service Dates'), a[role='button']:has-text('Service Dates')")
    .first()
    .isVisible({ timeout: 1500 })
    .catch(() => false);
}

async function processClaim(page, row, options = {}) {
  const providerOrder = Array.isArray(options.providerOrder) && options.providerOrder.length
    ? options.providerOrder
    : ANTHEM_VA_PROVIDERS;
  const providerMode = options.providerMode || "providerOrder";
  const serviceDatesFirst = options.tabPriority?.[0] === "serviceDates";
  if (serviceDatesFirst) {
    const serviceDatesAvailable = await isServiceDatesTabVisible(page);
    logger.info(`Anthem-VA configured tab priority detected: service_dates=${serviceDatesAvailable}`);
    if (serviceDatesAvailable) {
      logger.info("Using Anthem-VA workflow: Service Dates tab first from project config.");
      return serviceDatesWorkflow.processClaim(page, row, {
        ...options,
        providerOrder,
        providerMode
      });
    }
  }

  const { hipaaAvailable } = await waitForSearchTabs(page, 5000, { preferHipaa: true });

  if (hipaaAvailable) {
    logger.info("Using Anthem-VA workflow: HIPAA Standard tab first.");
    return runHipaaProviderSearch(page, row, providerOrder, {
      projectId: options.projectId,
      providerMode,
      matchingPolicy: options.matchingPolicy
    });
  }

  logger.info("Anthem-VA HIPAA Standard tab is unavailable; falling back to Service Dates.");
  return serviceDatesWorkflow.processClaim(page, row, {
    ...options,
    providerOrder,
    providerMode
  });
}

module.exports = {
  name: "anthem-va",
  processClaim
};
