"use strict";

const { createServiceDateDetailExtractor, createServiceDateWorkflow } = require("../../../../workflows/service-date-workflow");
const { extractWellcareDenied, extractWellcarePaid } = require("../../../../pages/claim-detail.page");

module.exports = createServiceDateWorkflow({
  name: "SENTARA HEALTH PLANS",
  payerLabel: "SENTARA HEALTH PLANS",
  fillNonCharmInputProviderIdentifiers: true,
  providerSelectionOptions: {
    allowInputIdentifiersWhenProviderUnavailable: true,
    requireExactTaxIdOption: false,
  },
  extractMatchedRow: createServiceDateDetailExtractor({
    payerLabel: "SENTARA HEALTH PLANS",
    extractPaid: extractWellcarePaid,
    extractDenied: extractWellcareDenied,
  }),
});
