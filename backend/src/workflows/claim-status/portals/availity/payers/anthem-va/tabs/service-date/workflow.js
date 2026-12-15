"use strict";

const { createServiceDateDetailExtractor, createServiceDateWorkflow } = require("../../../../workflows/service-date-workflow");
const {
  extractWellcareDenied: extractAnthemCaDenied,
  extractWellcarePaid: extractAnthemCaPaid
} = require("../../../../pages/claim-detail.page");

module.exports = createServiceDateWorkflow({
  name: "anthem-va",
  payerLabel: "Anthem-VA",
  fillNonCharmInputProviderIdentifiers: false,
  providerSelectionOptions: {
    allowInputIdentifiersWhenProviderUnavailable: false,
    requireExactTaxIdOption: false,
  },
  extractMatchedRow: createServiceDateDetailExtractor({ payerLabel: "Anthem-VA", extractPaid: extractAnthemCaPaid, extractDenied: extractAnthemCaDenied }),
});


