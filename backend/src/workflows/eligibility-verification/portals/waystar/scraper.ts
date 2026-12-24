import type { Browser, BrowserContext, Page } from "playwright-core";
import { launchAutomationBrowser } from "@/backend/src/core/browser";
import { closeAutomationResources } from "@/backend/src/core/runtime-config";
import type { AutomationRunner } from "../../../types";
import type { EligibilityInputRow, EligibilityResult, EligibilityRunInput } from "../../types";
import { findWaystarCredentialsForPayer, readWaystarCredentialProfiles } from "./credentials";
import { readWaystarEligibilityWorkbook } from "./input";
import { getWaystarPayer } from "./payer-registry";
import { loginToWaystar, submitWaystarInquiry } from "./portal";
import { captureWaystarLoginErrorScreenshot } from "./login-diagnostics";
import { buildWaystarOutputWorkbook, formatWaystarCoverageStatus, formatWaystarInsuranceType, sanitizeWaystarErrorMessage } from "./output";
import { createEligibilityServiceSnapshots } from "../../partial-output";
import { parseEligibilityProjectId, scopeEligibilityInputFile } from "../../projects";
import { getWaystarPayerProjectConfig, getWaystarProjectConfig } from "./config/projects";

const WAYSTAR_ROW_RETRY_LIMIT = 2;

function requireFile(formData: FormData, key: string, label: string): File {
  const value = formData.get(key);
  if (!(value instanceof File) || value.size === 0) {
    throw new Error(`${label} is required.`);
  }
  return value;
}

export function createWaystarRunner(): AutomationRunner<EligibilityRunInput> {
  return {
    workflowId: "eligibility-verification",
    portalId: "waystar",
    name: "Waystar Eligibility Verification",
    validateInput(input) {
      if (!(input instanceof FormData)) {
        throw new Error("Waystar eligibility input must be multipart form data.");
      }
      const projectId = parseEligibilityProjectId(input.get("projectId"));
      return {
        inputFile: requireFile(input, "inputFile", "Eligibility input file"),
        credentialFile: requireFile(input, "credentialFile", "Credential file"),
        projectId,
      };
    },
    async run(input, context) {
      const projectConfig = getWaystarProjectConfig(input.projectId);
      const scopedInputFile = await scopeEligibilityInputFile(input.inputFile, input.projectId, {
        requireProjectColumn: projectConfig.requireInputProjectColumn,
      });
      const routing = await readWaystarEligibilityWorkbook(scopedInputFile, input.credentialFile, projectConfig);
      const credentialProfiles = await readWaystarCredentialProfiles(input.credentialFile);
      await context.log({ level: "info", message: `Eligibility project selected: ${input.projectId === "minimax" ? "Minimax" : "MedRevenu"}.`, eventName: "eligibility_project_selected", meta: { projectId: input.projectId } });
      await context.emit({
        type: "progress",
        completed: 0,
        total: routing.totalRows,
      });
      await context.log({
        level: "info",
        message: `Detected payer column "${routing.payerHeader}" with ${routing.totalRows} rows.`,
        eventName: "eligibility_started",
      });

      for (const batch of routing.batches) {
        await context.log({
          level: "info",
          message: `Routed ${batch.rows.length} row(s) to ${batch.payerName}.`,
          eventName: "eligibility_payer_batch",
          meta: { payerId: batch.payerId, rowCount: batch.rows.length },
        });
      }

      if (routing.unsupportedRows.length > 0) {
        await context.log({
          level: "warn",
          message: `${routing.unsupportedRows.length} row(s) have an empty or unsupported insurance name.`,
          eventName: "eligibility_unsupported_payer",
          meta: { rowIndices: routing.unsupportedRows.map((row) => row.rowIndex) },
        });
      }
      let completed = routing.unsupportedRows.length;
      let failureCount = routing.unsupportedRows.length;
      const inputRows = new Map<number, EligibilityInputRow>(
        routing.batches.flatMap((batch) => batch.rows).map((row) => [row.originalIndex, row]),
      );
      const results = new Map<number, EligibilityResult>();
      const rowsWithMissingData = new Set<number>();
      const rowErrors = new Map<number, string>(
        routing.unsupportedRows.map((row) => [
          row.rowIndex,
          `Unsupported or empty payer "${row.insuranceName || "blank"}".`,
        ]),
      );
      const publishSnapshot = createEligibilityServiceSnapshots(context,
        { inputFile: scopedInputFile, rows: inputRows, results, errors: rowErrors },
        options => buildWaystarOutputWorkbook({ ...options, projectId: input.projectId }));
      const errorReportLines = routing.unsupportedRows.map((row) =>
        `Row ${row.rowIndex}: unsupported or empty payer "${row.insuranceName || "blank"}".`,
      );
      for (const unsupportedRow of routing.unsupportedRows) {
        await context.emit({
          type: "eligibility_waystar_result",
          rowIndex: unsupportedRow.rowIndex,
          update: {
            __rowKey: String(unsupportedRow.rowIndex),
            __payer: unsupportedRow.insuranceName || "Unknown",
            __error: `Row ${unsupportedRow.rowIndex}: unsupported or empty payer "${unsupportedRow.insuranceName || "blank"}".`,
            "Coverage Status": "error",
            "Eff Date": "",
            "End Date": "",
            "Other Ins": "",
            "Other Ins Eff Date": "",
            "Relationship to Subscriber": "",
            "Plan Type": "",
            "Bot Insurance Type": "",
          },
        });
      }
      if (completed > 0) {
        await context.emit({ type: "progress", completed, total: routing.totalRows });
        await publishSnapshot();
      }
      let browser: Browser | null = null;
      let browserContext: BrowserContext | null = null;
      let page: Page | null = null;
      let activeLoginIdentity: string | null = null;

      try {
        payerBatches: for (const batch of routing.batches) {
          const payer = getWaystarPayer(batch.payerId, input.projectId);
          const payerProjectConfig = getWaystarPayerProjectConfig(projectConfig, payer.id);
          if (payer.id === "marpai") {
            console.log(`[MARPAI-DIAG] starting batch`, {
              payerId: payer.id,
              portalPayerName: payerProjectConfig.portalPayerName ?? payer.portalPayerName,
              rowCount: batch.rows.length,
            });
          }
          const credentials = findWaystarCredentialsForPayer(credentialProfiles, payer, input.projectId, {
            allowUnscopedCredentials: projectConfig.allowUnscopedCredentials,
          });
          if (!credentials) {
            failureCount += batch.rows.length;
            completed = Math.min(completed + batch.rows.length, routing.totalRows);
            const message = `No matching Waystar credential row was found for ${payer.name}.`;
            const expectedCredential = payer.credentialProject
              ? `Portal=Waystar, Project=${payer.credentialProject}, and Payer=${payer.name}`
              : `Portal=Waystar and Payer=${payer.name}`;
            for (const row of batch.rows) {
              rowErrors.set(row.originalIndex, message);
              await context.emit({
                type: "eligibility_waystar_result",
                rowIndex: row.originalIndex,
                update: toWaystarLiveError(payer.name, row, message),
              });
            }
            await context.log({
              level: "error",
              message: `No matching Waystar credential row was found for ${payer.name}. Add a row with ${expectedCredential}.`,
              eventName: "eligibility_credentials_not_found",
              meta: { payerId: payer.id, rowCount: batch.rows.length },
            });
            errorReportLines.push(`${payer.name}: no matching credential row. Expected ${expectedCredential}.`);
            await context.emit({ type: "progress", completed, total: routing.totalRows });
            await publishSnapshot();
            continue;
          }

          try {
            const loginIdentity = `${credentials.loginUrl}\u0000${credentials.username}`;
            if (!page || page.isClosed() || !browserContext || activeLoginIdentity !== loginIdentity) {
              await closeAutomationResources({
                browser,
                context: browserContext,
                page,
                log: (message) => context.log({ level: "debug", message, eventName: "eligibility_browser_cleanup" }),
              });
              const session = await launchAutomationBrowser();
              browser = session.browser;
              browserContext = session.context;
              page = await browserContext.newPage();
              await loginToWaystar(page, credentials, { robustAdditionalAuthentication: true });
              activeLoginIdentity = loginIdentity;
              await context.log({
                level: "info",
                message: `Waystar login completed for ${payer.name} using its matching credential row.`,
                eventName: "eligibility_waystar_login_complete",
                meta: { payerId: payer.id, credentialPayer: credentials.payer },
              });
            } else {
              await context.log({
                level: "debug",
                message: `Reusing the active Waystar login for ${payer.name}.`,
                eventName: "eligibility_waystar_session_reused",
                meta: { payerId: payer.id, credentialPayer: credentials.payer },
              });
            }

            const timeoutRetryCounts = new Map<number, number>();
            const sessionRetryCounts = new Map<number, number>();
            const fieldRetryCounts = new Map<number, number>();
            for (let rowPosition = 0; rowPosition < batch.rows.length; rowPosition += 1) {
              const row = batch.rows[rowPosition];
              const retryRows = new Set([...timeoutRetryCounts.keys(), ...sessionRetryCounts.keys(), ...fieldRetryCounts.keys()]);
              const pendingRetries = [...retryRows].filter((index) => !results.has(index) && !rowErrors.has(index)).length;
              await context.emit({ type: "progress", completed, total: routing.totalRows, currentRow: row.originalIndex,
                payerName: payer.name, pendingRetries, stage: retryRows.has(row.originalIndex) ? "retrying" : "processing" });
              if (context.isCancelled?.()) {
                await context.log({
                  level: "warn",
                  message: "Eligibility run cancellation requested. Creating an Excel file from completed rows.",
                  eventName: "eligibility_cancel_requested",
                });
                break payerBatches;
              }

              try {
                const resolvedPortalPayerName = payerProjectConfig.portalPayerName ?? payer.portalPayerName;
                await context.log({
                  level: "debug",
                  message: `Starting ${payer.name} eligibility row ${row.originalIndex} (${resolvedPortalPayerName}).`,
                  rowIndex: row.originalIndex,
                  eventName: "eligibility_row_started",
                  meta: {
                    rowNumber: row.originalIndex,
                    resolvedPayerId: payer.id,
                    portalPayerName: resolvedPortalPayerName,
                  },
                });
                ensureRequiredFields(row, payer.requiredFields);
                let payload = await submitWaystarInquiry({
                  page,
                  credentials,
                  payerName: payerProjectConfig.portalPayerName ?? payer.portalPayerName,
                  serviceTypeCode: payer.serviceTypeCode,
                  patientLookupCode: payer.patientLookupCode,
                  projectConfig: payerProjectConfig,
                  isCancelled: context.isCancelled,
                  onWaiting: (elapsedSeconds) => context.log({
                    level: "info",
                    message: `${payer.name} row ${row.originalIndex} is still waiting for the payer response (${elapsedSeconds}s).`,
                    rowIndex: row.originalIndex,
                    eventName: "eligibility_waystar_waiting_for_payer",
                  }),
                  row,
                });
                let result = applyWaystarResultDefaults(payer.parseResult(payload, row), row, {
                  excelProviderName: excelProviderName(row, credentials),
                });
                if (input.projectId === "medrevenue" && payer.id === "medicare") {
                  result = applyMedRevenueMedicareResultMappings(result);
                }
                if (input.projectId === "medrevenue" && (payer.id === "bcbs-ppo" || payer.id === "blue-shield")) {
                  result = applyMedRevenueBlueCrossResultMappings(result);
                }
                if (isRetryablePayerError(result) && input.projectId === "medrevenue" && payer.id === "medicare") {
                  for (const lookupCode of ["9", "49"]) {
                    if (!isRetryablePayerError(result)) break;
                    const payerResponse = describePayerError(result);
                    await context.log({
                      level: "warn",
                      message: `${payer.name} eligibility row ${row.originalIndex} needs a different lookup. Retrying with Look Up By option ${lookupCode}.`,
                      rowIndex: row.originalIndex,
                      eventName: "eligibility_row_retry_medicare_lookup",
                      meta: { lookupCode },
                    });
                    await page.waitForTimeout(3000);
                    payload = await submitWaystarInquiry({
                      page,
                      credentials,
                      payerName: payerProjectConfig.portalPayerName ?? payer.portalPayerName,
                      serviceTypeCode: payer.serviceTypeCode,
                      patientLookupCode: lookupCode,
                      projectConfig: payerProjectConfig,
                      isCancelled: context.isCancelled,
                      onWaiting: (elapsedSeconds) => context.log({
                        level: "info",
                        message: `${payer.name} row ${row.originalIndex} lookup ${lookupCode} retry is still waiting for the payer response (${elapsedSeconds}s).`,
                        rowIndex: row.originalIndex,
                        eventName: "eligibility_waystar_waiting_for_payer",
                      }),
                      row,
                    });
                    result = applyWaystarResultDefaults(payer.parseResult(payload, row), row, {
                      excelProviderName: excelProviderName(row, credentials),
                    });
                    if (input.projectId === "medrevenue") {
                      result = applyMedRevenueMedicareResultMappings(result);
                    }
                  }
                } else if (isRetryablePayerError(result)) {
                  const payerResponse = describePayerError(result);
                  await context.log({
                    level: "warn",
                    message: `${payer.name} eligibility row ${row.originalIndex} needs another response attempt. Waiting and retrying the verified inquiry once.`,
                    rowIndex: row.originalIndex,
                    eventName: "eligibility_row_retry_failed_at_payer",
                  });
                  await page.waitForTimeout(5000);
                  payload = await submitWaystarInquiry({
                    page,
                    credentials,
                    payerName: payerProjectConfig.portalPayerName ?? payer.portalPayerName,
                    serviceTypeCode: payer.serviceTypeCode,
                    patientLookupCode: payer.patientLookupCode,
                    projectConfig: payerProjectConfig,
                    isCancelled: context.isCancelled,
                    onWaiting: (elapsedSeconds) => context.log({
                      level: "info",
                      message: `${payer.name} row ${row.originalIndex} retry is still waiting for the payer response (${elapsedSeconds}s).`,
                      rowIndex: row.originalIndex,
                      eventName: "eligibility_waystar_waiting_for_payer",
                    }),
                    row,
                  });
                  result = applyWaystarResultDefaults(payer.parseResult(payload, row), row, {
                    excelProviderName: excelProviderName(row, credentials),
                  });
                  if (input.projectId === "medrevenue" && payer.id === "medicare") {
                    result = applyMedRevenueMedicareResultMappings(result);
                  }
                  if (input.projectId === "medrevenue" && (payer.id === "bcbs-ppo" || payer.id === "blue-shield")) {
                    result = applyMedRevenueBlueCrossResultMappings(result);
                  }
                }
                if (input.projectId === "medrevenue") {
                  result = applyMedRevenueIpaResultMapping(result, payload);
                  const services = payload.fullPayerResponse?.otherCoverageServiceTypes;
                  if (services !== undefined) {
                    result = { ...result, metadata: { ...result.metadata, medRevenueOutputServiceType: services.join("; ") } };
                  }
                }
                if (input.projectId === "medrevenue" && ["umr", "aetna"].includes(payer.id) && !result.effectiveDate) {
                  const label = payer.id === "umr" ? "Benefit Begin Date" : "Eligibility Begin Date";
                  const section = payer.id === "umr" ? "Other Coverage Information" : "Subscriber Coverage Information";
                  await context.log({ level: "warn", eventName: "eligibility_effective_date_missing", rowIndex: row.originalIndex,
                    message: `${payer.name} row ${row.originalIndex}: response extraction could not read ${label}; Eff Date remains blank. Please retain this row's portal response for inspection.` });
                  errorReportLines.push(`${payer.name} row ${row.originalIndex}: ${label} was not captured from ${section}; Eff Date is blank.`);
                }
                results.set(row.originalIndex, result);
                await context.emit({
                  type: "eligibility_waystar_result",
                  rowIndex: row.originalIndex,
                  update: toWaystarLiveResult(payer.name, row, result),
                });
                if (payer.id === "luminare-health") {
                  const normalizeDiagStatus = (value: unknown): string => {
                    const text = String(value ?? "").toLowerCase();
                    if (text.includes("subscriber not found")) return "Subscriber Not Found";
                    if (text.includes("failed at payer")) return "Failed at Payer";
                    if (text.includes("inactive")) return "Inactive";
                    if (text.includes("active")) return "Active";
                    if (text.includes("error")) return "Error";
                    return text.trim() ? "Other" : "Empty";
                  };
                  const normalizeSectionTitle = (value: unknown): string => {
                    const text = String(value ?? "").toLowerCase();
                    if (text.includes("health benefit plan")) return "Health Benefit Plan Coverage";
                    if (text.includes("subscriber coverage")) return "Subscriber Coverage Information";
                    if (text.includes("subscriber information")) return "Subscriber Information";
                    if (text.includes("patient information")) return "Patient Information";
                    if (text.includes("other coverage")) return "Other Coverage Information";
                    if (text.includes("payer response")) return "Payer Response";
                    return text.trim() ? "Other Section" : "Empty";
                  };
                  const rawPayload = payload as {
                    overallStatus?: unknown;
                    sectionStatuses?: Array<{ title?: unknown; status?: unknown }>;
                    healthBenefitPlanCoverage?: Record<string, unknown>;
                  } | null;
                  const sections = rawPayload?.sectionStatuses ?? [];
                  await context.log({
                    level: "info",
                    eventName: "luminare_diagnostic",
                    rowIndex: row.originalIndex,
                    message: `Luminare diagnostic row ${row.originalIndex}`,
                    meta: {
                      rowIndex: row.originalIndex,
                      overallStatus: normalizeDiagStatus(rawPayload?.overallStatus),
                      sectionCount: sections.length,
                      sections: sections.map((s) => ({
                        title: normalizeSectionTitle(s?.title),
                        status: normalizeDiagStatus(s?.status),
                      })),
                      hasHealthBenefitPlanCoverage: Boolean(
                        rawPayload?.healthBenefitPlanCoverage &&
                        Object.keys(rawPayload.healthBenefitPlanCoverage).length > 0
                      ),
                      parsedCoverageStatus: String(result.coverageStatus ?? ""),
                      isSubscriberNotFound: String(result.coverageStatus ?? "") === "Subscriber Not Found",
                      pageCount: page.context().pages().length,
                      frameCount: page.frames().length,
                    },
                  });
                }
                if (payer.id === "aetna-medicare") {
                  const normalizeDiagStatus = (value: unknown): string => {
                    const text = String(value ?? "").toLowerCase();
                    if (text.includes("subscriber not found")) return "Subscriber Not Found";
                    if (text.includes("failed at payer")) return "Failed at Payer";
                    if (text.includes("inactive")) return "Inactive";
                    if (text.includes("active")) return "Active";
                    if (text.includes("error")) return "Error";
                    return text.trim() ? "Other" : "Empty";
                  };
                  const normalizeSectionTitle = (value: unknown): string => {
                    const text = String(value ?? "").toLowerCase();
                    if (text.includes("health benefit plan")) return "Health Benefit Plan Coverage";
                    if (text.includes("subscriber coverage")) return "Subscriber Coverage Information";
                    if (text.includes("subscriber information")) return "Subscriber Information";
                    if (text.includes("patient information")) return "Patient Information";
                    if (text.includes("other coverage")) return "Other Coverage Information";
                    if (text.includes("payer response")) return "Payer Response";
                    return text.trim() ? "Other Section" : "Empty";
                  };
                  const rawPayload = payload as {
                    overallStatus?: unknown;
                    sectionStatuses?: Array<{ title?: unknown; status?: unknown }>;
                    healthBenefitPlanCoverage?: Record<string, unknown>;
                  } | null;
                  const sections = rawPayload?.sectionStatuses ?? [];
                  await context.log({
                    level: "info",
                    eventName: "aetna_medicare_diagnostic",
                    rowIndex: row.originalIndex,
                    message: `Aetna Medicare diagnostic row ${row.originalIndex}`,
                    meta: {
                      rowIndex: row.originalIndex,
                      overallStatus: normalizeDiagStatus(rawPayload?.overallStatus),
                      sectionCount: sections.length,
                      sections: sections.map((s) => ({
                        title: normalizeSectionTitle(s?.title),
                        status: normalizeDiagStatus(s?.status),
                      })),
                      hasHealthBenefitPlanCoverage: Boolean(
                        rawPayload?.healthBenefitPlanCoverage &&
                        Object.keys(rawPayload.healthBenefitPlanCoverage).length > 0
                      ),
                      parsedCoverageStatus: String(result.coverageStatus ?? ""),
                      isSubscriberNotFound: String(result.coverageStatus ?? "") === "Subscriber Not Found",
                      pageCount: page.context().pages().length,
                      frameCount: page.frames().length,
                    },
                  });
                }
                const extraction = describeEligibilityExtraction(result);
                if (extraction.missing.length > 0) {
                  rowsWithMissingData.add(row.originalIndex);
                  errorReportLines.push(
                    `${payer.name} row ${row.originalIndex}: Waystar's response did not contain values for: ${extraction.missing.join(", ")}. ` +
                    `Data extracted: ${extraction.extracted.join(", ") || "none"}.`,
                  );
                }
                await context.log({
                  level: extraction.missing.length > 0 ? "warn" : "info",
                  message:
                    `${payer.name} eligibility row ${row.originalIndex} completed with ${result.coverageStatus} coverage. ` +
                    `Extracted: ${extraction.extracted.join(", ") || "none"}. ` +
                    `Not fetched: ${extraction.missing.join(", ") || "none"}.`,
                  rowIndex: row.originalIndex,
                  eventName: "eligibility_row_completed",
                  meta: {
                    payerId: payer.id,
                    extractedFields: extraction.extracted,
                    missingFields: extraction.missing,
                  },
                });
              } catch (error) {
                let message = error instanceof Error ? error.message : "Unknown Waystar eligibility automation error.";
                if (context.isCancelled?.()) {
                  await context.log({
                    level: "warn",
                    message: "Eligibility cancellation received while waiting for the payer. Creating the partial output now.",
                    eventName: "eligibility_cancel_requested",
                  });
                  break payerBatches;
                }
                const sessionRetries = sessionRetryCounts.get(row.originalIndex) ?? 0;
                if (isWaystarSessionLoginError(message) && sessionRetries < WAYSTAR_ROW_RETRY_LIMIT) {
                  sessionRetryCounts.set(row.originalIndex, sessionRetries + 1);
                  try {
                    await recoverWaystarSession(page, credentials);
                    batch.rows.push(row);
                    await context.log({
                      level: "warn",
                      message: `${payer.name} eligibility row ${row.originalIndex} was redirected to login. Restored the Waystar session and deferred the row for retry ${sessionRetries + 1} of ${WAYSTAR_ROW_RETRY_LIMIT}.`,
                      rowIndex: row.originalIndex,
                      eventName: "eligibility_waystar_session_restored",
                    });
                    continue;
                  } catch (recoveryError) {
                    const recoveryMessage = recoveryError instanceof Error
                      ? recoveryError.message
                      : "Unknown Waystar re-login error.";
                    message = `${message} Automatic Waystar re-login failed: ${recoveryMessage}`;
                  }
                }
                const fieldRetries = fieldRetryCounts.get(row.originalIndex) ?? 0;
                if ((isWaystarInquiryFieldError(message) || (input.projectId === "medrevenue" && message.startsWith("Waystar payer changed or was not selected."))) && fieldRetries < WAYSTAR_ROW_RETRY_LIMIT) {
                  fieldRetryCounts.set(row.originalIndex, fieldRetries + 1);
                  await closeWaystarInquiryWindows(page);
                  batch.rows.push(row);
                  await context.log({
                    level: "warn",
                    message: `${payer.name} eligibility row ${row.originalIndex} had a field reset by Waystar. Reopening a clean inquiry window and deferring the row for retry ${fieldRetries + 1} of ${WAYSTAR_ROW_RETRY_LIMIT}.`,
                    rowIndex: row.originalIndex,
                    eventName: "eligibility_row_deferred_field_reset",
                  });
                  continue;
                }
                const timeoutRetries = timeoutRetryCounts.get(row.originalIndex) ?? 0;
                if (isWaystarInquiryTimeout(message) && timeoutRetries < WAYSTAR_ROW_RETRY_LIMIT) {
                  timeoutRetryCounts.set(row.originalIndex, timeoutRetries + 1);
                  await closeWaystarInquiryWindows(page);
                  batch.rows.push(row);
                  await context.log({
                    level: "warn",
                    message: `${payer.name} eligibility row ${row.originalIndex} timed out at the payer. Deferred until the remaining rows finish for retry ${timeoutRetries + 1} of ${WAYSTAR_ROW_RETRY_LIMIT}.`,
                    rowIndex: row.originalIndex,
                    eventName: "eligibility_row_deferred_timeout",
                  });
                  continue;
                }
                failureCount += 1;
                const safeMessage = safeWaystarDiagnostic(message);
                await context.log({
                  level: "error",
                  message: `${payer.name} eligibility row ${row.originalIndex} failed; no eligibility data was extracted. Reason: ${safeMessage}`,
                  rowIndex: row.originalIndex,
                  eventName: "eligibility_row_failed",
                  meta: {
                    rowNumber: row.originalIndex,
                    insuranceName: payer.name,
                    resolvedPayerId: batch.payerId,
                    handlerId: payer.id,
                    failureStage: safeMessage,
                  },
                });
                errorReportLines.push(
                  `${payer.name} row ${row.originalIndex}: no eligibility data was fetched because the row failed: ${safeMessage}`,
                );
                rowErrors.set(row.originalIndex, safeMessage);
                await context.emit({
                  type: "eligibility_waystar_result",
                  rowIndex: row.originalIndex,
                  update: toWaystarLiveError(payer.name, row, safeMessage),
                });
              }

              completed = Math.min(completed + 1, routing.totalRows);
              await context.emit({ type: "progress", completed, total: routing.totalRows, payerName: payer.name,
                pendingRetries: [...retryRows].filter((index) => !results.has(index) && !rowErrors.has(index)).length });
              await publishSnapshot();
              await closeWaystarInquiryWindows(page);
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : "Waystar payer login failed.";
            const safeMessage = safeWaystarDiagnostic(message);
            const unresolvedRows = Array.from(
              new Map(batch.rows.map((row) => [row.originalIndex, row])).values(),
            ).filter((row) => !results.has(row.originalIndex) && !rowErrors.has(row.originalIndex));
            failureCount += unresolvedRows.length;
            completed = Math.min(completed + unresolvedRows.length, routing.totalRows);
            for (const row of unresolvedRows) {
              rowErrors.set(row.originalIndex, safeMessage);
              await context.emit({
                type: "eligibility_waystar_result",
                rowIndex: row.originalIndex,
                update: toWaystarLiveError(payer.name, row, safeMessage),
              });
            }
            errorReportLines.push(`${payer.name}: batch failed before row processing: ${safeMessage}`);
            await context.log({
              level: "error",
              message: `${payer.name} batch failed before row processing: ${safeMessage}`,
              eventName: "eligibility_payer_batch_failed",
              meta: { payerId: payer.id },
            });
            const loginScreenshot = page ? await captureWaystarLoginErrorScreenshot(page) : null;
            if (loginScreenshot) {
              await context.emit({
                type: "error_screenshot",
                index: -1,
                filename: `waystar-${payer.id}-authentication-error.jpg`,
                image: loginScreenshot.toString("base64"),
                mimeType: "image/jpeg",
              });
            }
            await context.emit({ type: "progress", completed: Math.min(completed, routing.totalRows), total: routing.totalRows });
            await publishSnapshot();
          }

        }
        const cancelled = context.isCancelled?.() === true;
        const unresolvedRows = Array.from(inputRows.values()).filter((row) =>
          !results.has(row.originalIndex) && !rowErrors.has(row.originalIndex)
        );
        if (unresolvedRows.length > 0) {
          const message = cancelled
            ? "Eligibility run was cancelled before this row was processed."
            : "Eligibility row was not processed before output was created.";
          failureCount += unresolvedRows.length;
          for (const row of unresolvedRows) {
            rowErrors.set(row.originalIndex, message);
            errorReportLines.push(`Waystar row ${row.originalIndex}: ${message}`);
            await context.emit({
              type: "eligibility_waystar_result",
              rowIndex: row.originalIndex,
              update: toWaystarLiveError("Waystar", row, message),
            });
          }
          await context.log({
            level: "error",
            message: `${unresolvedRows.length} Waystar eligibility row(s) reached output creation without a result or row error.`,
            eventName: "eligibility_unresolved_rows_marked_failed",
            meta: { rows: unresolvedRows.map((row) => row.originalIndex) },
          });
        }
        const output = await buildWaystarOutputWorkbook({
          inputFile: scopedInputFile,
          rows: inputRows,
          results,
          errors: rowErrors,
          projectId: input.projectId,
        });
        await context.emit({
          type: "file_download",
          filename: cancelled ? "waystar-eligibility-partial-output.xlsx" : "waystar-eligibility-output.xlsx",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          base64: output.toString("base64"),
        });
        await context.log({
          level: "info",
          message: cancelled
            ? `Created partial Waystar eligibility output with ${results.size} completed row(s).`
            : `Created Waystar eligibility output workbook with ${results.size} completed row(s).`,
          eventName: cancelled ? "eligibility_partial_output_created" : "eligibility_output_created",
        });

        if (failureCount > 0 || rowsWithMissingData.size > 0) {
          const report = [
            "Waystar eligibility error report",
            `Generated: ${new Date().toISOString()}`,
            `Total rows: ${routing.totalRows}`,
            `Failed or unsupported rows: ${failureCount}`,
            `Completed rows with data not fetched: ${rowsWithMissingData.size}`,
            "",
            ...errorReportLines,
          ].join("\n");
          await context.emit({
            type: "file_download",
            filename: "waystar-eligibility-error-report.txt",
            mimeType: "text/plain",
            base64: Buffer.from(report, "utf8").toString("base64"),
          });
          if (failureCount > 0 && !cancelled) {
            throw new Error(`Eligibility verification finished with ${failureCount} failed or unsupported row(s). Review the errors below.`);
          }
        }
      } finally {
        await closeAutomationResources({
          browser,
          context: browserContext,
          page,
          log: (message) =>
            context.log({
              level: "debug",
              message,
              eventName: "eligibility_browser_cleanup",
            }),
        });
      }
    },
  };
}

export function applyMedRevenueIpaResultMapping(
  result: EligibilityResult,
  payload: { healthBenefitPlanCoverage?: { planType?: string }; general?: { ipa?: string } },
): EligibilityResult {
  const planType = payload.healthBenefitPlanCoverage?.planType ?? "";
  const isHmo = /\bHMO\b|\bHealth Maintenance Organization\b/i.test(planType);
  return { ...result, ipa: isHmo ? payload.general?.ipa?.trim() || undefined : undefined };
}

export function applyMedRevenueMedicareResultMappings(result: EligibilityResult): EligibilityResult {
  const fullResponse = result.metadata?.fullPayerResponse;
  if (!fullResponse || typeof fullResponse !== "object") return result;
  const response = fullResponse as Record<string, unknown>;

  const eligibilityDate = findResponseValue(response.subscriberCoverageInformation, "Eligibility Date");
  const medicarePartBCoverage = response.medicarePartBCoverage;
  const medicarePartBEffectiveDate = findResponseValue(medicarePartBCoverage, "Effective Date");
  const medicarePartBTerminationDate = findResponseValue(medicarePartBCoverage, "Termination Date");
  const medicarePartBStatus = findResponseStatus(medicarePartBCoverage);
  const medicareDateOfDeath = String(response.medicareDateOfDeath ?? "").match(/\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/)?.[0] ?? "";
  const prescriptionDrugCoverage = findResponseBlockByTitle(
    response.otherCoverageInformation,
    "Medicare Prescription Drug Coverage",
  );
  const prescriptionPayer = findResponseValue(prescriptionDrugCoverage, "Payer");
  const prescriptionBenefitDate = findResponseValue(prescriptionDrugCoverage, "Benefit Date");
  const prescriptionServiceType = findResponseValue(prescriptionDrugCoverage, "Service Type");
  const alcoholismSection = findResponseBlockByTitle(response.sections, "Alcoholism");
  const alcoholismMedicarePartBPlanDate = findResponseValue(alcoholismSection, "Plan Date");

  return {
    ...result,
    effectiveDate: medicarePartBEffectiveDate || eligibilityDate || result.effectiveDate,
    terminationDate: medicarePartBTerminationDate || result.terminationDate,
    planDate: alcoholismMedicarePartBPlanDate || result.planDate,
    planStatus: medicarePartBStatus || result.planStatus,
    otherInsurance: prescriptionPayer || result.otherInsurance,
    otherInsuranceEffectiveDate: prescriptionBenefitDate || result.otherInsuranceEffectiveDate,
    metadata: {
      ...(result.metadata ?? {}),
      ...(medicarePartBStatus ? { medRevenueMedicarePartBStatus: medicarePartBStatus } : {}),
      medRevenueMedicareDateOfDeathStatus: medicareDateOfDeath ? "Dead" : "-",
      ...(medicareDateOfDeath ? { medRevenueMedicareDateOfDeath: medicareDateOfDeath } : {}),
      ...(prescriptionServiceType ? { medRevenuePrescriptionDrugServiceType: prescriptionServiceType } : {}),
    },
  };
}

export function applyMedRevenueBlueCrossResultMappings(result: EligibilityResult): EligibilityResult {
  const fullResponse = result.metadata?.fullPayerResponse;
  if (!fullResponse || typeof fullResponse !== "object") return result;
  const secondaryCoverage = (fullResponse as Record<string, unknown>).secondaryCoverageInformation;
  const coverageDescription = findResponseValue(secondaryCoverage, "Coverage Description");
  const cobDate = findResponseValue(secondaryCoverage, "COB Date");
  const groupOrPolicyNumber = findResponseValue(secondaryCoverage, "Group or Policy Number");
  const serviceType = findResponseValue(secondaryCoverage, "Service Type");

  return {
    ...result,
    metadata: {
      ...(result.metadata ?? {}),
      ...(coverageDescription ? { medRevenueSecondaryCoverageDescription: coverageDescription } : {}),
      ...(cobDate ? { medRevenueSecondaryCobDate: cobDate } : {}),
      ...(groupOrPolicyNumber ? { medRevenueSecondaryGroupOrPolicyNumber: groupOrPolicyNumber } : {}),
      ...(serviceType ? { medRevenueSecondaryServiceType: serviceType } : {}),
      ...(serviceType ? { medRevenueOutputServiceType: serviceType } : {}),
    },
  };
}

function findResponseBlockByTitle(value: unknown, expectedTitle: string): unknown {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const match = findResponseBlockByTitle(entry, expectedTitle);
      if (match) return match;
    }
    return undefined;
  }
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (String(record.title ?? "").trim().toLowerCase().includes(expectedTitle.toLowerCase())) return record;
  for (const nested of Object.values(record)) {
    const match = findResponseBlockByTitle(nested, expectedTitle);
    if (match) return match;
  }
  return undefined;
}

function findResponseValue(value: unknown, expectedLabel: string): string {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const match = findResponseValue(entry, expectedLabel);
      if (match) return match;
    }
    return "";
  }
  if (!value || typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  const fields = record.fields;
  if (fields && typeof fields === "object") {
    for (const [label, fieldValue] of Object.entries(fields as Record<string, unknown>)) {
      if (label.trim().toLowerCase() === expectedLabel.toLowerCase()) return String(fieldValue ?? "").trim();
    }
  }
  if (String(record.label ?? "").trim().toLowerCase() === expectedLabel.toLowerCase()) {
    return String(record.value ?? "").trim();
  }
  for (const nested of Object.values(record)) {
    const match = findResponseValue(nested, expectedLabel);
    if (match) return match;
  }
  return "";
}

function findResponseStatus(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const status = String((value as Record<string, unknown>).status ?? "").trim();
  return status;
}

function toWaystarLiveResult(
  payerName: string,
  row: EligibilityInputRow,
  result: EligibilityResult,
): Record<string, string> {
  return {
    __rowKey: String(row.originalIndex),
    __payer: payerName,
    __error: "",
    "Coverage Status": formatWaystarCoverageStatus(result),
    "Eff Date": result.effectiveDate || "",
    "End Date": result.terminationDate || "",
    "Other Ins": result.otherInsurance || "",
    "Other Ins Eff Date": result.otherInsuranceEffectiveDate || "",
    "Relationship to Subscriber": result.relationshipToSubscriber || "",
    "Plan Type": result.planType || "",
    "Bot Insurance Type": formatWaystarInsuranceType(result.insuranceType, result.planType),
  };
}

function toWaystarLiveError(
  payerName: string,
  row: EligibilityInputRow,
  message: string,
): Record<string, string> {
  return {
    __rowKey: String(row.originalIndex),
    __payer: payerName,
    __error: `${payerName} row ${row.originalIndex}: ${sanitizeWaystarErrorMessage(message)}`,
    "Coverage Status": "error",
    "Eff Date": "",
    "End Date": "",
    "Other Ins": "",
    "Other Ins Eff Date": "",
    "Relationship to Subscriber": row.relationshipToSubscriber || "Self",
    "Plan Type": "",
    "Bot Insurance Type": "",
  };
}const ELIGIBILITY_RESULT_FIELDS: Array<{
  label: string;
  hasValue: (result: EligibilityResult) => boolean;
}> = [
  { label: "Coverage Status", hasValue: (result) => result.coverageStatus !== "unknown" && result.coverageStatus !== "error" },
  { label: "Plan Type", hasValue: (result) => Boolean(result.planType) },
  { label: "Plan Name", hasValue: (result) => Boolean(result.planName) },
  { label: "Plan Status", hasValue: (result) => Boolean(result.planStatus) },
  { label: "Effective Date", hasValue: (result) => Boolean(result.effectiveDate) },
  { label: "Termination Date", hasValue: (result) => Boolean(result.terminationDate) },
  { label: "Premium Paid End Date", hasValue: (result) => Boolean(result.premiumPaidEndDate) },
  { label: "Insurance Type", hasValue: (result) => Boolean(result.insuranceType) },
  { label: "Patient Name", hasValue: (result) => Boolean(result.patientName) },
  { label: "Relationship to Subscriber", hasValue: (result) => Boolean(result.relationshipToSubscriber) },
  { label: "Address", hasValue: (result) => Boolean(result.address) },
  { label: "Member ID", hasValue: (result) => Boolean(result.memberId) },
  { label: "Date of Birth", hasValue: (result) => Boolean(result.dateOfBirth) },
  { label: "Sex", hasValue: (result) => Boolean(result.sex) },
  { label: "Group Number", hasValue: (result) => Boolean(result.groupNumber) },
  { label: "Plan Date", hasValue: (result) => Boolean(result.planDate) },
  { label: "Primary Care Provider", hasValue: (result) => Boolean(result.primaryCareProvider) },
  { label: "IPA", hasValue: (result) => Boolean(result.ipa) },
  { label: "Coverage Description", hasValue: (result) => Boolean(result.coverageDescription) },
  { label: "Coinsurance", hasValue: (result) => Boolean(result.coinsurance) },
  { label: "Copay", hasValue: (result) => Boolean(result.copay) },
  { label: "Deductible", hasValue: (result) => Boolean(result.deductible) },
  { label: "Deductible Met", hasValue: (result) => Boolean(result.deductibleMet) },
  { label: "Out of Pocket", hasValue: (result) => Boolean(result.outOfPocket) },
  { label: "Out of Pocket Met", hasValue: (result) => Boolean(result.outOfPocketMet) },
  { label: "Network", hasValue: (result) => Boolean(result.inOutNetwork) },
  { label: "Benefits", hasValue: (result) => result.benefits.length > 0 },
];

export function describeEligibilityExtraction(result: EligibilityResult): {
  extracted: string[];
  missing: string[];
} {
  if (result.payerId === "blue-shield") {
    return describeEligibilityExtraction({ ...result, payerId: "bcbs-ppo" });
  }
  if ((result.payerId === "medicare" || result.payerId === "railroad-medicare" || result.payerId === "amerigroup-wellpoint" || result.payerId === "bcbs-ppo" || result.payerId === "cigna-open-access-plus" || result.payerId === "cigna-healthcare-ppo" || result.payerId === "baycare-plus-medicare-advantage" || result.payerId === "aetna" || result.payerId === "aetna-open-access" || result.payerId === "aetna-life-insurance" || result.payerId === "aetna-pos" || result.payerId === "aetna-medicare-ppo" || result.payerId === "united-healthcare-all-states" || result.payerId === "golden-rule-uhc" || result.payerId === "surest-uhc" || result.payerId === "aarp-medicare-complete" || result.payerId === "umr" || result.payerId === "humana-medicare-ppo" || result.payerId === "av-med" || result.payerId === "luminare-health" || result.payerId === "medishare" || result.payerId === "nyship-empire-plan" || result.payerId === "emblem-health" || result.payerId === "priority-health" || result.payerId === "healthscope" || result.payerId === "freedom-life-insurance" || result.payerId === "aetna-medicare" || result.payerId === "aetna-meritain")) {
    const fields = [
      { label: "Coverage Status", value: result.coverageStatus === "active" || result.coverageStatus === "inactive", required: true },
      { label: "Eff Date", value: Boolean(result.effectiveDate), required: false },
      { label: "End Date", value: Boolean(result.terminationDate), required: false },
      { label: "Other Ins", value: Boolean(result.otherInsurance), required: false },
      { label: "Other Ins Eff Date", value: Boolean(result.otherInsuranceEffectiveDate), required: false },
      { label: "Relationship to Subscriber", value: Boolean(result.relationshipToSubscriber), required: true },
      { label: "Plan Type", value: Boolean(result.planType), required: result.payerId !== "healthscope" },
      { label: "Bot Insurance Type", value: Boolean(result.insuranceType), required: result.payerId !== "healthscope" },
    ];
    return {
      extracted: fields.filter((field) => field.value).map((field) => field.label),
      missing: fields.filter((field) => field.required && !field.value).map((field) => field.label),
    };
  }

  const extracted: string[] = [];
  const missing: string[] = [];
for (const field of ELIGIBILITY_RESULT_FIELDS) {
    if (field.hasValue(result)) {
      extracted.push(field.label);
      continue;
    }
    if (
      (field.label === "Effective Date" || field.label === "Termination Date") &&
      result.coverageStatus !== "inactive"
    ) {
      continue;
    }
    missing.push(field.label);
  }
  return { extracted, missing };
}

export function applyWaystarResultDefaults(
  result: EligibilityResult,
  row: EligibilityInputRow,
  options: { excelProviderName?: string } = {},
): EligibilityResult {
  const usesExcelProvider = result.payerId === "aetna" || result.payerId === "aetna-open-access" || result.payerId === "aetna-life-insurance" || result.payerId === "aetna-pos";
  const isSubscriberNotFound = String(result.coverageStatus ?? "") === "Subscriber Not Found";
  return {
    ...result,
    relationshipToSubscriber: isSubscriberNotFound
      ? result.relationshipToSubscriber
      : result.relationshipToSubscriber || row.relationshipToSubscriber || "Self",
    ...(usesExcelProvider
      ? { primaryCareProvider: options.excelProviderName?.trim() || undefined }
      : {}),
  };
}

/**
 * Aetna's Primary Care Provider output comes from the uploaded Excel provider
 * information, not from the payer response card. Never reuse the provider name
 * as an IPA; IPA is extracted from its own response label.
 */
function excelProviderName(
  row: EligibilityInputRow,
  credentials: { providerName?: string },
): string | undefined {
  const raw = (row.raw ?? {}) as Record<string, unknown>;
  const header = Object.keys(raw).find((candidate) =>
    /^(?:provider|provider name|primary care provider|pcp)$/i.test(candidate.trim()),
  );
  const rowValue = header ? String(raw[header] ?? "").trim() : "";
  return rowValue || credentials.providerName?.trim() || undefined;
}
function isRetryablePayerError(result: EligibilityResult): boolean {
  if (result.coverageStatus === "active" || result.coverageStatus === "inactive") return false;
  const response = `${result.coverageStatus || ""} ${result.planStatus || ""}`.toLowerCase();
  return result.coverageStatus === "error" ||
    result.coverageStatus === "unknown" ||
    response.includes("failed at payer") ||
    response.includes("subscriber not found");
}
function describePayerError(result: EligibilityResult): string {
  const response = String(result.planStatus || "").trim();
  return response || `${result.coverageStatus || "unknown"} payer response`;
}
function isWaystarInquiryFieldError(message: string): boolean {
  const normalized = message.toLowerCase();
  return normalized.includes("did not fill correctly") ||
    normalized.includes("inquiry field") && normalized.includes("was not visible") ||
    normalized.includes("inquiry fields were not present on the page before submit");
}
function isWaystarSessionLoginError(message: string): boolean {
  return message.toLowerCase().includes("waystar session returned to the login page");
}

export function safeWaystarDiagnostic(message: string): string {
  const normalized = message.toLowerCase();
  if (normalized.includes("opened a browser challenge")) return "Waystar opened a browser challenge after login.";
  if (normalized.includes("opened an access denied page")) return "Waystar opened an access denied page after login.";
  if (normalized.includes("returned to the login form")) return "Waystar returned to the login form after sign in.";
  if (normalized.includes("remained on the profile update page")) return "Waystar remained on the profile update page after login.";
  if (normalized.includes("remained on the additional authentication page")) return "Waystar remained on the additional authentication page after Verify.";
  if (normalized.includes("home opened but eligibility navigation")) return "Waystar home opened but Eligibility navigation was unavailable.";
  if (normalized.includes("opened an unrecognized page")) return "Waystar opened an unrecognized page after login.";
  if (normalized.includes("additional authentication question is not configured")) return "Waystar security question has no configured answer.";
  if (normalized.includes("trust this device option remained selected")) return "Waystar Trust this device option could not be cleared.";
  if (normalized.includes("rejected the configured verification answer")) return "Waystar rejected the configured verification answer.";
  if (normalized.includes("displayed an answer validation error")) return "Waystar displayed an answer validation error.";
  if (normalized.includes("verify action received no response")) return "Waystar Verify action received no response.";
  if (normalized.includes("verify action did not become enabled")) return "Waystar Verify action did not become enabled.";
  if (normalized.includes("#btnverify") || normalized.includes("#verifybutton")) return "Waystar Verify button was unavailable.";
  if (normalized.includes("verification answer is empty")) return "Waystar configured verification answer is empty.";
  if (normalized.includes("verification answer field did not retain")) return "Waystar verification answer field changed the entered text.";
  if (normalized.includes("verification answer") && normalized.includes("did not fill correctly")) return "Waystar verification answer field did not accept input.";
  if (normalized.includes("did not show the additional authentication page")) return "Waystar did not open an authentication page after login.";
  if (normalized.includes("#ddlstccode") || normalized.includes("service type")) return "Waystar Service Type selection failed.";
  if (normalized.includes("#submitinquiry") || normalized.includes("submit inquiry")) return "Waystar Submit Inquiry action failed.";
  if (normalized.includes("#sbrid") || normalized.includes("member id")) return "Waystar Member ID entry failed.";
  if (normalized.includes("#dob") || normalized.includes("date of birth")) return "Waystar Date of Birth entry failed.";
  if (normalized.includes("#fname") || normalized.includes("first name")) return "Waystar First Name entry failed.";
  if (normalized.includes("#lname") || normalized.includes("last name")) return "Waystar Last Name entry failed.";
  if (normalized.includes("authentication") || normalized.includes("verification answer")) return "Waystar authentication failed.";
  if (normalized.includes("look up by")) return "Waystar Look Up By selection failed.";
  if (normalized.includes("provider") || normalized.includes("#ddlprov")) return "Waystar provider selection failed.";
  if (normalized.includes("relationship to subscriber")) return "Waystar relationship to subscriber selection failed.";
  if (normalized.includes("profile update")) return "Waystar profile update prompt blocked inquiry.";
  if (normalized.includes("inquiry window") || normalized.includes("inquiry controls") || normalized.includes("inquiry fields were not present") || normalized.includes("payer search control")) {
    return "Waystar inquiry page controls did not load.";
  }
  if (normalized.includes("payer changed")) return "Waystar payer changed before submit.";
  if (normalized.includes("exact payer suggestion") || normalized.includes("was not found in the dde payer dropdown") || normalized.includes("did not return the exact payer") || normalized.includes("payer selection did not activate")) {
    return "Waystar payer selection failed (payer not found or not selectable).";
  }
  if (normalized.includes("payer")) return "Waystar payer selection or response failed.";
  if (normalized.includes("timeout") || normalized.includes("timed out")) return "Waystar eligibility step timed out.";
  return "Waystar eligibility step failed.";
}

export async function closeWaystarInquiryWindows(page: Page): Promise<void> {
  if (page.isClosed()) return;
  try {
    const secondaryPages = page.context().pages().filter((candidate) => candidate !== page && !candidate.isClosed());
    await Promise.all(secondaryPages.map((candidate) => candidate.close().catch(() => {})));
  } catch {
    // Ignore errors when context/pages are already closing.
  }
}
async function recoverWaystarSession(page: Page, credentials: Parameters<typeof loginToWaystar>[1]): Promise<void> {
  if (page.isClosed()) {
    throw new Error("The main Waystar page was closed.");
  }

  await closeWaystarInquiryWindows(page);
  await loginToWaystar(page, credentials, { robustAdditionalAuthentication: true });
}
export function isWaystarInquiryTimeout(message: string): boolean {
  const normalized = message.toLowerCase();
  return normalized.includes("eligibility inquiry timed out at the payer") ||
    normalized.includes("eligibility inquiry timed out while waiting for the payer response");
}function isBatchBlockingError(message: string): boolean {
  const normalized = message.toLowerCase();
  return [
    "payer selection did not activate",
    "provider field did not become active",
    "waiting for locator('#ddlprov",
    "payer control was not found",
    "inquiry controls",
  ].some((fragment) => normalized.includes(fragment));
}

function ensureRequiredFields(row: EligibilityInputRow, requiredFields: string[]): void {
  const missingFields = requiredFields.filter((field) => {
    switch (field) {
      case "memberId":
        return !row.memberId && !row.subscriberId;
      case "patientFirstName":
        return !row.patientFirstName;
      case "patientLastName":
        return !row.patientLastName;
      case "dateOfBirth":
        return !row.dateOfBirth;
      default:
        return !String((row.raw as Record<string, unknown>)[field] ?? "").trim();
    }
  });

  if (missingFields.length > 0) {
    throw new Error(`Missing required eligibility fields: ${missingFields.join(", ")}.`);
  }
}

