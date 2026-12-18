"use strict";

const logger = require("../utils/logger");
const { PROVIDERS } = require("../pages/claim-status-member.page");
const {
  fillServiceDateSearchForm,
  hasUsableValue,
  normalizeMemberId,
  normalizePatientName,
  normalizePatientNameWithoutInitial,
  readServiceDateResultRows,
  selectServiceDateProviderOrFillTaxId,
  selectServiceDateRequestedStatus,
  selectServiceDateTab,
  submitServiceDateSearch,
} = require("../pages/service-dates.page");
const { submitCharmSearchAfterProviderDropdown, trySubmitCharmSearchWithoutProviderDropdown } = require("../pages/charm-provider-search.page");
const { fillInputProviderIdentifiers } = require("../pages/provider-identifiers.page");
const { normalizeMoney, normalizeDateText, waitForSearchResultsToSettle } = require("../pages/results.page");
const { extractInProcess, returnToResults, waitForClaimDetailPage } = require("../pages/claim-detail.page");
const { renderClaimSummary, renderFailedSummary } = require("../services/summary-renderer");
const { buildMatchDetails } = require("../services/match-details");
const { extractBracketedPatientId, patientNamesMatch } = require("../services/patient-identity");

function selectLatestFinalizedMatchedRows(matchedRows, sourceTab, matchLabel) {
  if (matchedRows.length <= 1) {
    return {
      selectedRows: matchedRows[0] ? [matchedRows[0]] : [],
      notes: "",
    };
  }

  const rowsWithFinalizedDate = matchedRows.filter((matchedRow) => matchedRow.finalizedDateValue);
  if (!rowsWithFinalizedDate.length) {
    return {
      selectedRows: matchedRows,
      notes: `${matchedRows.length} ${sourceTab} rows matched ${matchLabel} and all had blank Finalized Date. Extracting all matching rows.`,
    };
  }

  rowsWithFinalizedDate.sort((a, b) => b.finalizedDateValue.getTime() - a.finalizedDateValue.getTime());
  const selectedRow = rowsWithFinalizedDate[0];
  return {
    selectedRows: [selectedRow],
    notes: `${matchedRows.length} ${sourceTab} rows matched ${matchLabel}. Selected latest finalized date ${selectedRow.finalizedDate} for claim ${selectedRow.claimNumber || "blank"}.`,
  };
}

function createServiceDateDetailExtractor(definition) {
  const payerLabel = definition.payerLabel || "Availity";
  const paidExtractor = definition.extractPaid;
  const deniedExtractor = definition.extractDenied;
  const inProcessExtractor = definition.extractInProcess || extractInProcess;

  return async function extractServiceDateMatchedRow(page, matchedRow) {
    logger.info(
      `Preparing to extract ${payerLabel} matched row: claim="${matchedRow.claimNumber}", status="${matchedRow.status.display}", service_date="${matchedRow.serviceDate}", billed="${matchedRow.billedAmount}", member_id="${matchedRow.memberId}"`
    );

    if (matchedRow.status.type === "unsupported") {
      return {
        type: "unsupported",
        claimNumber: matchedRow.claimNumber,
        claimStatus: matchedRow.status.display,
      };
    }

    await matchedRow.row.click();
    logger.info(`Clicked ${payerLabel} matched result row for claim ${matchedRow.claimNumber}. Waiting for detail page.`);
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await waitForClaimDetailPage(page);
    logger.success(`${payerLabel} detail page loaded for claim ${matchedRow.claimNumber}`);

    if (matchedRow.status.type === "in_process") {
      const extracted = await inProcessExtractor(page, matchedRow.status.display);
      extracted.claimNumber = extracted.claimNumber || matchedRow.claimNumber;
      return extracted;
    }

    if (matchedRow.status.type === "paid" && typeof paidExtractor === "function") {
      const extracted = await paidExtractor(page, matchedRow.status.display);
      extracted.claimNumber = extracted.claimNumber || matchedRow.claimNumber;
      return extracted;
    }

    if (matchedRow.status.type === "denied" && typeof deniedExtractor === "function") {
      const extracted = await deniedExtractor(page, matchedRow.status.display);
      extracted.claimNumber = extracted.claimNumber || matchedRow.claimNumber;
      return extracted;
    }

    return {
      type: "unsupported",
      claimNumber: matchedRow.claimNumber,
      claimStatus: matchedRow.status.display,
    };
  };
}

function getServiceDateMatchInputs(rowData, matchingPolicy) {
  const inputDate = normalizeDateText(rowData["Service Date"]);
  const inputDob = normalizeDateText(rowData["Patient DOB"]);
  const inputCharge = normalizeMoney(rowData.Charges);
  const shouldMatchBilledAmount = matchingPolicy.matchBilledAmount !== false
    && (matchingPolicy.matchBilledAmount !== "whenPresent" || Boolean(String(rowData.Charges ?? "").trim()));
  const inputMemberId = hasUsableValue(rowData["Subscriber No"]) ? normalizeMemberId(rowData["Subscriber No"]) : "";
  const inputPatientName = hasUsableValue(rowData["Patient Name"]) ? normalizePatientName(rowData["Patient Name"]) : "";
  const inputPatientId = normalizeMemberId(rowData["Patient ID"]) || extractBracketedPatientId(rowData["Patient Name"]);
  const inputPatientNameWithoutInitial = hasUsableValue(rowData["Patient Name"]) ? normalizePatientNameWithoutInitial(rowData["Patient Name"]) : "";
  const shouldMatchMemberId = matchingPolicy.memberIdMode !== "disabled"
    && (matchingPolicy.memberIdMode !== "whenPresent" || Boolean(inputMemberId));
  const shouldMatchPatientId = Boolean(matchingPolicy.patientIdFallback && inputPatientId);
  const shouldMatchPatientName = Boolean(matchingPolicy.patientNameFallback && !inputMemberId && inputPatientName);

  return {
    inputDate,
    inputDob,
    inputCharge,
    inputMemberId,
    inputPatientId,
    inputPatientName,
    inputPatientNameWithoutInitial,
    shouldMatchBilledAmount,
    shouldMatchMemberId,
    shouldMatchPatientId,
    shouldMatchPatientName,
  };
}

function buildMatchLabel(inputs) {
  const base = inputs.shouldMatchBilledAmount ? "Service Date + Billed Amount" : "Service Date";
  if (inputs.shouldMatchMemberId) return `${base} + Member ID`;
  if (inputs.shouldMatchPatientId) return `${base} + Patient ID`;
  if (inputs.shouldMatchPatientName) return `${base} + Patient Name`;
  return base;
}

function findServiceDateMatches(resultRows, inputs, matchingPolicy, payerLabel, options = {}) {
  let matchLabel = buildMatchLabel(inputs);
  let matchedRows = resultRows.filter((result) => {
    return result.serviceDate === inputs.inputDate
      && (!inputs.shouldMatchBilledAmount || normalizeMoney(result.billedAmount) === inputs.inputCharge)
      && (!inputs.shouldMatchMemberId || normalizeMemberId(result.memberId) === inputs.inputMemberId)
      && (!inputs.shouldMatchPatientId || (normalizeMemberId(result.patientId) || extractBracketedPatientId(result.patientName)) === inputs.inputPatientId)
      && (!inputs.shouldMatchPatientName || normalizePatientName(result.patientName) === inputs.inputPatientName);
  });

  if (matchedRows.length === 0 && matchingPolicy.patientIdFallback && inputs.inputPatientId) {
    logger.info(`No ${payerLabel} Service Dates rows matched Member ID. Applying configured bracketed Patient ID fallback.`);
    matchedRows = resultRows.filter((result) => {
      return result.serviceDate === inputs.inputDate
        && (!inputs.shouldMatchBilledAmount || normalizeMoney(result.billedAmount) === inputs.inputCharge)
        && (normalizeMemberId(result.patientId) || extractBracketedPatientId(result.patientName)) === inputs.inputPatientId;
    });
    matchLabel = `${inputs.shouldMatchBilledAmount ? "Service Date + Billed Amount" : "Service Date"} + Patient ID`;
  }

  if (matchedRows.length === 0 && matchingPolicy.patientNameFallback && inputs.inputMemberId && inputs.inputPatientName) {
    logger.info(`No ${payerLabel} Service Dates rows matched Member ID. Applying configured Patient Name fallback.`);
    matchedRows = resultRows.filter((result) => {
      return result.serviceDate === inputs.inputDate
        && (!inputs.shouldMatchBilledAmount || normalizeMoney(result.billedAmount) === inputs.inputCharge)
        && normalizePatientName(result.patientName) === inputs.inputPatientName;
    });
    matchLabel = `${inputs.shouldMatchBilledAmount ? "Service Date + Billed Amount" : "Service Date"} + Patient Name`;
  }

  if (matchedRows.length === 0 && matchingPolicy.patientNameWithoutInitialFallback && inputs.inputPatientNameWithoutInitial) {
    logger.info(`No ${payerLabel} Service Dates rows matched exact Patient Name. Applying configured trailing-initial fallback.`);
    matchedRows = resultRows.filter((result) => {
      return result.serviceDate === inputs.inputDate
        && (!inputs.shouldMatchBilledAmount || normalizeMoney(result.billedAmount) === inputs.inputCharge)
        && normalizePatientNameWithoutInitial(result.patientName) === inputs.inputPatientNameWithoutInitial;
    });
    matchLabel = `${inputs.shouldMatchBilledAmount ? "Service Date + Billed Amount" : "Service Date"} + Patient Name without initial`;
  }

  if (matchedRows.length === 0 && matchingPolicy.fuzzyPatientNameFallback && inputs.inputPatientName && typeof options.fuzzyPatientNameMatches === "function") {
    logger.info(`No ${payerLabel} Service Dates rows matched patient name without trailing initial. Applying configured fuzzy Patient Name fallback.`);
    matchedRows = resultRows.filter((result) => {
      return result.serviceDate === inputs.inputDate
        && (!inputs.shouldMatchBilledAmount || normalizeMoney(result.billedAmount) === inputs.inputCharge)
        && options.fuzzyPatientNameMatches(options.inputPatientNameRaw || "", result.patientName);
    });
    matchLabel = `${inputs.shouldMatchBilledAmount ? "Service Date + Billed Amount" : "Service Date"} + fuzzy Patient Name words`;
  }

  return { matchedRows, matchLabel };
}

function buildMismatchReason(rowData, resultSummary, resultRows, provider, sourceTab, inputs, matchingPolicy, matchLabel) {
  const returnedCount = resultSummary.total ?? (resultRows.length || "unknown");
  const dateMatchedRows = resultRows.filter((result) => result.serviceDate === inputs.inputDate);
  const nameMatchedRows = matchingPolicy.requirePatientName
    ? dateMatchedRows.filter((result) => patientNamesMatch(rowData["Patient Name"], result.patientName))
    : dateMatchedRows;
  const billedMatchedRows = inputs.shouldMatchBilledAmount
    ? nameMatchedRows.filter((result) => normalizeMoney(result.billedAmount) === inputs.inputCharge)
    : nameMatchedRows;
  const dobMismatch = matchingPolicy.requirePatientDob && nameMatchedRows.length
    && !nameMatchedRows.some((result) => inputs.inputDob && result.patientDob === inputs.inputDob);
  const mismatchDetail = !dateMatchedRows.length
    ? `Service Date mismatch for input ${rowData["Service Date"] || "blank"}.`
    : !nameMatchedRows.length
      ? "Patient Name mismatch. No claim details extracted."
      : inputs.shouldMatchBilledAmount && !billedMatchedRows.length
        ? `Billed Amount mismatch for input Charges ${rowData.Charges || "blank"}.`
        : matchingPolicy.reportCombinedMemberPatientMismatch && inputs.inputMemberId && inputs.inputPatientName
          ? `Member ID and Patient Name mismatch for input Member ID ${rowData["Subscriber No"] || "blank"} and Patient Name ${rowData["Patient Name"] || "blank"}.`
          : matchLabel.includes("Member ID")
            ? `Member ID mismatch for input ${rowData["Subscriber No"] || "blank"}.`
            : matchLabel.includes("Patient Name")
              ? `Patient Name mismatch for input ${rowData["Patient Name"] || "blank"}.`
              : `No matching ${sourceTab} row found.`;

  return [
    `Portal returned ${returnedCount} rows in ${sourceTab} for provider ${provider}. ${dobMismatch ? "Patient DOB was missing or did not match." : mismatchDetail}`,
    resultSummary.portalAlertMessage,
  ].filter(Boolean).join("\n");
}

async function processServiceDateResults(page, row, provider, resultSummary, options = {}) {
  const sourceTab = options.sourceTab || "Service Dates";
  const payerLabel = options.payerLabel || "Availity";
  const resultRows = options.resultRows || [];
  const matchingPolicy = options.matchingPolicy || {};
  const inputs = getServiceDateMatchInputs(row.data, matchingPolicy);

  resultRows.forEach((result) => {
    logger.info(
      `Parsed ${payerLabel} Service Dates row ${result.index + 1}: service_date="${result.serviceDate}", billed="${result.billedAmount}", normalized_billed="${normalizeMoney(result.billedAmount)}", member_id="${result.memberId}", patient_name="${result.patientName}", finalized_date="${result.finalizedDate}", claim="${result.claimNumber}", status="${result.status?.display || ""}"`
    );
  });

  const nameMatchedRows = matchingPolicy.requirePatientName
    ? resultRows.filter((result) => patientNamesMatch(row.data["Patient Name"], result.patientName))
    : resultRows;
  const eligibleRows = matchingPolicy.requirePatientDob
    ? nameMatchedRows.filter((result) => inputs.inputDate && inputs.inputDob && result.patientDob === inputs.inputDob)
    : nameMatchedRows;
  const { matchedRows, matchLabel: criteria } = findServiceDateMatches(eligibleRows, inputs, matchingPolicy, payerLabel, {
    fuzzyPatientNameMatches: options.fuzzyPatientNameMatches,
    inputPatientNameRaw: row.data["Patient Name"],
  });
  const matchLabel = `${criteria}${matchingPolicy.requirePatientName ? " + Patient Name" : ""}${matchingPolicy.requirePatientDob ? " + DOB" : ""}`;
  logger.info(`Matched ${matchedRows.length} ${payerLabel} Service Dates result row(s) by ${matchLabel}`);
  const matchDetails = buildMatchDetails({
    sourceTab,
    provider,
    rowData: row.data,
    resultRows,
    matchedRows,
    matchLabel,
    requirePatientDob: matchingPolicy.requirePatientDob,
  });

  if (matchedRows.length === 0) {
    const mismatchReason = buildMismatchReason(row.data, resultSummary, resultRows, provider, sourceTab, inputs, matchingPolicy, matchLabel);
    logger.warn(mismatchReason);
    return {
      status: "failed",
      summaries: [renderFailedSummary(mismatchReason)],
      matchCount: 0,
      provider,
      sourceTab,
      matchDetails,
      notes: mismatchReason,
    };
  }

  const selectMatchedRows = options.selectMatchedRows || selectLatestFinalizedMatchedRows;
  const selection = selectMatchedRows(matchedRows, sourceTab, matchLabel);
  if (selection.notes) {
    logger.info(selection.notes);
  }

  if (!selection.selectedRows.length) {
    return {
      status: "failed",
      summaries: [renderFailedSummary(selection.notes)],
      matchCount: matchedRows.length,
      provider,
      sourceTab,
      matchDetails,
      notes: selection.notes,
    };
  }

  const summaries = [];
  const details = [];
  for (const matchedRow of selection.selectedRows) {
    const extracted = await options.extractMatchedRow(page, matchedRow, sourceTab);
    const summaryContext = {
      ...extracted,
      payerName: row.data["Payer Name"] || "",
      patientName: matchedRow.patientName || "",
      patientIdentityMatchStatus: matchingPolicy.requirePatientDob ? "Patient name and DOB matched" : "",
      matchMethod: matchLabel,
      serviceDate: matchedRow.serviceDate || "",
      finalizedDate: matchedRow.finalizedDate || "",
      claimNumber: extracted.claimNumber || matchedRow.claimNumber || "",
      claimStatus: extracted.claimStatus || matchedRow.status?.display || "",
    };
    details.push(summaryContext);
    summaries.push(renderClaimSummary(summaryContext));

    if (extracted.type !== "unsupported") {
      await returnToResults(page);
    }
  }

  return {
    status: "success",
    summaries: [summaries.join("\n\n")],
    details,
    matchCount: matchedRows.length,
    provider,
    sourceTab,
    matchDetails,
    notes: [resultSummary.portalAlertMessage, selection.notes].filter(Boolean).join("\n"),
  };
}

async function runServiceDateProviderSearch(page, row, options = {}) {
  const payerLabel = options.payerLabel || "Availity";
  const providerOrder = Array.isArray(options.providerOrder) && options.providerOrder.length
    ? options.providerOrder
    : PROVIDERS;
  const searchWithProvider = options.searchWithProvider || createServiceDateProviderSearch(options);
  const readResultRows = options.readResultRows || readServiceDateResultRows;

  let lastProviderFailure = "";
  for (const provider of providerOrder) {
    await searchWithProvider(page, provider, row.data, options);

    logger.info(`Waiting up to 5 seconds for ${provider} ${payerLabel} Service Dates results to settle`);
    const resultSummary = await waitForSearchResultsToSettle(page, 5000);
    logger.info(
      `${payerLabel} Service Dates provider ${provider} result summary: heading="${resultSummary.headingText || "not found"}", total=${resultSummary.total ?? "unknown"}, rows=${resultSummary.resultRowCount ?? "unknown"}, no_results_message=${resultSummary.noResultsMessageVisible}, alert="${resultSummary.portalAlertMessage || ""}"`
    );

    const resultRows = await readResultRows(page, options.projectId, options.matchingPolicy?.requirePatientDob);
    if (resultSummary.hasPortalAlert && resultRows.length === 0) {
      logger.warn(`${payerLabel} Service Dates provider ${provider} returned portal alert without claim rows: ${resultSummary.portalAlertMessage}`);
      lastProviderFailure = `Provider ${provider}: ${resultSummary.portalAlertMessage}`;
      continue;
    }

    if (resultRows.length === 0) {
      logger.warn(`${payerLabel} Service Dates provider ${provider} returned no claim rows. Trying next provider if available.`);
      lastProviderFailure = `Provider ${provider}: no claim rows returned.`;
      continue;
    }

    return processServiceDateResults(page, row, provider, resultSummary, {
      ...options,
      resultRows,
    });
  }

  return {
    status: "failed",
    summaries: [renderFailedSummary(lastProviderFailure || `Claim not found in ${payerLabel} Service Dates tab for matching Service Date, Charges, and Member ID.`)],
    matchCount: 0,
    provider: providerOrder.join(", "),
    sourceTab: "Service Dates",
    notes: lastProviderFailure
      ? `Searched ${payerLabel} Service Dates providers: ${providerOrder.join(", ")}. Last provider failure: ${lastProviderFailure}`
      : `Searched ${payerLabel} Service Dates providers: ${providerOrder.join(", ")}. No matching Service Date + Charges + Member ID found.`,
  };
}

function createServiceDateProviderSearch(definition = {}) {
  const payerLabel = definition.payerLabel || "Availity";
  const baseFillSearchForm = definition.fillSearchForm || fillServiceDateSearchForm;
  const submitSearch = (targetPage) => submitServiceDateSearch(targetPage, payerLabel);

  async function fillSearchForm(targetPage, rowData) {
    await baseFillSearchForm(targetPage, rowData);
    if (definition.requestedStatusValue) {
      await selectServiceDateRequestedStatus(targetPage, definition.requestedStatusValue, payerLabel);
    }
  }

  return async function searchServiceDateProvider(page, providerName, rowData, options = {}) {
    logger.info(`${payerLabel} Service Dates provider attempt: ${providerName}`);
    await selectServiceDateTab(page, payerLabel);

    const charmContext = `Charm ${payerLabel} Service Dates`;
    if (await trySubmitCharmSearchWithoutProviderDropdown(page, rowData, {
      projectId: options.projectId,
      context: charmContext,
      logger,
      providerMode: options.providerMode,
      fillSearchForm,
      submitSearch,
    })) return;

    if (options.projectId === "charm" && options.providerMode === "none") {
      throw new Error(`${charmContext} providerMode "none" skips Select a Provider, but required provider fields could not be filled directly from claim data.`);
    }

    await selectServiceDateProviderOrFillTaxId(page, providerName, rowData, {
      ...options,
      ...(definition.providerSelectionOptions || {}),
      payerLabel,
      logger,
    });

    if (await submitCharmSearchAfterProviderDropdown(page, rowData, {
      projectId: options.projectId,
      context: charmContext,
      logger,
      providerMode: options.providerMode,
      providerDropdownSelected: true,
      fillSearchForm,
      submitSearch,
    })) return;

    if (definition.fillNonCharmInputProviderIdentifiers && options.projectId !== "charm") {
      await fillInputProviderIdentifiers(page, rowData, {
        charmRequiredOnly: false,
        logger,
      });
    }

    await fillSearchForm(page, rowData);
    await submitSearch(page);
  };
}

function createServiceDateWorkflow(definition) {
  const searchWithProvider = definition.searchWithProvider || createServiceDateProviderSearch(definition);

  async function processClaim(page, row, options = {}) {
    logger.info(`Using ${definition.payerLabel} workflow: Service Dates tab only.`);
    return runServiceDateProviderSearch(page, row, {
      ...options,
      ...definition,
      searchWithProvider,
    });
  }

  return {
    name: definition.name,
    processClaim,
  };
}

module.exports = {
  createServiceDateDetailExtractor,
  createServiceDateProviderSearch,
  createServiceDateWorkflow,
  processServiceDateResults,
  runServiceDateProviderSearch,
  selectLatestFinalizedMatchedRows,
};
