import type { BrowserContext, Locator, Page } from "playwright-core";
import { WAYSTAR_SELECTORS } from "./selectors";
import type { WaystarCredentials, WaystarSecurityQuestion } from "./credentials";
import type { EligibilityInputRow } from "../../types";
import { normalizeWaystarDate } from "./dates";
import { extractWaystarResponseDates } from "./payers/response-dates";
import { extractMedRevenueUhcOtherCoverage } from "./payers/united-healthcare-all-states/medrevenue-other-coverage";
import { installBrowserEvalHelpers } from "@/backend/src/core/playwright-browser-eval-helpers";
import type { WaystarPayerProjectConfig } from "./config/projects";

export type WaystarBenefitEntry = {
  type?: string;
  value?: string;
  placeOfService?: string;
  payerNote?: string;
  includedProviderSpecialties?: string;
};

export type WaystarBenefitSection = {
  network?: string;
  coverageLevel?: string;
  entries: WaystarBenefitEntry[];
};

export type WaystarInquiryPayload = {
  effectiveDateDiagnostic?: string;
  overallStatus: string;
  sectionStatuses: Array<{ title: string; status: string }>;
  subscriberInformation?: {
    patientName?: string;
    address?: string;
    memberId?: string;
    dateOfBirth?: string;
    sex?: string;
  };
  patientInformation?: {
    patientName?: string;
    address?: string;
    dateOfBirth?: string;
    sex?: string;
    relationshipToSubscriber?: string;
  };
  subscriberCoverageInformation?: {
    groupNumber?: string;
    planDate?: string;
    planNetworkName?: string;
    planSponsor?: string;
    planBeginDate?: string;
    planEndDate?: string;
    premiumPaidToDateEnd?: string;
    insuranceType?: string;
    otherInsurance?: string;
    otherInsuranceEffectiveDate?: string;
  };
  general?: { primaryCareProvider?: string; ipa?: string };
  healthBenefitPlanCoverage?: {
    coverageDescription?: string;
    eligibilityBeginDate?: string;
    eligibilityEndDate?: string;
    planStatus?: string;
    planType?: string;
    planSponsor?: string;
    benefitBeginDate?: string;
    general?: { coverageDescription?: string };
    benefitSections?: WaystarBenefitSection[];
  };
  professionalOffice?: WaystarBenefitSection[];
  fullPayerResponse?: {
    subscriberInformation?: unknown;
    subscriberCoverageInformation?: unknown;
    otherCoverageInformation?: unknown;
    otherCoverageServiceTypes?: string[];
    medicarePartBCoverage?: unknown;
    medicareDateOfDeath?: string;
    uhcOtherCoveragePayerBlocks?: import("./payers/united-healthcare-all-states/medrevenue-other-coverage").UhcOtherCoverageBlock[];
    generalInformation?: unknown;
    sections?: unknown;
    secondaryCoverageInformation?: unknown;
  };
};

const WAYSTAR_PAYER_SUGGESTION_SELECTOR = [
  "ul.ui-autocomplete li:visible",
  "li.ui-menu-item:visible",
  ".ui-autocomplete li:visible",
].join(", ");

const authenticatedWaystarContexts = new WeakSet<BrowserContext>();
const cardSwipeAutoClosePages = new WeakSet<Page>();
const reminderAutoDismissPages = new WeakSet<Page>();

export type WaystarLoginOptions = {
  robustAdditionalAuthentication?: boolean;
};

/**
 * Transition trace. Logs the elapsed time at each awaiting stage between a
 * payer response and the next patient's Submit so a stall can be pinned to a
 * single function instead of a range. Format: `[DEBUG] <stage> | +<ms> | <iso>`.
 */
function logWaystarStage(label: string, startedAt: number): void {
  console.log(`[DEBUG] ${label} | +${Date.now() - startedAt}ms | ${new Date().toISOString()}`);
}

export async function loginToWaystar(page: Page, credentials: WaystarCredentials, options: WaystarLoginOptions = {}): Promise<void> {
  await enableReminderAutoDismiss(page);
  try {
    await page.goto(credentials.loginUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
  } catch (error) {
    if (!isWaystarAbortedNavigationError(error)) throw error;
    // The legacy ZirMed login can cancel its initial navigation while it
    // redirects to Waystar. Continue when the redirected login UI appears.
    await page.waitForLoadState("domcontentloaded", { timeout: 30000 }).catch(() => {});
  }
  await installBrowserEvalHelpers(page);
  await page.locator(WAYSTAR_SELECTORS.login.username).first().waitFor({ state: "visible", timeout: 30000 });
  await humanPause(page, 700, 1300);
  await humanType(page.locator(WAYSTAR_SELECTORS.login.username).first(), credentials.username);
  await humanPause(page, 350, 750);
  await humanType(page.locator(WAYSTAR_SELECTORS.login.password).first(), credentials.password);
  await humanPause(page, 500, 1000);
  await Promise.all([
    page.waitForLoadState("networkidle").catch(() => {}),
    page.locator(WAYSTAR_SELECTORS.login.submit).click(),
  ]);

  await handleOptionalProfileUpdate(page);
  await handleAdditionalAuthentication(page, credentials.verificationAnswers, options);

  await page.locator(WAYSTAR_SELECTORS.navigation.eligibility).first().waitFor({
    state: "visible",
    timeout: 30000,
  });
  authenticatedWaystarContexts.add(page.context());
}

async function enableReminderAutoDismiss(page: Page): Promise<void> {
  await installBrowserEvalHelpers(page);
  const installAutoDismiss = () => {
    const state = window as typeof window & { __waystarReminderObserver?: MutationObserver };
    const dismiss = () => {
      const normalize = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();
      // Pendo sometimes renders the label in a nested div/span instead of on
      // the clickable element itself, so inspect every element for the exact
      // label and then walk up to its actionable container.
      const directControls = Array.from(document.querySelectorAll<HTMLElement>(
        "button, a, input, [role='button'], [onclick], [class*='pendo-button']",
      ));
      const reminderControl = directControls.find((element) => {
        const inputValue = element instanceof HTMLInputElement ? element.value : "";
        return normalize(inputValue || element.innerText || element.textContent || "")
          .includes("remind me later");
      });
      const candidates = Array.from(document.querySelectorAll<HTMLElement>("*"));
      const reminderLabel = reminderControl ?? candidates.find((element) => {
        const inputValue = element instanceof HTMLInputElement ? element.value : "";
        const label = normalize(inputValue || element.innerText || element.textContent || "");
        const style = window.getComputedStyle(element);
        return label === "remind me later" &&
          style.display !== "none" &&
          style.visibility !== "hidden";
      });
      const reminder = reminderLabel?.closest<HTMLElement>(
        "button, a, input, [role='button'], [onclick], [class*='pendo-button']",
      ) ?? reminderLabel;
      reminder?.scrollIntoView({ block: "center", inline: "center" });
      reminder?.click();
    };

    if (!state.__waystarReminderObserver) {
      state.__waystarReminderObserver = new MutationObserver(dismiss);
      state.__waystarReminderObserver.observe(document.documentElement, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
      });
    }
    dismiss();
  };

  if (!reminderAutoDismissPages.has(page)) {
    reminderAutoDismissPages.add(page);
    // Install before login navigation so the handler is present in the main
    // document and in any same- or cross-origin child frame created by Waystar.
    await page.addInitScript({ content: buildWaystarPageExpression(installAutoDismiss, undefined) });
  }

  // Also cover a prompt that is already visible when this is enabled.
  await Promise.all(page.frames().map((frame) => (
    frame.evaluate(buildWaystarPageExpression(installAutoDismiss, undefined)).catch(() => {})
  )));
}

async function dismissWaystarReminder(page: Page): Promise<boolean> {
  const backdrop = page.locator("#pendo-base:visible, ._pendo-backdrop:visible").first();
  if (!await backdrop.isVisible().catch(() => false)) return false;

  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      const reminder = frame.locator(
        "button._pendo-button, button[id^='pendo-button-']",
      ).filter({ hasText: /^\s*Remind Me Later\s*$/i }).first();
      if (!await reminder.count().catch(() => 0)) continue;

      // The action is below Pendo's internal scroll viewport. Scrolling the
      // button into view scrolls that nearest container, not the Waystar page.
      await reminder.evaluate((element: HTMLButtonElement) => {
        element.scrollIntoView({ block: "center", inline: "nearest" });
      }).catch(() => {});
      await page.waitForTimeout(250);
      await reminder.click({ timeout: 3000 }).catch(async () => {
        // DOM activation is a fallback for animation/stability checks only;
        // the element has already been scrolled to the visible button.
        await reminder.evaluate((element: HTMLButtonElement) => element.click());
      });

      await backdrop.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
      if (!await backdrop.isVisible().catch(() => false)) return true;
    }
    await page.waitForTimeout(250);
  }
  return false;
}

export async function handleOptionalProfileUpdate(page: Page): Promise<void> {
  const profileUpdateShown = await clickWaystarActionWhenAvailable(page, "Get Started", 120000);
  if (!profileUpdateShown) return;

  await page.waitForLoadState("domcontentloaded").catch(() => {});

  if (!await clickWaystarActionWhenAvailable(page, "Skip This Step", 120000)) {
    throw new Error("Waystar Profile Update opened, but Skip This Step did not become available.");
  }
  await page.waitForLoadState("domcontentloaded").catch(() => {});
}

async function clickWaystarActionWhenAvailable(page: Page, label: string, timeout: number): Promise<boolean> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      const clicked = await frame.evaluate((expectedLabel) => {
        const normalize = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();
        const expected = normalize(expectedLabel);
        const candidates = Array.from(document.querySelectorAll<HTMLElement>(
          "button, a, input, [role='button'], [onclick]",
        ));
        const action = candidates.find((element) => {
          const inputValue = element instanceof HTMLInputElement ? element.value : "";
          const text = normalize(inputValue || element.innerText || element.textContent || "");
          const style = window.getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          return text.includes(expected) && style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
        });
        action?.click();
        return Boolean(action);
      }, label).catch(() => false);
      if (clicked) return true;
    }
    if (
      await page.locator(WAYSTAR_SELECTORS.navigation.eligibility).first().isVisible().catch(() => false) ||
      await page.locator(WAYSTAR_SELECTORS.additionalAuth.answer).first().isVisible().catch(() => false)
    ) {
      return false;
    }
    await page.waitForTimeout(500);
  }

  const profileUpdatePresent = page.frames().some((frame) => /ProfileUpdate|ExternalUserManagement/i.test(frame.url()));
  if (profileUpdatePresent) {
    throw new Error(`Waystar Profile Update is open, but the ${label} action could not be selected in any page frame.`);
  }
  return false;
}

export function isWaystarAbortedNavigationError(error: unknown): boolean {
  return error instanceof Error &&
    error.message.toLowerCase().includes("net::err_aborted");
}

export async function openEligibilityInquiry(page: Page): Promise<Page> {
  const startedAt = Date.now();
  logWaystarStage(`openEligibilityInquiry started (pages=${page.context().pages().length})`, startedAt);
  // Pendo can inject its promotion after login has completed. Re-run the
  // immediate dismissal immediately before clicking the control it obscures.
  await enableReminderAutoDismiss(page);
  await dismissWaystarReminder(page);
  const pendoBackdrop = page.locator("#pendo-base:visible, ._pendo-backdrop:visible").first();
  if (await pendoBackdrop.isVisible().catch(() => false)) {
    await pendoBackdrop.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
  }
  const pendoStillBlocking = await pendoBackdrop.isVisible().catch(() => false);
  logWaystarStage(`openEligibilityInquiry reminder/pendo handling complete (pendoBlocking=${pendoStillBlocking})`, startedAt);

  const existingInquiryPage = page.context().pages().find((candidate) =>
    candidate !== page && !candidate.isClosed() && candidate.url().includes("eligibility.zirmed.com/DDE"),
  );
  if (existingInquiryPage) {
    logWaystarStage("openEligibilityInquiry reusing the existing DDE inquiry page", startedAt);
    await enableCardSwipeAutoClose(existingInquiryPage);
    await existingInquiryPage.bringToFront().catch(() => {});
    await recoverStaleInquiryOverlay(existingInquiryPage);
    const changeInquiry = existingInquiryPage.locator(
      WAYSTAR_SELECTORS.inquiry.changeInquiryDetails,
    ).first();
    if (await changeInquiry.isVisible().catch(() => false)) {
      await humanPause(existingInquiryPage, 1200, 2000);
      const editUrl = await changeInquiry.getAttribute("onclick").then((script) => {
        const relativeUrl = script?.match(/OpenDDE\(\s*['"]([^'"]+)['"]/)?.[1];
        return relativeUrl ? new URL(relativeUrl, existingInquiryPage.url()).toString() : null;
      }).catch(() => null);

      if (editUrl) {
        await existingInquiryPage.goto(editUrl, {
          waitUntil: "domcontentloaded",
          timeout: 30000,
        });
      } else {
        await changeInquiry.click();
        await existingInquiryPage.waitForLoadState("domcontentloaded").catch(() => {});
      }

      await existingInquiryPage.bringToFront().catch(() => {});
      await waitForInquiryControls(existingInquiryPage);
      await humanPause(existingInquiryPage, 1000, 1800);
      logWaystarStage("openEligibilityInquiry existing DDE page reset via Change Inquiry Details", startedAt);
      return existingInquiryPage;
    }

    await waitForInquiryControls(existingInquiryPage);
    logWaystarStage("openEligibilityInquiry existing DDE page reused as-is", startedAt);
    return existingInquiryPage;
  }

  logWaystarStage("openEligibilityInquiry no DDE page present; opening one from the dashboard", startedAt);
  let lastError: unknown;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const popupPromise = page.context().waitForEvent("page", { timeout: 15000 }).catch(() => null);
    const eligibilityButton = page.locator(WAYSTAR_SELECTORS.navigation.eligibility).first();
    logWaystarStage(`openEligibilityInquiry attempt ${attempt}: clicking Eligibility`, startedAt);
    if (pendoStillBlocking) {
      // A forced pointer click still lands on Pendo's backdrop. Activating the
      // real input through the DOM invokes Waystar's onclick handler directly.
      await eligibilityButton.evaluate((element: HTMLInputElement) => element.click());
    } else {
      await eligibilityButton.click();
    }
    logWaystarStage(`openEligibilityInquiry attempt ${attempt}: Eligibility clicked, waiting for popup`, startedAt);
    const popup = await popupPromise;
    if (!popup) {
      logWaystarStage(`openEligibilityInquiry attempt ${attempt}: popup did not open within 15s`, startedAt);
      lastError = new Error(`Waystar did not open the DDE inquiry window on attempt ${attempt}.`);
      continue;
    }
    logWaystarStage(`openEligibilityInquiry attempt ${attempt}: popup opened`, startedAt);
    try {
      await enableCardSwipeAutoClose(popup);
      await popup.waitForLoadState("domcontentloaded").catch(() => {});
      await popup.bringToFront().catch(() => {});
      logWaystarStage(`openEligibilityInquiry attempt ${attempt}: waiting for inquiry controls`, startedAt);
      await waitForInquiryControls(popup);
      logWaystarStage(`openEligibilityInquiry attempt ${attempt}: inquiry controls ready`, startedAt);
      return popup;
    } catch (error) {
      lastError = error;
      logWaystarStage(`openEligibilityInquiry attempt ${attempt}: popup unusable - ${error instanceof Error ? error.message : String(error)}`, startedAt);
      await popup.close().catch(() => {});
    }
  }
  throw new Error(`Waystar could not open a usable DDE inquiry window after two attempts. ${lastError instanceof Error ? lastError.message : "Unknown DDE window error."}`);
}

function buildWaystarPageExpression<TArg, TResult>(
  callback: (arg: TArg) => TResult,
  arg: TArg,
): string {
  const serializedArg = JSON.stringify(arg) ?? "undefined";
  return `(() => { const __name = (target) => target; return (${callback.toString()})(${serializedArg}); })()`;
}

async function evaluateWaystarPage<TArg, TResult>(
  page: Page,
  callback: (arg: TArg) => TResult,
  arg: TArg,
): Promise<TResult> {
  await installBrowserEvalHelpers(page);
  return page.evaluate(buildWaystarPageExpression(callback, arg)) as Promise<TResult>;
}

async function enableCardSwipeAutoClose(page: Page): Promise<void> {
  await installBrowserEvalHelpers(page);
  const installAutoClose = () => {
    const state = window as typeof window & { __waystarCardSwipeObserver?: MutationObserver };
    const dismiss = () => {
      const titles = Array.from(document.querySelectorAll(".ui-dialog-title"));
      for (const title of titles) {
        if (!/^card\s*swipe$/i.test(title.textContent?.trim() || "")) continue;
        const dialog = title.closest(".ui-dialog") ?? title.parentElement?.parentElement;
        const closeIcon = dialog?.querySelector<HTMLElement>(".ui-icon-closethick");
        const closeButton = closeIcon?.closest<HTMLElement>(
          ".ui-dialog-titlebar-close, button, a",
        ) ?? dialog?.querySelector<HTMLElement>(".ui-dialog-titlebar-close");
        closeButton?.click();
      }
    };

    if (!state.__waystarCardSwipeObserver) {
      state.__waystarCardSwipeObserver = new MutationObserver(dismiss);
      state.__waystarCardSwipeObserver.observe(document.documentElement, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
      });
    }
    dismiss();
  };

  if (!cardSwipeAutoClosePages.has(page)) {
    cardSwipeAutoClosePages.add(page);
    await page.addInitScript({ content: buildWaystarPageExpression(installAutoClose, undefined) });
  }

  // addInitScript applies to future documents. Install it immediately on the
  // already-open DDE document too, so dialogs created by AJAX are closed.
  await evaluateWaystarPage(page, installAutoClose, undefined).catch(() => {});
}
export async function submitWaystarInquiry(options: {
  page: Page;
  credentials: WaystarCredentials;
  payerName: string;
  serviceTypeCode?: string;
  patientLookupCode?: string;
  projectConfig?: WaystarPayerProjectConfig;
  isCancelled?: () => boolean;
  onWaiting?: (elapsedSeconds: number) => Promise<void>;
  row: EligibilityInputRow;
}): Promise<WaystarInquiryPayload> {
  const { page, credentials, payerName, row } = options;
  const submitStartedAt = Date.now();
  logWaystarStage(`submitWaystarInquiry started (row ${row.originalIndex}, payer ${payerName})`, submitStartedAt);
  const inquiryPage = await openEligibilityInquiry(page);
  logWaystarStage(`submitWaystarInquiry inquiry page ready (row ${row.originalIndex})`, submitStartedAt);
  await humanPause(inquiryPage, 650, 1200);
  let expectedServiceType = resolveWaystarServiceTypeCode(
    options.serviceTypeCode,
    row.serviceType,
    credentials.serviceTypeCode,
  );
  const inputMemberId = row.memberId || row.subscriberId || "";
  const expectedMemberId = options.projectConfig?.preserveMemberId
    ? inputMemberId.trim()
    : normalizeWaystarMemberIdForPayer(payerName, inputMemberId);
  const expectedLastName = row.patientLastName || "";
  const expectedFirstName = row.patientFirstName || "";
  const expectedDateOfBirth = normalizeWaystarDate(row.dateOfBirth || "");
  let medRevenueDateOfBirthFilled = false;
  const useMedRevenueMedicareFlow = Boolean(
    options.projectConfig?.skipProviderHandling && options.projectConfig.useDateOfServiceForPlanDates,
  );

  await selectInquiryPatientType(inquiryPage, row.relationshipToSubscriber);
  await humanPause(inquiryPage);
  await selectPayer(inquiryPage, payerName, options.projectConfig);
  if (options.projectConfig?.settings?.verifyPayerBeforeSubmit) {
    await verifyWaystarSelectedPayer(inquiryPage, payerName, options.projectConfig);
  }
  await humanPause(inquiryPage);
  if (!useMedRevenueMedicareFlow) {
    await selectProviderWithProjectFallback(inquiryPage, credentials, options.projectConfig);
    await humanPause(inquiryPage);
  }
  if (options.projectConfig?.useDateOfServiceForPlanDates) {
    await fillPlanDatesFromDateOfService(inquiryPage, row.dateOfService || "", options.projectConfig);
    await humanPause(inquiryPage);
  }
  const requireSubscriberLookup = options.projectConfig?.requireSubscriberLookup === true;
  let expectedPatientLookupCode = options.patientLookupCode ?? (requireSubscriberLookup ? "10" : undefined);
  const subscriberLookupNeedsFirstName = !requireSubscriberLookup || expectedPatientLookupCode !== "49";
  const subscriberLookupNeedsDateOfBirth = !requireSubscriberLookup || expectedPatientLookupCode !== "9";
  if (!useMedRevenueMedicareFlow && !requireSubscriberLookup) {
    const patientLookup = inquiryPage.locator(WAYSTAR_SELECTORS.inquiry.patientLookup).first();
    if (await patientLookup.isVisible().catch(() => false)) {
      const hasLookupOption = await patientLookup.locator('option[value="10"]').count() > 0;
      if (hasLookupOption) await patientLookup.selectOption("10");
    }
    if (expectedPatientLookupCode) {
      await selectPatientLookupOption(inquiryPage, expectedPatientLookupCode).catch(async (error) => {
        const fallback = options.projectConfig?.patientLookupCodeFallback;
        if (!fallback || fallback === expectedPatientLookupCode) throw error;
        await selectPatientLookupOption(inquiryPage, fallback);
        expectedPatientLookupCode = fallback;
      });
    }
  }
  await humanPause(inquiryPage);
  if (options.projectConfig?.useDateOfServiceForPlanDates && options.projectConfig.fillPlanDatesBeforeServiceType) {
    await waitForBlockingOverlaysToClear(inquiryPage, 30000);
    await fillPlanDatesFromDateOfService(inquiryPage, row.dateOfService || "", options.projectConfig);
    await humanPause(inquiryPage);
  }
  if (options.projectConfig?.serviceTypeDirectValue) {
    expectedServiceType = options.projectConfig.serviceTypeDirectValue;
    await selectServiceTypeByValue(inquiryPage, expectedServiceType);
  } else {
    await selectServiceType(inquiryPage, expectedServiceType).catch(async (error) => {
      const fallback = options.projectConfig?.serviceTypeCodeFallback;
      if (!fallback || fallback === expectedServiceType) throw error;
      await selectServiceType(inquiryPage, fallback);
      expectedServiceType = fallback;
    });
  }
  await waitForBlockingOverlaysToClear(inquiryPage, 30000);
  await dismissWaystarDatePicker(inquiryPage);
  const fillPatientDetails = async () => {
    if (options.projectConfig?.restorePatientLookup) {
      await restoreMedRevenuePatientLookup(inquiryPage, Boolean(options.projectConfig.memberIdAndDobOnly));
    }
    if (requireSubscriberLookup) {
      if (expectedPatientLookupCode === "10") {
        await ensureWaystarSubscriberLookup(inquiryPage);
      } else if (expectedPatientLookupCode) {
        await selectPatientLookupOption(inquiryPage, expectedPatientLookupCode);
        await waitForBlockingOverlaysToClear(inquiryPage, 30000);
      }
    }
    await fillVerifiedText(inquiryPage, WAYSTAR_SELECTORS.inquiry.memberId, expectedMemberId, "Member ID");
    if (requireSubscriberLookup || !options.projectConfig?.memberIdAndDobOnly) {
      await fillVerifiedText(inquiryPage, WAYSTAR_SELECTORS.inquiry.lastName, expectedLastName, "Last Name");
    }
    if (subscriberLookupNeedsFirstName && (requireSubscriberLookup || !options.projectConfig?.memberIdAndDobOnly)) {
      await fillVerifiedText(inquiryPage, WAYSTAR_SELECTORS.inquiry.firstName, expectedFirstName, "First Name");
    }
    if (
      (requireSubscriberLookup && subscriberLookupNeedsDateOfBirth) ||
      options.projectConfig?.restorePatientLookup ||
      options.projectConfig?.memberIdAndDobOnly ||
      !options.projectConfig?.useDateOfServiceForPlanDates
    ) {
      await fillVerifiedText(inquiryPage, WAYSTAR_SELECTORS.inquiry.dateOfBirth, expectedDateOfBirth, "Date of Birth", true);
      medRevenueDateOfBirthFilled = true;
    } else if (options.projectConfig?.fillDateOfBirth) {
      const dateOfBirth = inquiryPage.locator(WAYSTAR_SELECTORS.inquiry.dateOfBirth).first();
      if (await dateOfBirth.isVisible().catch(() => false)) {
        await fillVerifiedText(inquiryPage, WAYSTAR_SELECTORS.inquiry.dateOfBirth, expectedDateOfBirth, "Date of Birth", true);
        medRevenueDateOfBirthFilled = true;
      }
    }
    await dismissWaystarDatePicker(inquiryPage);
    console.log("[DEBUG] DOB filled, date picker dismissed, entering verification phase");
    if (options.projectConfig?.memberIdAndDobOnly && !requireSubscriberLookup) {
      if (options.projectConfig.repairPatientValueReset) {
        await repairWaystarMemberIdAndDob(inquiryPage, expectedMemberId, expectedDateOfBirth);
      } else {
        await verifyWaystarMemberIdAndDob(inquiryPage, expectedMemberId, expectedDateOfBirth);
      }
      await ensureSelectedServiceType(inquiryPage, expectedServiceType);
    } else if (useMedRevenueMedicareFlow) {
      await (options.projectConfig?.exactAetnaDates || options.projectConfig?.exactUmrDates || options.projectConfig?.exactCignaPlanDate
        ? repairMedRevenueAetnaUmrPatientFields : verifyMedRevenueMedicarePatientFields)(inquiryPage, {
        memberId: expectedMemberId,
        lastName: expectedLastName,
        firstName: subscriberLookupNeedsFirstName ? expectedFirstName : undefined,
        dateOfBirth: subscriberLookupNeedsDateOfBirth && medRevenueDateOfBirthFilled ? expectedDateOfBirth : undefined,
      }, options.projectConfig?.exactCignaPlanDate ? "Cigna" : undefined);
      await ensureSelectedServiceType(inquiryPage, expectedServiceType);
    } else {
      await verifyInquiryFieldsBeforeSubmit(inquiryPage, {
        serviceTypeCode: expectedServiceType,
        patientLookupCode: expectedPatientLookupCode,
        requireSubscriberLookup,
        memberId: expectedMemberId,
        lastName: expectedLastName,
        firstName: expectedFirstName,
        dateOfBirth: expectedDateOfBirth,
        skipFirstName: !subscriberLookupNeedsFirstName,
        skipDateOfBirth: !subscriberLookupNeedsDateOfBirth,
      });
    }
    console.log("[DEBUG] fillPatientDetails completed");
  };
  await fillPatientDetails();
  console.log("[DEBUG] After fillPatientDetails, before humanPause");
  await humanPause(inquiryPage, 500, 1000);
  console.log("[DEBUG] After humanPause, before ensureSelectedServiceType");

  // Waystar can rebuild the service-type dropdown after patient fields change.
  // Re-apply the selected value at the last possible moment so the
  // selection cannot be lost during the final pause before submission.
  await ensureSelectedServiceType(inquiryPage, expectedServiceType);
  console.log("[DEBUG] After ensureSelectedServiceType");

  // Payer, service-type and patient changes can reset Waystar's default dates.
  // Apply the row's DOS only after those updates, immediately before submit.
  if (options.projectConfig?.useDateOfServiceForPlanDates) {
    console.log("[DEBUG] Before waitForBlockingOverlaysToClear (plan dates)");
    await waitForBlockingOverlaysToClear(inquiryPage, 30000);
    console.log("[DEBUG] After waitForBlockingOverlaysToClear, before fillPlanDatesFromDateOfService");
    await fillPlanDatesFromDateOfService(inquiryPage, row.dateOfService || "", options.projectConfig);
    console.log("[DEBUG] After fillPlanDatesFromDateOfService");
  }

  if (options.projectConfig?.restorePatientLookup) {
    console.log("[DEBUG] restorePatientLookup enabled, entering verifyPatients");
    // Date and service changes can rebuild the demographic form. Refill once,
    // then check again after restoring DOS; never submit cleared patient data.
    const verifyPatients = () => options.projectConfig?.memberIdAndDobOnly
      ? verifyWaystarMemberIdAndDob(inquiryPage, expectedMemberId, expectedDateOfBirth)
      : (options.projectConfig?.exactAetnaDates || options.projectConfig?.exactUmrDates || options.projectConfig?.exactCignaPlanDate
        ? repairMedRevenueAetnaUmrPatientFields : verifyMedRevenueMedicarePatientFields)(inquiryPage, {
        memberId: expectedMemberId, lastName: expectedLastName,
        firstName: expectedFirstName, dateOfBirth: expectedDateOfBirth,
      }, options.projectConfig?.exactCignaPlanDate ? "Cigna" : undefined);
    try {
      console.log("[DEBUG] Before verifySelectedServiceType");
      await verifySelectedServiceType(inquiryPage, expectedServiceType);
      console.log("[DEBUG] Before verifyPatients");
      await verifyPatients();
      console.log("[DEBUG] verifyPatients completed");
    } catch {
      console.log("[DEBUG] verifyPatients failed, retrying fillPatientDetails");
      await fillPatientDetails();
      await ensureSelectedServiceType(inquiryPage, expectedServiceType);
      await fillPlanDatesFromDateOfService(inquiryPage, row.dateOfService || "", options.projectConfig);
      await verifySelectedServiceType(inquiryPage, expectedServiceType);
      await verifyPatients();
      console.log("[DEBUG] Retry verifyPatients completed");
    }
  }

  if (options.projectConfig?.settings?.verifyPayerBeforeSubmit) {
    console.log("[DEBUG] Before verifyWaystarSelectedPayer");
    await verifyWaystarSelectedPayer(inquiryPage, payerName, options.projectConfig);
    console.log("[DEBUG] After verifyWaystarSelectedPayer");
  }
  // Ensure Submit button is ready
  console.log("[DEBUG] Before submit button waitFor visible");
  const submitBtn = inquiryPage.locator(WAYSTAR_SELECTORS.inquiry.submit).first();
  await submitBtn.waitFor({ state: "visible", timeout: 10000 });
  console.log("[DEBUG] Submit button visible, waiting for enabled");
  await waitForEnabled(submitBtn, "Submit Inquiry");
  console.log("[DEBUG] Submit button enabled, clicking");
  await Promise.all([
    inquiryPage.waitForLoadState("networkidle").catch(() => {}),
    submitBtn.click(),
  ]);
  console.log("[DEBUG] Submit clicked");

  await inquiryPage.waitForTimeout(500);
  const outcome = await waitForWaystarEligibilityOutcome(
    inquiryPage,
    180000,
    options.isCancelled,
    options.onWaiting,
  );
  logWaystarStage(`submitWaystarInquiry outcome=${outcome} (row ${row.originalIndex})`, submitStartedAt);
  if (outcome === "cancelled") {
    throw new Error("Waystar eligibility cancellation requested.");
  }
  if (outcome === "timeout") {
    await inquiryPage.getByRole("button", { name: "New Inquiry", exact: true }).click()
      .catch(() => inquiryPage.getByText("New Inquiry", { exact: true }).click());
    await waitForInquiryControls(inquiryPage);
    throw new Error("Waystar eligibility inquiry timed out at the payer.");
  }
  if (outcome === "login") {
    throw new Error("Waystar session returned to the login page while waiting for the payer response.");
  }
  if (outcome === "stalled") {
    throw new Error("Waystar eligibility inquiry timed out while waiting for the payer response.");
  }  // Waystar can leave its loading overlay mounted after the payer result is
  // already visible. Do not turn a visible ACTIVE/INACTIVE response into an
  // automation error just because that stale overlay did not disappear.
  await waitForBlockingOverlaysToClear(inquiryPage, 10000).catch(() => {});
  logWaystarStage(`submitWaystarInquiry overlays cleared (row ${row.originalIndex})`, submitStartedAt);
  // The status bar can appear before all payer-returned sections finish rendering.
  // Keep the result visible before taking the DOM snapshot.
  await inquiryPage.waitForTimeout(2000);
  logWaystarStage(`submitWaystarInquiry render settle complete (row ${row.originalIndex})`, submitStartedAt);

  // --- TEMPORARY DEBUG DUMP: remove once we've extended the scraper ---
  
  // --- END TEMPORARY DEBUG DUMP ---

  const extractionStartedAt = Date.now();
  logWaystarStage(`submitWaystarInquiry starting payload extraction (row ${row.originalIndex})`, submitStartedAt);
  const payload = await evaluateWaystarPage(inquiryPage, (selectors) => {
    // ---- generic helpers ----
    function textOf(el: Element | null): string {
      return el?.textContent?.trim() || "";
    }

    function valueOf(row: Element): string {
      const valueEl = row.querySelector(".Text");
      if (!valueEl) return "";
      const listItems = Array.from(valueEl.querySelectorAll(".ListItem"))
        .map((el) => textOf(el))
        .filter(Boolean);
      return listItems.length > 0 ? listItems.join(", ") : textOf(valueEl);
    }

    // Parses a .SectionContents element into network/coverageLevel/entries groups.
    // Works for Health Benefit Plan Coverage, Professional Office Visit, and
    // any other Waystar benefit section since they all share this DOM shape.
    function parseSectionContents(contents: Element | null) {
      const sections: Array<{ network?: string; coverageLevel?: string; entries: Array<Record<string, string>> }> = [];
      if (!contents) return sections;

      const typeKeywords = [
        "co-insurance", "co insurance", "coinsurance", "co-payment", "co payment",
        "copayment", "copay", "deductible", "out of pocket", "out-of-pocket",
        "limitations",
      ];

      const subSections = Array.from(contents.querySelectorAll(".SubSection"));
      const containers = subSections.length > 0 ? subSections : [contents];
      for (const sub of containers) {
        const subNetwork = textOf(sub.querySelector(".NetworkLine"));
        const foundGroupings = Array.from(sub.querySelectorAll(".Grouping"));
        const groupings = foundGroupings.length > 0 ? foundGroupings : [sub];
        for (const grouping of groupings) {
          const coverageLevel = textOf(grouping.querySelector(".CoverageLevel")) ||
            textOf(grouping.querySelector(".InsuranceType")) || undefined;
          const network = textOf(grouping.querySelector(".NetworkLine")) || subNetwork || undefined;
          const entries: Array<Record<string, string>> = [];
          let currentEntry: Record<string, string> | null = null;

          for (const row of Array.from(grouping.querySelectorAll(".Row"))) {
            const rawLabel = textOf(row.querySelector(".Label"));
            const label = rawLabel.toLowerCase().replace(/\s+/g, " ");
            const value = valueOf(row);
            if (!value) continue;

            if (typeKeywords.some((keyword) => label.includes(keyword))) {
              currentEntry = { type: rawLabel, value };
              entries.push(currentEntry);
            } else if (currentEntry && label.includes("place of service")) {
              currentEntry.placeOfService = value;
            } else if (currentEntry && label.includes("payer note")) {
              currentEntry.payerNote = value;
            } else if (currentEntry && label.includes("included provider special")) {
              currentEntry.includedProviderSpecialties = value;
            }
          }

          if (entries.length > 0) sections.push({ network, coverageLevel, entries });
        }
      }
      return sections;
    }
    function findSectionByTitle(matchesTitle: (title: string) => boolean) {
      const headers = Array.from(document.querySelectorAll(".SectionHeader"));
      for (const header of headers) {
        const title = textOf(header.querySelector(".SectionTitle"));
        if (matchesTitle(title)) {
const dataId = header.getAttribute("data-id");
          const contentsById = dataId
            ? Array.from(document.querySelectorAll(".SectionContents"))
              .find((candidate) => candidate.getAttribute("data-id") === dataId) ?? null
            : null;
          const nextElement = header.nextElementSibling?.classList.contains("SectionContents")
            ? header.nextElementSibling
            : null;
          const contents = contentsById || nextElement ||
            header.parentElement?.querySelector(".SectionContents") || null;
          const status = textOf(header.querySelector(".SectionStatus"));
          return { title, status, contents };
        }
      }
      return null;
    }

    // Reads a labeled two-column block (e.g. "Subscriber Information").
    // Waystar echoes the bot-entered data first, then the payer-returned data
    // under the same heading further down the page â€” we want the LAST match.
    function readHalfColumn(headingText: string) {
      const halfColumns = Array.from(document.querySelectorAll(".HalfColumn"));
      const matches = halfColumns.filter((hc) =>
        Array.from(hc.querySelectorAll("h1, h2, h3, h4, h5, h6, .Title, .Header"))
          .some((heading) => normalizeFieldLabel(textOf(heading)) === normalizeFieldLabel(headingText)),
      );
      const target = matches[matches.length - 1];
      if (!target) return null;

      const fields: Record<string, string> = {};
      for (const entry of readOrderedRows(target)) {
        if (entry.label) fields[entry.label] = entry.value;
      }
      const name = textOf(target.querySelector(":scope > .Text:not(.Address)")) || undefined;
      const address = textOf(target.querySelector(":scope > .Text.Address")) || undefined;
      return { fields, name, address };
    }

    function readOrderedRows(container: Element | null) {
      if (!container) return [];
      const entries: Array<{ label: string; value: string }> = [];
      const labels = Array.from(container.querySelectorAll(".Label, label, dt, th"));
      for (const labelElement of labels) {
        const label = textOf(labelElement).replace(/:\s*$/, "").trim();
        if (!label) continue;
        const row = labelElement.closest(".Row, tr, dl, .clearfix") || labelElement.parentElement;
        if (!row) continue;
        const explicitValue = row.querySelector(".Text, .Value, dd, td:not(.Label), input, select");
        let value = explicitValue instanceof HTMLInputElement || explicitValue instanceof HTMLSelectElement
          ? explicitValue.value
          : textOf(explicitValue);
        if (!value) {
          const rowText = textOf(row);
          value = rowText.startsWith(label) ? rowText.slice(label.length).replace(/^\s*:?\s*/, "").trim() : "";
        }
        if (value && normalizeFieldLabel(value) !== normalizeFieldLabel(label)) entries.push({ label, value });
      }
      return entries;
    }

    function findHeadingElements(headingText: string) {
      const wanted = normalizeFieldLabel(headingText);
      return Array.from(document.querySelectorAll("body *")).filter((element) => {
        if (normalizeFieldLabel(textOf(element)) !== wanted) return false;
        return Array.from(element.children).every((child) => normalizeFieldLabel(textOf(child)) !== wanted);
      });
    }

    function resolveHeadingContainer(heading: Element): Element {
      let candidate: Element = heading.parentElement || heading;
      let best = candidate;
      for (let depth = 0; depth < 6 && candidate.parentElement && candidate.parentElement !== document.body; depth += 1) {
        const labelCount = candidate.querySelectorAll(".Label, label, dt, th").length;
        if (labelCount > 0) best = candidate;
        if (labelCount >= 2 || candidate.matches(".HalfColumn, .SectionContents, .SubSection, section")) break;
        candidate = candidate.parentElement;
      }
      return best;
    }

    function readFullSections() {
      return Array.from(document.querySelectorAll(".SectionHeader")).map((header) => {
        const title = textOf(header.querySelector(".SectionTitle"));
        const status = textOf(header.querySelector(".SectionStatus"));
        const dataId = header.getAttribute("data-id");
        const contents = (dataId
          ? Array.from(document.querySelectorAll(".SectionContents"))
            .find((candidate) => candidate.getAttribute("data-id") === dataId)
          : undefined) || (header.nextElementSibling?.classList.contains("SectionContents")
          ? header.nextElementSibling
          : header.parentElement?.querySelector(".SectionContents")) || null;
        const groups = contents
          ? Array.from(contents.querySelectorAll(".SubSection")).map((group) => ({
              title: textOf(group.querySelector("h3, h4, .SubSectionTitle, .InsuranceType, .CoverageLevel")),
              rows: readOrderedRows(group),
            })).filter((group) => group.title || group.rows.length)
          : [];
        return { title, status, rows: readOrderedRows(contents), groups };
      }).filter((section) => section.title || section.status || section.rows.length || section.groups.length);
    }

    function readBlocksByHeading(headingText: string) {
      return findHeadingElements(headingText)
        .map((heading) => {
          const container = resolveHeadingContainer(heading);
          return {
            title: textOf(heading),
            rows: readOrderedRows(container),
            text: textOf(container),
            groups: Array.from(container.querySelectorAll("h3, h4, h5, .SubSectionTitle, .InsuranceType"))
              .filter((groupHeading) => groupHeading !== heading)
              .map((groupHeading) => ({
                title: textOf(groupHeading),
                rows: readOrderedRows(resolveHeadingContainer(groupHeading)),
              }))
              .filter((group) => group.title || group.rows.length),
          };
        });
    }

    function readMedicarePrescriptionDrugCoverage() {
      const hasOtherCoverageHeading = Array.from(document.querySelectorAll("h4"))
        .some((heading) => normalizeFieldLabel(textOf(heading)) === "other coverage information");
      if (!hasOtherCoverageHeading) return undefined;

      const title = Array.from(document.querySelectorAll("div.OtherCoverage"))
        .find((element) => normalizeFieldLabel(textOf(element)) === "medicare prescription drug coverage");
      if (!title) return undefined;

      const wantedLabels = new Set(["payer", "benefit date", "service type"]);
      const exactRows = (container: Element) => Array.from(container.querySelectorAll("div.Label"))
        .map((labelElement) => {
          const label = textOf(labelElement).replace(/:\s*$/, "").trim();
          if (!wantedLabels.has(normalizeFieldLabel(label))) return undefined;

          // These Waystar rows place div.Text beside div.Label. Read that
          // sibling first so Service Type cannot accidentally receive Payer.
          const sibling = labelElement.nextElementSibling;
          let value = sibling?.matches(".Text, .Value") ? textOf(sibling) : "";
          if (!value) {
            const directValue = labelElement.parentElement?.querySelector(":scope > .Text, :scope > .Value") ?? null;
            value = textOf(directValue);
          }
          if (!value) {
            const row = labelElement.closest(".Row, tr") ?? labelElement.parentElement;
            value = textOf(row?.querySelector(".Text, .Value, td:not(.Label)") ?? null);
          }
          return value ? { label, value } : undefined;
        })
        .filter((row): row is { label: string; value: string } => Boolean(row));
      const explicitCard = title.closest(".HalfColumn, .SubSection, section");
      let bestRows: Array<{ label: string; value: string }> = [];

      // Prefer Waystar's own left/right card container. The same selector works
      // regardless of which side contains the prescription-drug coverage.
      if (explicitCard && explicitCard.querySelectorAll("div.OtherCoverage").length === 1) {
        bestRows = exactRows(explicitCard);
      }

      let candidate: Element | null = title.parentElement;
      for (let depth = 0; candidate && candidate !== document.body && depth < 7; depth += 1) {
        // Never read the shared two-card parent: doing so can take Service Type
        // from CA QMB PLAN when the prescription card is on the other side.
        if (candidate.querySelectorAll("div.OtherCoverage").length > 1) break;
        const rows = exactRows(candidate);
        if (rows.length > bestRows.length) bestRows = rows;
        if (bestRows.length === wantedLabels.size) break;
        candidate = candidate.parentElement;
      }

      return bestRows.length ? { title: textOf(title), rows: bestRows } : undefined;
    }

    function readMedicarePartBCoverage() {
      const title = Array.from(document.querySelectorAll("div.section"))
        .find((element) => {
          const spans = Array.from(element.querySelectorAll(":scope > span"));
          return normalizeFieldLabel(textOf(spans[0] ?? null)) === "medicare part b";
        });
      if (!title) return undefined;

      const status = textOf(title.querySelector(".benefit-section-status"));
      const rowsContainer = title.nextElementSibling;
      const rows = rowsContainer
        ? Array.from(rowsContainer.querySelectorAll(".date-section.Row.clearfix, .date-section"))
          .map((row) => {
            const label = textOf(row.querySelector(".LabelPrimary.field, .LabelPrimary, .Label, label"))
              .replace(/:\s*$/, "")
              .trim();
            const valueElement = Array.from(row.querySelectorAll(".field"))
              .find((field) => !field.classList.contains("LabelPrimary"));
            const value = textOf(valueElement ?? null);
            return label ? { label, value } : undefined;
          })
          .filter((row): row is { label: string; value: string } => Boolean(row))
        : [];

      return { title: textOf(title.querySelector(":scope > span")), status, rows };
    }

    function readMedicareDateOfDeath() {
      const label = Array.from(document.querySelectorAll(".LabelPrimary"))
        .find((element) => normalizeFieldLabel(textOf(element)) === "date of death");
      if (!label) return undefined;
      const row = label.closest(".Row, .clearfix, tr") ?? label.parentElement;
      const sibling = label.nextElementSibling;
      let value = sibling ? textOf(sibling) : "";
      if (!value && row) {
        const valueElement = Array.from(row.querySelectorAll(".field, .Text, .Value, td"))
          .find((element) => element !== label && !element.classList.contains("LabelPrimary"));
        value = textOf(valueElement ?? null);
      }
      if (!value && row) {
        const rowText = textOf(row);
        const labelText = textOf(label);
        value = rowText.startsWith(labelText) ? rowText.slice(labelText.length).replace(/^\s*:?\s*/, "").trim() : "";
      }
      const date = value.match(/\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/)?.[0];
      return date || undefined;
    }

    function readSecondaryCoverage() {
      const wantedLabels = new Set(["coverage description", "cob date", "group or policy number", "service type"]);
      const readExactRows = (card: Element) => Array.from(card.querySelectorAll(".Label, label, dt, th"))
        .map((labelElement) => {
          const label = textOf(labelElement).replace(/:\s*$/, "").trim();
          if (!wantedLabels.has(normalizeFieldLabel(label))) return undefined;
          const sibling = labelElement.nextElementSibling;
          let value = sibling?.matches(".Text, .Value, dd, td") ? textOf(sibling) : "";
          if (!value) {
            const directValue = labelElement.parentElement?.querySelector(":scope > .Text, :scope > .Value, :scope > dd, :scope > td:not(.Label)") ?? null;
            value = textOf(directValue);
          }
          return value ? { label, value } : undefined;
        })
        .filter((row): row is { label: string; value: string } => Boolean(row));
      const titles = Array.from(document.querySelectorAll("div.OtherCoverage"));
      for (const title of titles) {
        const normalizedTitle = normalizeFieldLabel(textOf(title));
        if (!normalizedTitle || normalizedTitle === "other coverage" || normalizedTitle === "medicare prescription drug coverage") continue;

        const card = title.closest(".HalfColumn, .SubSection, section") ?? title.parentElement;
        if (!card || card.querySelectorAll("div.OtherCoverage").length !== 1) continue;
        const rows = readExactRows(card);
        if (rows.some((row) => normalizeFieldLabel(row.label) === "coverage description")) {
          return { title: textOf(title), rows };
        }
      }
      return undefined;
    }

    function normalizeFieldLabel(value: string): string {
      return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    }

    function findRowValueByLabel(label: string): string | undefined {
      const wantedLabel = normalizeFieldLabel(label);
      const rows = Array.from(document.querySelectorAll(".SectionContents .Row.clearfix, .HalfColumn .Row.clearfix"));
      for (const row of rows) {
        if (normalizeFieldLabel(textOf(row.querySelector(".Label"))) === wantedLabel) {
          const value = valueOf(row);
          if (value) return value;
        }
      }
      return undefined;
    }

    function valueFromBlocks(blocks: Array<{ rows: Array<{ label: string; value: string }> }>, label: string): string | undefined {
      const wanted = normalizeFieldLabel(label);
      return blocks.flatMap((block) => block.rows)
        .find((entry) => normalizeFieldLabel(entry.label) === wanted)?.value;
    }
    function readPayerResponse() {
      const headings = findHeadingElements("Payer Response");
      const heading = headings[headings.length - 1];
      if (!heading) return undefined;

      const container = resolveHeadingContainer(heading);
      const rows = readOrderedRows(container);
      const reason = rows.find((entry) => normalizeFieldLabel(entry.label) === "reason")?.value;
      const action = rows.find((entry) => normalizeFieldLabel(entry.label) === "action")?.value;
      const status = Array.from(container.querySelectorAll(".SectionTitle, h1, h2, h3, h4, .Header, .Title"))
        .map((element) => textOf(element))
        .find((value) => value && normalizeFieldLabel(value) !== "payer response");
      const text = textOf(container);
      return reason || action || status || text ? { status, reason, action, text } : undefined;
    }
    // ---- overall status + fallback section list (unchanged) ----
    const statusElementText = textOf(document.querySelector(selectors.inquiry.activeCoverageDom));
    const visibleCoverageBanner = document.body?.innerText.match(/\b(?:INACTIVE|ACTIVE)\s+COVERAGE\b/i)?.[0];
    const overallStatus = visibleCoverageBanner || statusElementText;
    const sectionStatuses = Array.from(document.querySelectorAll(selectors.inquiry.sectionHeaders)).map((element) => ({
      title: textOf(element.querySelector(selectors.inquiry.sectionTitle)),
      status: textOf(element.querySelector(selectors.inquiry.sectionStatus)),
    })).filter((entry) => entry.title || entry.status);

    // ---- subscriber information ----
    const subscriberBlock = readHalfColumn("Subscriber Information");
    const fullSubscriberBlocks = selectors.extractFullPayerResponse ? readBlocksByHeading("Subscriber Information") : [];
    const subscriberInformation = subscriberBlock ? {
      patientName: subscriberBlock.name,
      address: subscriberBlock.address,
      memberId: subscriberBlock.fields["Member ID"],
      dateOfBirth: subscriberBlock.fields["Date of Birth"],
      sex: subscriberBlock.fields["Sex"],
    } : fullSubscriberBlocks.length ? {
      memberId: valueFromBlocks(fullSubscriberBlocks, "Member ID"),
      dateOfBirth: valueFromBlocks(fullSubscriberBlocks, "Date of Birth"),
      sex: valueFromBlocks(fullSubscriberBlocks, "Sex"),
    } : undefined;

    const patientBlock = readHalfColumn("Patient Information");
    const patientInformation = patientBlock ? {
      patientName: patientBlock.name,
      address: patientBlock.address,
      dateOfBirth: patientBlock.fields["Date of Birth"],
      sex: patientBlock.fields["Sex"],
      relationshipToSubscriber: patientBlock.fields["Relationship to Subscriber"],
    } : undefined;

    const coverageBlock = readHalfColumn("Subscriber Coverage Information") ??
      readHalfColumn("Patient Coverage Information");
    const fullCoverageBlocks = selectors.extractFullPayerResponse
      ? [...readBlocksByHeading("Subscriber Coverage Information"), ...readBlocksByHeading("Patient Coverage Information")]
      : [];
    const configuredPlanDateSection = selectors.responsePlanDateSectionTitle
      ? findSectionByTitle((title) =>
          normalizeFieldLabel(title) === normalizeFieldLabel(selectors.responsePlanDateSectionTitle),
        )
      : null;
    const configuredSectionPlanDate = configuredPlanDateSection
      ? readOrderedRows(configuredPlanDateSection.contents)
          .find((entry) => normalizeFieldLabel(entry.label) === "plan date")?.value
      : undefined;
    const otherInsuranceBlock = readHalfColumn("Other Insurance Information") ?? readHalfColumn("Other Insurance");
    const subscriberCoverageInformation = coverageBlock || fullCoverageBlocks.length || configuredSectionPlanDate ? {
      groupNumber: coverageBlock?.fields["Group Number"] || valueFromBlocks(fullCoverageBlocks, "Group Number"),
      planDate: configuredSectionPlanDate || coverageBlock?.fields["Plan Date"] || valueFromBlocks(fullCoverageBlocks, "Eligibility Date") || valueFromBlocks(fullCoverageBlocks, "Plan Date") || findRowValueByLabel("Plan Date"),
      planNetworkName: coverageBlock?.fields["Plan Network Name"] || valueFromBlocks(fullCoverageBlocks, "Plan Network Name") || findRowValueByLabel("Plan Network Name"),
      planSponsor: coverageBlock?.fields["Plan Sponsor"] || valueFromBlocks(fullCoverageBlocks, "Plan Sponsor") || findRowValueByLabel("Plan Sponsor"),
      planBeginDate: selectors.exactCignaPlanDate
        ? valueFromBlocks(readBlocksByHeading("Subscriber Coverage Information"), "Plan Begin Date")
        : coverageBlock?.fields["Plan Begin Date"] || valueFromBlocks(fullCoverageBlocks, "Plan Begin Date") || findRowValueByLabel("Plan Begin Date") || (selectors.exactUmrDates || selectors.exactAetnaDates ? undefined : findRowValueByLabel("Benefit Begin Date")),
      planEndDate: coverageBlock?.fields["Plan End Date"] || valueFromBlocks(fullCoverageBlocks, "Plan End Date") || findRowValueByLabel("Plan End Date"),
      premiumPaidToDateEnd: coverageBlock?.fields["Premium Paid-to Date End"] || valueFromBlocks(fullCoverageBlocks, "Premium Paid-to Date End"),
      insuranceType: coverageBlock?.fields["Insurance Type"] || valueFromBlocks(fullCoverageBlocks, "Insurance Type"),
      otherInsurance: otherInsuranceBlock?.fields["Payer Name"] ?? otherInsuranceBlock?.fields["Insurance Name"] ?? coverageBlock?.fields["Other Insurance Payer Name"] ?? coverageBlock?.fields["Other Insurance"] ?? coverageBlock?.fields["Other Ins"] ?? findRowValueByLabel("Other Insurance Payer Name") ?? findRowValueByLabel("Other Payer Name") ?? findRowValueByLabel("Other Insurance") ?? findRowValueByLabel("Other Ins"),
      otherInsuranceEffectiveDate: otherInsuranceBlock?.fields["Effective Date"] ?? otherInsuranceBlock?.fields["Eligibility Begin Date"] ?? coverageBlock?.fields["Other Insurance Effective Date"] ?? coverageBlock?.fields["Other Insurance Eff Date"] ?? coverageBlock?.fields["Other Ins Eff Date"] ?? findRowValueByLabel("Other Insurance Effective Date") ?? findRowValueByLabel("Other Insurance Eff Date") ?? findRowValueByLabel("Other Ins Eff Date"),
    } : undefined;

    const primaryCareProvider = findRowValueByLabel("Primary Care Provider");
    const ipa = findRowValueByLabel("Independent Physicians Association (IPA)") || findRowValueByLabel("IPA");
    const fullSections = selectors.extractFullPayerResponse ? readFullSections() : [];
    const medicarePrescriptionDrugCoverage = selectors.extractFullPayerResponse
      ? readMedicarePrescriptionDrugCoverage()
      : undefined;
    const medicarePartBCoverage = selectors.extractFullPayerResponse
      ? readMedicarePartBCoverage()
      : undefined;
    const medicareDateOfDeath = selectors.extractFullPayerResponse
      ? readMedicareDateOfDeath()
      : undefined;
    const secondaryCoverageInformation = selectors.extractSecondaryCoverage
      ? readSecondaryCoverage()
      : undefined;
    const payerResponse = selectors.extractPayerResponse ? readPayerResponse() : undefined;
    const fullPayerResponse = selectors.extractFullPayerResponse || selectors.extractSecondaryCoverage ? {
      payerResponse,
      subscriberInformation: subscriberBlock || fullSubscriberBlocks,
      subscriberCoverageInformation: coverageBlock || fullCoverageBlocks,
      otherCoverageInformation: [
        ...(medicarePrescriptionDrugCoverage ? [medicarePrescriptionDrugCoverage] : []),
        ...fullSections.filter((section) => section.title.toLowerCase().includes("other coverage")),
        ...readBlocksByHeading("Other Coverage Information"),
      ],
      generalInformation: [
        ...fullSections.filter((section) =>
          section.title.toLowerCase().includes("qualified medicare beneficiary") ||
          section.groups.some((group) => group.title.toLowerCase() === "general"),
        ),
        ...readBlocksByHeading("General"),
      ],
      sections: fullSections,
      medicarePartBCoverage,
      medicareDateOfDeath,
      secondaryCoverageInformation,
    } : undefined;

    // ---- Health Benefit Plan Coverage (may be absent) ----
    const hbpc = findSectionByTitle((title) => title.toLowerCase().includes("health benefit plan coverage"));
    let healthBenefitPlanCoverage: {
      coverageDescription?: string;
      eligibilityBeginDate?: string;
      eligibilityEndDate?: string;
      planStatus?: string;
      planType?: string;
      planSponsor?: string;
      benefitBeginDate?: string;
      benefitSections?: ReturnType<typeof parseSectionContents>;
    } | undefined;

    if (hbpc) {
      const hbpcSections = selectors.minimalEligibilityOnly ? [] : parseSectionContents(hbpc.contents);
      const planTypeEl = hbpc.contents?.querySelector(".InsuranceType") ?? null;
      healthBenefitPlanCoverage = {
        coverageDescription: findRowValueByLabel("Coverage Description"),
        eligibilityBeginDate: findRowValueByLabel("Eligibility Begin Date"),
        eligibilityEndDate: findRowValueByLabel("Eligibility End Date"),
        planStatus: hbpc.status,
        planType: textOf(planTypeEl) || undefined,
        planSponsor: findRowValueByLabel("Plan Sponsor"),
        benefitBeginDate: findRowValueByLabel("Benefit Begin Date") || (selectors.exactAetnaDates ? undefined : findRowValueByLabel("Plan Begin Date")),
        benefitSections: hbpcSections.length > 0 ? hbpcSections : undefined,
      };
    }

    // ---- Professional (Physician) Visit - Office ----
    const officeSection = findSectionByTitle((title) => {
      const normalized = title.toLowerCase();
      return normalized.includes("professional") && normalized.includes("office");
    });
    const professionalOffice = selectors.minimalEligibilityOnly ? undefined : officeSection ? parseSectionContents(officeSection.contents) : undefined;

    return {
      overallStatus,
      sectionStatuses,
      subscriberInformation,
      patientInformation,
      subscriberCoverageInformation,
      payerResponse,
      general: primaryCareProvider || ipa ? { primaryCareProvider, ipa } : undefined,
      healthBenefitPlanCoverage,
      professionalOffice,
      fullPayerResponse,
    };
  }, {
    extractPayerResponse: Boolean(options.projectConfig?.settings?.extractPayerResponseReason),
    extractFullPayerResponse: Boolean(options.projectConfig?.extractFullPayerResponse),
    extractSecondaryCoverage: Boolean(options.projectConfig?.extractSecondaryCoverage),
    exactUmrDates: Boolean(options.projectConfig?.exactUmrDates),
    exactAetnaDates: Boolean(options.projectConfig?.exactAetnaDates),
    exactCignaPlanDate: Boolean(options.projectConfig?.exactCignaPlanDate),
    responsePlanDateSectionTitle: options.projectConfig?.responsePlanDateSectionTitle ?? "",
    minimalEligibilityOnly: isExactWaystarPayerMatch(payerName, "BayCare Plus Medicare Advantage (81079)") || isExactWaystarPayerMatch(payerName, "Aetna (Medicare Advantage) (60054MA)") || isExactWaystarPayerMatch(payerName, "United Healthcare(87726)") || isExactWaystarPayerMatch(payerName, "AARP Medicare Advantage Choice Plan (87726)"),
    inquiry: {
      activeCoverageDom: sanitizeDomSelector(WAYSTAR_SELECTORS.inquiry.activeCoverage),
      sectionHeaders: sanitizeDomSelector(WAYSTAR_SELECTORS.inquiry.sectionHeaders),
      sectionTitle: sanitizeDomSelector(WAYSTAR_SELECTORS.inquiry.sectionTitle),
      sectionStatus: sanitizeDomSelector(WAYSTAR_SELECTORS.inquiry.sectionStatus),
    },
  });
  logWaystarStage(`submitWaystarInquiry payload extracted (row ${row.originalIndex}, extraction=${Date.now() - extractionStartedAt}ms)`, submitStartedAt);
  if (options.projectConfig?.exactUmrDates || options.projectConfig?.exactAetnaDates) {
    // Optional enrichment must never discard an already extracted response.
    try {
    const dates: ReturnType<typeof extractWaystarResponseDates> = {
      eligibilityBeginDate: undefined, benefitBeginDate: undefined, planBeginDate: undefined,
    };
    const dateReadErrors = new Set<string>();
    // Status can finish before the payer's coverage cards. Read the response
    // frames as well as the main document, allowing those cards to render.
    for (let attempt = 0; attempt < 6; attempt += 1) {
      for (const frame of inquiryPage.frames()) {
        const found = await frame.evaluate(buildWaystarPageExpression(extractWaystarResponseDates, undefined))
          .catch((error: unknown) => {
            dateReadErrors.add(error instanceof Error ? error.message : String(error));
            return null;
          }) as ReturnType<typeof extractWaystarResponseDates> | null;
        if (!found) continue;
        for (const key of ["eligibilityBeginDate", "benefitBeginDate", "planBeginDate"] as const) {
          if (!dates[key] && found[key]) dates[key] = found[key];
        }
      }
      const effective = options.projectConfig.exactUmrDates ? dates.benefitBeginDate : dates.eligibilityBeginDate;
      if (effective && dates.planBeginDate) break;
      if (attempt < 5) await inquiryPage.waitForTimeout(1000);
    }
    Object.assign(payload, { exactResponseDates: dates });
    if (!(options.projectConfig.exactUmrDates ? dates.benefitBeginDate : dates.eligibilityBeginDate)) {
      const sectionTitle = options.projectConfig.exactUmrDates ? "Other Coverage Information" : "Subscriber Coverage Information";
      const sectionCounts = await Promise.all(inquiryPage.frames().map(frame => frame.evaluate((title) =>
        Array.from(document.querySelectorAll("h1,h2,h3,h4,h5,h6"))
          .filter(heading => heading.textContent?.replace(/\s+/g, " ").trim().replace(/:$/, "").toLowerCase() === title.toLowerCase()).length, sectionTitle,
      ).catch(() => -1)));
      Object.assign(payload, { effectiveDateDiagnostic: `${sectionTitle} section counts per frame: ${sectionCounts.join(", ")}. ${dateReadErrors.size ? `Date read errors: ${[...dateReadErrors].join("; ")}` : "No matching date value was found in those sections."}` });
    }
    } catch (error) {
      Object.assign(payload, { effectiveDateDiagnostic: `Date extraction interrupted: ${error instanceof Error ? error.message : String(error)}` });
      // Retain the original payload, including coverage and existing dates,
      // if the page closes or navigates during the optional date read.
    }
  }
  if (options.projectConfig?.extractUhcOtherCoverage || options.projectConfig?.settings?.extractOtherCoverageServiceTypes) {
    const blocks = await inquiryPage.evaluate(extractMedRevenueUhcOtherCoverage);
    return { ...payload, fullPayerResponse: {
      ...payload.fullPayerResponse,
      ...(options.projectConfig?.extractUhcOtherCoverage ? { uhcOtherCoveragePayerBlocks: blocks } : {}),
      ...(options.projectConfig?.settings?.extractOtherCoverageServiceTypes ? {
        otherCoverageServiceTypes: [...new Set(blocks.map(block => block.serviceType).filter(Boolean))],
      } : {}),
    } };
  }
  logWaystarStage(`submitWaystarInquiry completed (row ${row.originalIndex})`, submitStartedAt);
  return payload;
}

export function resolveWaystarSecurityAnswer(
  question: string,
  verificationAnswers: WaystarSecurityQuestion[],
): string | null {
  const normalizedQuestion = normalizeQuestion(question);
  if (!normalizedQuestion) return null;

  const normalizedEntries = verificationAnswers
    .map((entry) => ({
      question: normalizeQuestion(entry.question),
      answer: entry.answer,
    }))
    .filter((entry) => entry.question && entry.answer);

  const directMatch = normalizedEntries.find((entry) => entry.question === normalizedQuestion);
  if (directMatch) return directMatch.answer;

  const partialMatch = normalizedEntries.find((entry) =>
    normalizedQuestion.includes(entry.question) || entry.question.includes(normalizedQuestion),
  );
  return partialMatch?.answer ?? null;
}

export function normalizeWaystarMemberIdForPayer(payerName: string, memberId: string): string {
  const value = memberId.trim();
  const isBayCare = isExactWaystarPayerMatch(
    payerName,
    "BayCare Plus Medicare Advantage (81079)",
  );
  const isUnitedHealthcare = isExactWaystarPayerMatch(payerName, "United Healthcare(87726)");
  const isAarpMedicareComplete = isExactWaystarPayerMatch(payerName, "AARP Medicare Advantage Choice Plan (87726)");
  return (isBayCare || isUnitedHealthcare || isAarpMedicareComplete) && /^\d+$/.test(value) ? `000${value}` : value;
}
export function matchesConfiguredWaystarPayer(candidate: string, target: string, config?: WaystarPayerProjectConfig): boolean {
  return config?.settings?.requireFullPayerName
    ? normalizePayerSuggestion(candidate) === normalizePayerSuggestion(target)
    : isExactWaystarPayerMatch(candidate, target);
}

export async function verifyWaystarSelectedPayer(page: Page, expected: string, config?: WaystarPayerProjectConfig): Promise<void> {
  console.log("[DEBUG] verifyWaystarSelectedPayer started");
  await waitForBlockingOverlaysToClear(page, 30000);
  // Check again after change handlers have had time to reset the control.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt) await page.waitForTimeout(500);
    const input = page.locator(WAYSTAR_SELECTORS.inquiry.payerInput).first();
    const select = page.locator(WAYSTAR_SELECTORS.inquiry.payerSelect).first();
    const actual = await input.isVisible().catch(() => false)
      ? await input.inputValue()
      : await select.locator("option:checked").innerText();
    console.log(`[DEBUG] verifyWaystarSelectedPayer: expected=${expected}, actual=${actual}`);
    if (!matchesConfiguredWaystarPayer(actual, expected, config)) {
      throw new Error(`Waystar payer changed or was not selected. Expected ${expected}, found ${actual || "blank"}. Inquiry was not submitted.`);
    }
  }
  console.log("[DEBUG] verifyWaystarSelectedPayer passed");
}

export function isExactWaystarPayerMatch(candidate: string, target: string): boolean {
  const normalizedCandidate = normalizePayerSuggestion(candidate);
  const normalizedTarget = normalizePayerSuggestion(target);
  if (normalizedCandidate === normalizedTarget) return true;
const candidateIsAarp = normalizedCandidate.includes("aarp");
  const targetIsAarp = normalizedTarget.includes("aarp");
  if (candidateIsAarp !== targetIsAarp) return false;
if (
    normalizedTarget.includes("united healthcare") &&
    normalizedTarget.includes("all states") &&
    normalizedCandidate.includes("united healthcare") &&
    normalizedCandidate.includes("all states")
  ) return true;

  const candidateId = extractWaystarPayerId(candidate);
  const targetId = extractWaystarPayerId(target);
  return Boolean(candidateId && targetId && candidateId === targetId);
}
type WaystarSelectOption = {
  value: string;
  label: string;
  disabled?: boolean;
};

async function readWaystarSelectOptions(select: Locator, options: { includeDisabled?: boolean } = {}): Promise<WaystarSelectOption[]> {
  const includeDisabled = options.includeDisabled === true;
  return select.evaluate((element, includeDisabledValue) => {
    const selectElement = element as HTMLSelectElement;
    return Array.from(selectElement.options)
      .map((option) => ({
        value: option.value || "",
        label: (option.textContent || "").trim(),
        disabled: option.disabled,
      }))
      .filter((option) => includeDisabledValue || !option.disabled);
  }, includeDisabled);
}

type WaystarInquirySnapshot = {
  serviceTypeValue: string;
  serviceTypeLabel: string;
  patientLookupValue: string;
  patientLookupLabel: string;
  memberId: string;
  lastName: string;
  firstName: string;
  dateOfBirth: string;
};

export function resolveWaystarServiceTypeCode(
  payerServiceTypeCode: string | undefined,
  rowServiceTypeCode: string | undefined,
  credentialServiceTypeCode: string,
): string {
  return normalizeServiceTypeCode(payerServiceTypeCode) ||
    normalizeServiceTypeCode(rowServiceTypeCode) ||
    credentialServiceTypeCode;
}

export function findWaystarServiceTypeOption(
  options: WaystarSelectOption[],
  requestedValue: string,
): WaystarSelectOption | null {
  const normalizedRequestedText = normalizeText(requestedValue);
  const requestedCode = normalizeServiceTypeCode(requestedValue);

  for (const option of options) {
    if (option.disabled) continue;

    const label = option.label.trim();
    const value = option.value.trim();
    if (!label && !value) continue;
    if (/^select code$/i.test(label)) continue;

    const normalizedLabel = normalizeText(label);
    const normalizedValue = normalizeText(value);
    const optionCode = normalizeServiceTypeCode(label) || normalizeServiceTypeCode(value);

    if (normalizedRequestedText && normalizedLabel === normalizedRequestedText) return option;
    if (normalizedRequestedText && normalizedValue === normalizedRequestedText) return option;
    if (requestedCode && optionCode === requestedCode) return option;
  }

  return null;
}

async function handleAdditionalAuthentication(
  page: Page,
  verificationAnswers: WaystarSecurityQuestion[],
  options: WaystarLoginOptions,
): Promise<void> {
  const authenticationOutcome = await Promise.race([
    page.waitForURL(/AdditionalAuthentication/i, { timeout: 30000 })
      .then(() => "additional-auth" as const),
    page.locator(WAYSTAR_SELECTORS.navigation.eligibility).first()
      .waitFor({ state: "visible", timeout: 30000 })
      .then(() => "eligibility" as const),
    page.locator(".header-account-search-text").first()
      .waitFor({ state: "visible", timeout: 30000 })
      .then(() => "authenticated-home" as const),
  ]).catch(() => {
    throw new Error("Waystar did not show the additional authentication page or an authenticated home page after login.");
  });

  if (authenticationOutcome !== "additional-auth") return;

  await page.locator(WAYSTAR_SELECTORS.additionalAuth.answer).first().waitFor({
    state: "visible",
    timeout: 30000,
  });

  const questionText = await readAdditionalAuthQuestion(page);
  const answer = resolveWaystarSecurityAnswer(questionText, verificationAnswers);
  if (!answer) {
    throw new Error(`Waystar additional authentication question is not configured in the verification sheet: ${questionText || "unknown question"}`);
  }

  const trustDevice = page.locator(WAYSTAR_SELECTORS.additionalAuth.trustDevice).first();
  if (await trustDevice.isVisible().catch(() => false)) {
    await trustDevice.check().catch(() => {});
  }

  await fillVerifiedText(page, WAYSTAR_SELECTORS.additionalAuth.answer, answer, "Verification Answer");
  const verify = page.locator(WAYSTAR_SELECTORS.additionalAuth.verify).first();
  await verify.waitFor({ state: "visible", timeout: 30000 });
  if (options.robustAdditionalAuthentication) {
    await submitPaymentEobAdditionalAuthentication(page, verify, questionText);
    return;
  }
  await Promise.all([
    Promise.race([
      page.waitForURL((url) => !/AdditionalAuthentication/i.test(url.toString()), { timeout: 30000 }),
      page.locator(WAYSTAR_SELECTORS.navigation.eligibility).first().waitFor({ state: "visible", timeout: 30000 }),
    ]).catch(() => {}),
    verify.click({ force: true }).catch(async () => {
      await verify.evaluate((element) => (element as HTMLElement).click());
    }),
  ]);

  if (await isWaystarAdditionalAuthenticationPending(page)) {
    throw new Error("Waystar verification answer was entered, but the Verify action did not complete authentication.");
  }
}

export async function isWaystarAdditionalAuthenticationPending(page: Page): Promise<boolean> {
  // Dashboard search fields also match the legacy answer selector. Check for
  // the authenticated navigation before treating a text input as a challenge.
  if (await page.locator(WAYSTAR_SELECTORS.navigation.eligibility).first().isVisible().catch(() => false)) return false;
  if (await page.locator(".header-account-search-text").first().isVisible().catch(() => false)) return false;
  return page.locator(WAYSTAR_SELECTORS.additionalAuth.answer).first().isVisible();
}

async function submitPaymentEobAdditionalAuthentication(page: Page, verify: Locator, questionText: string): Promise<void> {
  const answerInput = page.locator(WAYSTAR_SELECTORS.additionalAuth.answer).first();
  await waitForEnabled(verify, "Waystar Verify action");
  const errorSelector = ".validation-summary-errors:visible, .field-validation-error:visible, .alert-danger:visible, .error:visible, [role='alert']:visible";

  const waitForOutcome = async (timeout: number): Promise<"completed" | "rejected" | "no-response"> => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (!await isWaystarAdditionalAuthenticationPending(page)) return "completed";
      if (await page.locator(errorSelector).first().isVisible().catch(() => false)) return "rejected";
      await page.waitForTimeout(250);
    }
    return "no-response";
  };

  await verify.click().catch(() => {});
  let outcome = await waitForOutcome(5000);
  if (outcome === "no-response") {
    await answerInput.press("Enter").catch(() => {});
    outcome = await waitForOutcome(5000);
  }
  if (outcome === "no-response") {
    await verify.evaluate((element) => {
      const form = element.closest("form") as HTMLFormElement | null;
      if (form?.requestSubmit) form.requestSubmit(element instanceof HTMLButtonElement ? element : undefined);
      else (element as HTMLElement).click();
    }).catch(() => {});
    outcome = await waitForOutcome(30000);
  }
  if (outcome === "completed") return;

  const visibleError = await page.locator(errorSelector).allTextContents().catch(() => []);
  const errorText = visibleError.map((value) => value.replace(/\s+/g, " ").trim()).filter(Boolean).join(" ");
  if (errorText) {
    throw new Error(`Waystar rejected the configured verification answer for "${questionText || "unknown question"}": ${errorText}`);
  }
  throw new Error(`Waystar Verify action did not submit the additional authentication form for "${questionText || "unknown question"}".`);
}

async function readAdditionalAuthQuestion(page: Page): Promise<string> {
  const questionLocator = page.locator(WAYSTAR_SELECTORS.additionalAuth.question).first();
  const fromLocator = await questionLocator.textContent().catch(() => "");
  if (fromLocator?.trim()) return fromLocator.trim();

  const fallbackText = await page.locator("body").textContent().catch(() => "") ?? "";
  const match = fallbackText.match(/(what[^\n\r?]*\?|first job\??|dessert\??)/i);
  return match?.[1]?.trim() || "";
}

async function waitForInquiryControls(page: Page): Promise<void> {
  const payerInput = page.locator(WAYSTAR_SELECTORS.inquiry.payerInput).first();
  const payerSelect = page.locator(WAYSTAR_SELECTORS.inquiry.payerSelect).first();

  if (await payerInput.isVisible().catch(() => false)) return;
  if (await payerSelect.isVisible().catch(() => false)) return;

  await payerInput.or(payerSelect).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {
    throw new Error("Waystar DDE opened, but neither payer search control became visible within 30 seconds.");
  });
}

async function selectInquiryPatientType(page: Page, relationship?: string): Promise<void> {
  const normalizedRelationship = normalizeText(relationship || "");
  const isSubscriber = !normalizedRelationship || ["self", "subscriber", "18"].includes(normalizedRelationship);
  if (isSubscriber) {
    await page.locator(WAYSTAR_SELECTORS.inquiry.subscriberRadio).first().check();
    return;
  }

  const patientRadio = page.locator(WAYSTAR_SELECTORS.inquiry.patientRadio).first();
  await patientRadio.waitFor({ state: "visible", timeout: 30000 });
  await patientRadio.check();
  await humanPause(page);

  const relationshipSelect = page.locator(WAYSTAR_SELECTORS.inquiry.relationship).first();
  await relationshipSelect.waitFor({ state: "visible", timeout: 30000 });
  await waitForEnabled(relationshipSelect, "Waystar relationship to subscriber");
  const options = await readWaystarSelectOptions(relationshipSelect);
  const target = normalizeRelationship(relationship || "");
  const match = options.find((option) => {
    const label = normalizeRelationship(option.label);
    const value = normalizeRelationship(option.value);
    return label === target || value === target || label.includes(target) || target.includes(label);
  });
  if (!match?.value) {
    throw new Error(
      `Waystar relationship "${relationship}" was not available. Options: ${options.map((option) => option.label).filter(Boolean).join(", ") || "none"}.`,
    );
  }
  await relationshipSelect.selectOption(match.value);
  const selectedLabel = await relationshipSelect.locator("option:checked").textContent().catch(() => "");
  if (normalizeRelationship(selectedLabel || "") !== normalizeRelationship(match.label)) {
    throw new Error(`Waystar relationship to subscriber did not remain selected. Expected ${match.label}.`);
  }
}

function normalizeRelationship(value: string): string {
  const normalized = normalizeText(value);
  if (["wife", "husband"].includes(normalized)) return "spouse";
  if (["son", "daughter"].includes(normalized)) return "child";
  return normalized;
}
async function selectPayer(page: Page, payerName: string, projectConfig?: WaystarPayerProjectConfig): Promise<void> {
  const startedAt = Date.now();
  logWaystarStage(`selectPayer started (${payerName})`, startedAt);
  let primaryError: unknown;
  try {
    await selectPayerByName(page, payerName, projectConfig);
    logWaystarStage(`selectPayer selected ${payerName}`, startedAt);
    return;
  } catch (error) {
    primaryError = error;
  }

  if (projectConfig?.allowAutoPopulatedProviderFallback && await isAutoPopulatedProviderReady(page)) {
    return;
  }

  for (const fallbackName of projectConfig?.portalPayerNameFallbacks ?? []) {
    if (!fallbackName || fallbackName === payerName) continue;
    try {
      await selectPayerByName(page, fallbackName, projectConfig);
      return;
    } catch {
      // The established payer name remains authoritative; fallbacks are best effort.
    }
  }
  throw primaryError;
}

async function selectPayerByName(page: Page, payerName: string, projectConfig?: WaystarPayerProjectConfig): Promise<void> {
  const selectPayerStartedAt = Date.now();
  const skipProviderReadiness = Boolean(projectConfig?.skipProviderHandling);
  const requireExactSuggestionCommit = Boolean(projectConfig?.requireExactPayerSuggestionCommit);
  const payerInput = page.locator(WAYSTAR_SELECTORS.inquiry.payerInput).first();
  if (await payerInput.isVisible().catch(() => false)) {
    const retainedPayer = await payerInput.inputValue().catch(() => "");
    if (matchesConfiguredWaystarPayer(retainedPayer, payerName, projectConfig) && !requireExactSuggestionCommit) {
      logWaystarStage(`selectPayerByName retained payer text matches "${payerName}"`, selectPayerStartedAt);
      if (skipProviderReadiness) return;
      if (await isProviderReady(page, 2000)) return;
      await commitTypedPayerSelection(payerInput);
      if (await isProviderReady(page, 5000)) {
        await waitForProviderReady(page);
        return;
      }
    }

    // SB040's legacy picker should be searched by its full configured name.
    // A broad "BCBS" search can leave the text filled while no result is
    // committed and the provider control remains disabled.
    const searchTerms = payerSearchTerms(payerName, projectConfig);
    const searchStartedAt = Date.now();
    for (const searchTerm of searchTerms) {
      logWaystarStage(`selectPayerByName searching "${searchTerm}"`, searchStartedAt);
      await typePayerSearch(page, payerInput, searchTerm);
      const exactSuggestion = await findExactPayerSuggestion(page, payerName, requireExactSuggestionCommit, projectConfig);
      logWaystarStage(`selectPayerByName search "${searchTerm}" -> ${exactSuggestion ? "exact suggestion" : "no exact suggestion"}`, searchStartedAt);
      if (exactSuggestion) {
        await exactSuggestion.scrollIntoViewIfNeeded().catch(() => {});
        await humanPause(page, 300, 650);
        if (requireExactSuggestionCommit) {
          await commitExactPayerSuggestion(page, payerInput, exactSuggestion, payerName);
        } else {
          await exactSuggestion.click();
        }
        await humanPause(page, 450, 850);
      } else if (projectConfig?.payerSearchText && requireExactSuggestionCommit) {
        throw new Error(`Waystar search "${searchTerm}" did not return the exact payer ${payerName}. No payer was selected.`);
      } else if (searchTerm === payerName) {
        if (projectConfig?.restorePatientLookup && requireExactSuggestionCommit) {
          throw new Error(`Waystar exact payer suggestion ${payerName} was not available. Typed text alone cannot confirm payer selection.`);
        }
        await commitTypedPayerSelection(payerInput);
      }

      if (skipProviderReadiness) {
        const selectedPayer = await payerInput.inputValue().catch(() => "");
        if (matchesConfiguredWaystarPayer(selectedPayer, payerName, projectConfig)) return;
      }

      if (await isProviderReady(page, 5000)) {
        await waitForProviderReady(page);
        return;
      }
    }

    const currentValue = await payerInput.inputValue().catch(() => "");
    throw new Error(`Waystar payer selection did not activate the provider list after trying ${searchTerms.join(", ")}. Expected ${payerName}, found ${currentValue || "blank"}.`);
  }

  const payerSelect = page.locator(WAYSTAR_SELECTORS.inquiry.payerSelect).first();
  if (await payerSelect.isVisible().catch(() => false)) {
    await payerSelect.selectOption({ label: payerName }).catch(async () => {
      const options = await readWaystarSelectOptions(payerSelect);
      const match = options.find((option) => matchesConfiguredWaystarPayer(option.label, payerName, projectConfig));
      if (!match?.value) {
        throw new Error(`Waystar payer ${payerName} was not found in the DDE payer dropdown.`);
      }
      await payerSelect.selectOption(match.value);
    });
    if (skipProviderReadiness) return;
    await waitForProviderReady(page);
    return;
  }

  throw new Error("Waystar payer control was not found on the DDE inquiry page.");
}

async function findExactPayerSuggestion(page: Page, payerName: string, allowDirectTextFallback = false, projectConfig?: WaystarPayerProjectConfig) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const suggestions = page.locator(WAYSTAR_PAYER_SUGGESTION_SELECTOR);
    const count = await suggestions.count().catch(() => 0);
    for (let index = 0; index < count; index += 1) {
      const suggestion = suggestions.nth(index);
      await suggestion.scrollIntoViewIfNeeded().catch(() => {});
      const label = (await suggestion.innerText().catch(() => "")).trim();
      if (matchesConfiguredWaystarPayer(label, payerName, projectConfig)) {
        return suggestion;
      }
    }
    if (allowDirectTextFallback) {
      // The older SB040 suggestion panel does not consistently expose jQuery
      // UI list classes. Find the visible exact result text itself instead.
      const exactLabels = page.getByText(payerName, { exact: true });
      const exactCount = await exactLabels.count().catch(() => 0);
      for (let index = 0; index < exactCount; index += 1) {
        const exactLabel = exactLabels.nth(index);
        if (await exactLabel.isVisible().catch(() => false)) return exactLabel;
      }
    }
    await page.waitForTimeout(250);
  }
  return null;
}

async function waitForProviderReady(page: Page, timeoutMs = 30000): Promise<void> {
  const provider = page.locator(WAYSTAR_SELECTORS.inquiry.provider).first();
  await provider.waitFor({ state: "visible", timeout: timeoutMs });

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const disabled = await provider.isDisabled().catch(() => true);
    if (!disabled) return;
    await page.waitForTimeout(250);
  }

  throw new Error("Waystar provider field did not become active after selecting the payer.");
}

async function typePayerSearch(page: Page, payerInput: Locator, searchTerm: string): Promise<void> {
  await humanPause(page, 250, 600);
  await humanType(payerInput, searchTerm);

  const actualValue = await payerInput.inputValue().catch(() => "");
  if (actualValue.trim() !== searchTerm.trim()) {
    throw new Error(
      `Waystar payer search did not fill correctly. Expected ${searchTerm}, found ${actualValue || "blank"}.`,
    );
  }

  // Keep focus while Waystar opens the autocomplete suggestions.
  await page.waitForTimeout(50);
}

async function isProviderReady(page: Page, timeoutMs = 5000): Promise<boolean> {
  try {
    await waitForProviderReady(page, timeoutMs);
    return true;
  } catch {
    return false;
  }
}

async function commitTypedPayerSelection(payerInput: Locator): Promise<void> {
  await payerInput.press("ArrowDown").catch(() => {});
  await payerInput.press("Enter").catch(() => {});
  await payerInput.page().waitForTimeout(50);
  await payerInput.press("Enter").catch(() => {});
  await payerInput.page().waitForTimeout(50);
  await payerInput.press("Tab").catch(() => {});
  await payerInput.page().waitForTimeout(50);
}

export function findWaystarPatientLookupOption(
  options: Array<{ value: string; label: string }>,
  lookupCode: string,
): { value: string; label: string } | null {
  const normalizedExpectedLabel = lookupCode === "9"
    ? "sbr id lname fname"
    : lookupCode === "49"
    ? "sbr id lname dob"
    : "sbr id lname fname dob";
  const hasCompatibleFields = (label: string) => {
    const text = normalizeText(label);
    const hasSubscriberId = /\b(sbr|subscriber|member)\s+id\b/.test(text);
    const hasLastName = /\b(lname|last name)\b/.test(text);
    const hasFirstName = /\b(fname|first name)\b/.test(text);
    const hasDateOfBirth = /\b(dob|date of birth)\b/.test(text);
    if (lookupCode === "9") return hasSubscriberId && hasLastName && hasFirstName && !hasDateOfBirth;
    if (lookupCode === "49") return hasSubscriberId && hasLastName && hasDateOfBirth && !hasFirstName;
    return hasSubscriberId && hasLastName && hasFirstName && hasDateOfBirth;
  };
  return options.find((option) => option.value === lookupCode) ??
    options.find((option) => normalizeText(option.label) === normalizedExpectedLabel) ??
    options.find((option) => hasCompatibleFields(option.label)) ??
    null;
}

export function findMedRevenuePatientLookupOption(
  options: Array<{ value: string; label: string }>, memberIdAndDobOnly: boolean,
): { value: string; label: string } | null {
  const compatible = options.filter(({ value, label }) => {
    const text = normalizeText(label);
    return Boolean(value) && /\b(sbr|subscriber|member)\s+id\b/.test(text) &&
      /\b(dob|date of birth)\b/.test(text) &&
      (memberIdAndDobOnly || (/\b(lname|last name)\b/.test(text) && /\b(fname|first name)\b/.test(text)));
  });
  return (memberIdAndDobOnly
    ? compatible.find(({ label }) => !/\b(lname|fname|name)\b/.test(normalizeText(label)))
    : undefined) ?? compatible[0] ?? null;
}

export async function restoreMedRevenuePatientLookup(page: Page, memberIdAndDobOnly: boolean): Promise<void> {
  const required = [WAYSTAR_SELECTORS.inquiry.memberId, WAYSTAR_SELECTORS.inquiry.dateOfBirth,
    ...(!memberIdAndDobOnly ? [WAYSTAR_SELECTORS.inquiry.lastName, WAYSTAR_SELECTORS.inquiry.firstName] : [])];
  const fieldsVisible = async () => (await Promise.all(required.map((selector) =>
    page.locator(selector).first().isVisible().catch(() => false)))).every(Boolean);
  if (await fieldsVisible()) return;
  const lookup = page.locator(WAYSTAR_SELECTORS.inquiry.patientLookup).first();
  if (await lookup.isVisible().catch(() => false)) {
    await waitForEnabled(lookup, "Waystar Look Up By");
    const option = findMedRevenuePatientLookupOption(await readWaystarSelectOptions(lookup), memberIdAndDobOnly);
    if (!option) throw new Error("Waystar Look Up By has no option exposing the required Member ID, DOB and patient name fields for this payer.");
    await lookup.selectOption(option.value);
    await waitForBlockingOverlaysToClear(page, 30000);
  }
  for (const selector of required) {
    await page.locator(selector).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {
      throw new Error(`Waystar inquiry field ${selector} was not visible after restoring Look Up By. The portal form is missing the field; this does not indicate missing Excel data.`);
    });
  }
}

async function selectPatientLookupOption(page: Page, lookupCode: string): Promise<void> {
  const lookup = page.locator(WAYSTAR_SELECTORS.inquiry.patientLookup).first();
  await lookup.waitFor({ state: "visible", timeout: 30000 });
  await waitForEnabled(lookup, "Waystar Look Up By");
  const options = await readWaystarSelectOptions(lookup);
  const expected = findWaystarPatientLookupOption(options, lookupCode);
  if (!expected) {
    throw new Error(`Waystar Look Up By option ${lookupCode} was not available.`);
  }
  await lookup.selectOption(expected.value);
  const selectedOption = lookup.locator("option:checked").first();
  const selected = {
    value: await selectedOption.getAttribute("value").then((value) => value || ""),
    label: (await selectedOption.textContent().catch(() => "") || "").trim(),
  };
  if (selected.value !== expected.value || normalizeText(selected.label) !== normalizeText(expected.label)) {
    throw new Error(`Waystar Look Up By selection did not stick. Expected ${expected.label}, found ${selected.label || selected.value || "blank"}.`);
  }
}

/** Configured flows require all four patient fields, regardless of the payer's default lookup. */
export async function ensureWaystarSubscriberLookup(page: Page): Promise<void> {
  console.log("[DEBUG] ensureWaystarSubscriberLookup started");
  // Early exit: if all 4 fields are already visible AND the correct Look Up By option is selected
  const fieldsAlreadyVisible = await Promise.all([
    page.locator(WAYSTAR_SELECTORS.inquiry.memberId).first().isVisible().catch(() => false),
    page.locator(WAYSTAR_SELECTORS.inquiry.lastName).first().isVisible().catch(() => false),
    page.locator(WAYSTAR_SELECTORS.inquiry.firstName).first().isVisible().catch(() => false),
    page.locator(WAYSTAR_SELECTORS.inquiry.dateOfBirth).first().isVisible().catch(() => false),
  ]).then(([a, b, c, d]) => a && b && c && d);
  console.log(`[DEBUG] ensureWaystarSubscriberLookup: fieldsAlreadyVisible=${fieldsAlreadyVisible}`);
  
  const lookup = page.locator(WAYSTAR_SELECTORS.inquiry.patientLookup).first();
  const lookupVisible = await lookup.isVisible().catch(() => false);
  
  if (fieldsAlreadyVisible) {
    // Also verify the Look Up By dropdown has the correct option selected (if visible)
    if (lookupVisible) {
      const currentValue = await lookup.inputValue().catch(() => "");
      const expected = findWaystarPatientLookupOption(await readWaystarSelectOptions(lookup), "10");
      if (expected && currentValue === expected.value) {
        console.log("[DEBUG] ensureWaystarSubscriberLookup: early exit - all fields visible AND correct option selected");
        return;
      }
      console.log(`[DEBUG] ensureWaystarSubscriberLookup: fields visible but lookup value="${currentValue}" != expected="${expected?.value}", continuing to select`);
    } else {
      // Dropdown not visible but fields are present - this payer may not need the lookup selection
      console.log("[DEBUG] ensureWaystarSubscriberLookup: early exit - all fields visible, lookup dropdown not visible (not required for this payer)");
      return;
    }
  }

  // If we get here, either fields aren't visible yet, or dropdown is visible but wrong value
  if (!lookupVisible) {
    // Dropdown not visible and fields not all visible - wait a bit for it to appear
    console.log("[DEBUG] ensureWaystarSubscriberLookup: lookup dropdown not visible, waiting for it to appear");
    try {
      await lookup.waitFor({ state: "visible", timeout: 10000 });
    } catch {
      // Still not visible - check if fields appeared anyway
      const fieldsNowVisible = await Promise.all([
        page.locator(WAYSTAR_SELECTORS.inquiry.memberId).first().isVisible().catch(() => false),
        page.locator(WAYSTAR_SELECTORS.inquiry.lastName).first().isVisible().catch(() => false),
        page.locator(WAYSTAR_SELECTORS.inquiry.firstName).first().isVisible().catch(() => false),
        page.locator(WAYSTAR_SELECTORS.inquiry.dateOfBirth).first().isVisible().catch(() => false),
      ]).then(([a, b, c, d]) => a && b && c && d);
      if (fieldsNowVisible) {
        console.log("[DEBUG] ensureWaystarSubscriberLookup: fields appeared without lookup dropdown, success");
        return;
      }
      throw new Error("Waystar Look Up By dropdown not visible and patient fields not all present.");
    }
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      console.log(`[DEBUG] ensureWaystarSubscriberLookup: attempt ${attempt + 1}/3`);
      await waitForBlockingOverlaysToClear(page, 30000);
      console.log("[DEBUG] ensureWaystarSubscriberLookup: overlays cleared, waiting for lookup visible");
      await lookup.waitFor({ state: "visible", timeout: 10000 });
      console.log("[DEBUG] ensureWaystarSubscriberLookup: lookup visible, waiting for enabled");
      await waitForEnabled(lookup, "Waystar Look Up By");
      console.log("[DEBUG] ensureWaystarSubscriberLookup: lookup enabled, finding option");
      const expected = findWaystarPatientLookupOption(await readWaystarSelectOptions(lookup), "10");
      if (!expected) throw new Error("Waystar Look Up By has no option exposing Member ID, Last Name, First Name and DOB.");
      console.log(`[DEBUG] ensureWaystarSubscriberLookup: expected option value=${expected.value}, label=${expected.label}`);
      if (await lookup.inputValue() !== expected.value) {
        console.log("[DEBUG] ensureWaystarSubscriberLookup: selecting option");
        await lookup.selectOption(expected.value, { timeout: 10000 });
      }
      await waitForBlockingOverlaysToClear(page, 30000);
      console.log("[DEBUG] ensureWaystarSubscriberLookup: waiting for 4 fields visible");
      for (const selector of [WAYSTAR_SELECTORS.inquiry.memberId, WAYSTAR_SELECTORS.inquiry.lastName,
        WAYSTAR_SELECTORS.inquiry.firstName, WAYSTAR_SELECTORS.inquiry.dateOfBirth]) {
        await page.locator(selector).first().waitFor({ state: "visible", timeout: 3000 });
      }
      // A payer/service-type refresh can restore the default after the change event.
      if (await lookup.inputValue() === expected.value) {
        console.log("[DEBUG] ensureWaystarSubscriberLookup: success");
        return;
      }
    } catch (error) {
      console.log(`[DEBUG] ensureWaystarSubscriberLookup: attempt ${attempt + 1} failed: ${error instanceof Error ? error.message : error}`);
      if (page.isClosed()) throw error;
    }
  }
  throw new Error("Waystar inquiry fields were not present on the page before submit: Look Up By must expose Member ID, Last Name, First Name and DOB, with all four fields visible.");
}
async function selectServiceType(page: Page, serviceTypeCode: string): Promise<void> {
  const serviceType = page.locator(WAYSTAR_SELECTORS.inquiry.serviceType).first();
  await serviceType.waitFor({ state: "visible", timeout: 30000 });
  await waitForEnabled(serviceType, "Waystar service type");

  const deadline = Date.now() + 30000;
  let matchingOption: WaystarSelectOption | null = null;
  let latestOptions: WaystarSelectOption[] = [];
  while (Date.now() < deadline) {
    latestOptions = await readWaystarSelectOptions(serviceType);
    matchingOption = findWaystarServiceTypeOption(latestOptions, serviceTypeCode);
    if (matchingOption) break;
    await page.waitForTimeout(250);
  }

  if (!matchingOption) {
    const availableLabels = latestOptions
      .map((option) => option.label)
      .filter(Boolean)
      .join(", ");
    throw new Error(
      `Waystar service type ${serviceTypeCode} was not available in the dropdown. Available options: ${availableLabels || "none"}.`,
    );
  }

  await humanPause(page, 300, 650);
  await commitServiceTypeSelection(page, matchingOption, serviceTypeCode);
}

async function commitServiceTypeSelection(
  page: Page,
  matchingOption: WaystarSelectOption,
  serviceTypeCode: string,
): Promise<void> {
  const serviceType = page.locator(WAYSTAR_SELECTORS.inquiry.serviceType).first();
  let selectedOption: WaystarSelectOption = { value: "", label: "" };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    await waitForBlockingOverlaysToClear(page, 30000);
    await serviceType.waitFor({ state: "visible", timeout: 10000 });
    await waitForEnabled(serviceType, "Waystar service type");

    if (matchingOption.value) {
      await serviceType.selectOption(matchingOption.value, { timeout: 10000 }).catch(() => {});
    } else {
      await serviceType.selectOption({ label: matchingOption.label }, { timeout: 10000 }).catch(() => {});
    }
    await serviceType.evaluate((element) => {
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
      element.dispatchEvent(new Event("blur", { bubbles: true }));
    }).catch(() => {});
    await serviceType.blur().catch(() => {});
    await page.waitForTimeout(200);

    selectedOption = await readSelectedServiceTypeOption(serviceType);
    if (findWaystarServiceTypeOption([selectedOption], serviceTypeCode)) return;

    // Some Waystar DDE selects visually highlight an item but do not commit
    // through Playwright's selectOption. Set the native select directly and
    // emit the same events the legacy page listens for.
    await evaluateWaystarPage(page, (expected) => {
      const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
      const serviceCode = (value: string) => value.trim().match(/^([A-Za-z0-9]{1,3})\b/)?.[1]?.toUpperCase() || "";
      const selects = Array.from(document.querySelectorAll<HTMLSelectElement>("select#ddlSTCCode"));
      const select = selects.find((candidate) => candidate.offsetParent !== null) ?? selects[0];
      if (!select) return false;
      const options = Array.from(select.options);
      const expectedCode = serviceCode(expected.requestedCode);
      const option = options.find((candidate) =>
        Boolean(expected.value) && candidate.value === expected.value
      ) ?? options.find((candidate) =>
        normalize(candidate.textContent || "") === normalize(expected.label)
      ) ?? options.find((candidate) =>
        Boolean(expectedCode) && (serviceCode(candidate.value) === expectedCode || serviceCode(candidate.textContent || "") === expectedCode)
      );
      if (!option) return false;
      select.selectedIndex = options.indexOf(option);
      select.value = option.value;
      select.dispatchEvent(new Event("input", { bubbles: true }));
      select.dispatchEvent(new Event("change", { bubbles: true }));
      select.dispatchEvent(new Event("blur", { bubbles: true }));
      return select.value === option.value;
    }, {
      value: matchingOption.value,
      label: matchingOption.label,
      requestedCode: serviceTypeCode,
    }).catch(() => false);
    await page.waitForTimeout(300);

    selectedOption = await readSelectedServiceTypeOption(serviceType);
    if (findWaystarServiceTypeOption([selectedOption], serviceTypeCode)) return;
  }

  throw new Error(
    `Waystar service type selection did not stick. Expected ${serviceTypeCode}, found ${selectedOption.label || selectedOption.value || "blank"}.`,
  );
}

async function readSelectedServiceTypeOption(serviceType: Locator): Promise<WaystarSelectOption> {
  const selectedServiceOption = serviceType.locator("option:checked").first();
  return {
    value: await selectedServiceOption.getAttribute("value").then((value) => value || "").catch(() => ""),
    label: (await selectedServiceOption.textContent().catch(() => "") || "").trim(),
  };
}

async function commitExactPayerSuggestion(
  page: Page,
  payerInput: Locator,
  suggestion: Locator,
  payerName: string,
): Promise<void> {
  // On the SB040 autocomplete the outer LI remains open when clicked; the
  // selection event is attached to its inner anchor/option text instead.
  const clickable = suggestion.locator("a, [role='option'], .ui-menu-item-wrapper").filter({ hasText: payerName }).first();
  if (await clickable.isVisible().catch(() => false)) {
    await clickable.click({ force: true });
  } else {
    const exactText = suggestion.getByText(payerName, { exact: true }).first();
    if (await exactText.isVisible().catch(() => false)) await exactText.click({ force: true });
    else await suggestion.click({ force: true });
  }

  // Trigger the legacy control's change/blur processing after the result
  // click. This is what activates the dependent Provider control.
  await payerInput.evaluate((element) => {
    element.dispatchEvent(new Event("change", { bubbles: true }));
    element.dispatchEvent(new Event("blur", { bubbles: true }));
  }).catch(() => {});

  const menuClosed = await page.locator(WAYSTAR_PAYER_SUGGESTION_SELECTOR).first()
    .waitFor({ state: "hidden", timeout: 2000 })
    .then(() => true)
    .catch(() => false);
  if (!menuClosed) {
    // Keyboard selection is a safe fallback for the legacy jQuery autocomplete.
    await payerInput.focus();
    await payerInput.press("ArrowDown").catch(() => {});
    await payerInput.press("Enter").catch(() => {});
    await payerInput.press("Tab").catch(() => {});
  }

  const selectedPayer = await payerInput.inputValue().catch(() => "");
  if (!isExactWaystarPayerMatch(selectedPayer, payerName)) {
    throw new Error(`Waystar did not commit the exact payer suggestion ${payerName}. Found ${selectedPayer || "blank"}.`);
  }
}

async function selectServiceTypeByValue(page: Page, value: string): Promise<void> {
  console.log(`[DEBUG] selectServiceTypeByValue: ${value} started`);
  const serviceType = page.locator(WAYSTAR_SELECTORS.inquiry.serviceType).first();
  console.log(`[DEBUG] selectServiceTypeByValue: waiting for visible`);
  await serviceType.waitFor({ state: "visible", timeout: 30000 });
  console.log(`[DEBUG] selectServiceTypeByValue: visible, waiting for enabled`);
  await waitForEnabled(serviceType, "Waystar service type");
  console.log(`[DEBUG] selectServiceTypeByValue: enabled, checking options`);
  const matchingOptions = serviceType.locator(`option[value="${value}"]`);
  if (await matchingOptions.count() === 0) {
    throw new Error(`Waystar service type value ${value} was not available in #ddlSTCCode.`);
  }

  let selectedValue = "";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    console.log(`[DEBUG] selectServiceTypeByValue: attempt ${attempt + 1}/3`);
    await serviceType.selectOption(value).catch(() => {});
    await serviceType.blur().catch(() => {});
    await page.waitForTimeout(200);
    selectedValue = await serviceType.inputValue().catch(() => "");
    if (selectedValue === value) {
      console.log(`[DEBUG] selectServiceTypeByValue: ${value} selected successfully`);
      return;
    }

    // Waystar sometimes rebuilds this dropdown and discards Playwright's
    // selection. Apply the same option through the native select element and
    // emit every event used by the portal's client-side handlers.
    await evaluateWaystarPage(page, (expectedValue) => {
      const selects = Array.from(document.querySelectorAll<HTMLSelectElement>("select#ddlSTCCode"));
      const select = selects.find((candidate) => candidate.offsetParent !== null) ?? selects[0];
      if (!select) return false;
      const optionIndex = Array.from(select.options).findIndex((option) => option.value === expectedValue);
      if (optionIndex < 0) return false;
      select.selectedIndex = optionIndex;
      select.value = expectedValue;
      select.dispatchEvent(new Event("input", { bubbles: true }));
      select.dispatchEvent(new Event("change", { bubbles: true }));
      select.dispatchEvent(new Event("blur", { bubbles: true }));
      return select.value === expectedValue;
    }, value).catch(() => false);
    await page.waitForTimeout(300);
    selectedValue = await serviceType.inputValue().catch(() => "");
    if (selectedValue === value) {
      console.log(`[DEBUG] selectServiceTypeByValue: ${value} selected successfully (eval)`);
      return;
    }
  }

  throw new Error(`Waystar service type selection did not stick after three attempts. Expected value ${value}, found ${selectedValue || "blank"}.`);
}

async function clickAddCodeIfVisible(page: Page): Promise<void> {
  const addCode = page.getByText("Add Code", { exact: true }).first();
  if (!(await addCode.isVisible().catch(() => false))) return;

  await Promise.all([
    page.waitForLoadState("networkidle").catch(() => {}),
    addCode.click(),
  ]).catch(async () => {
    await addCode.click().catch(() => {});
  });
  await page.waitForTimeout(300);
}

async function dismissWaystarDatePicker(page: Page): Promise<void> {
  await page.keyboard.press("Escape").catch(() => {});
}
async function fillVerifiedText(page: Page, selector: string, value: string, label: string, compareAsDate = false): Promise<void> {
  console.log(`[DEBUG] fillVerifiedText: ${label} started, selector=${selector}, value=${value}`);
  const input = page.locator(selector).first();
  await input.waitFor({ state: "visible", timeout: 30000 }).catch(() => {
    throw new Error(`Waystar inquiry field ${label} was not visible after 30 seconds.`);
  });
  console.log(`[DEBUG] fillVerifiedText: ${label} visible, waiting for enabled`);
  await waitForEnabled(input, `Waystar ${label}`);
  console.log(`[DEBUG] fillVerifiedText: ${label} enabled, typing`);
  await humanType(input, value);
  await commitInputValue(input);
  await page.waitForTimeout(50);

  let actualValue = await input.inputValue().catch(() => "");
  let matches = compareAsDate ? waystarDatesMatch(actualValue, value) : actualValue.trim() === value.trim();
  if (!matches) {
    console.log(`[DEBUG] fillVerifiedText: ${label} first attempt failed, actual=${actualValue}, retrying with typeIntoWaystarInput`);
    await typeIntoWaystarInput(input, value, randomBetween(25, 40));
    await commitInputValue(input);
    await page.waitForTimeout(150);
    actualValue = await input.inputValue().catch(() => "");
    matches = compareAsDate ? waystarDatesMatch(actualValue, value) : actualValue.trim() === value.trim();
  }
  if (!matches) {
    console.log(`[DEBUG] fillVerifiedText: ${label} second attempt failed, actual=${actualValue}, retrying with fill`);
    await input.fill(value);
    await commitInputValue(input);
    await page.waitForTimeout(250);
    actualValue = await input.inputValue().catch(() => "");
    matches = compareAsDate ? waystarDatesMatch(actualValue, value) : actualValue.trim() === value.trim();
  }
  if (!matches) {
    throw new Error(`Waystar ${label} did not fill correctly. Expected ${value}, found ${actualValue || "blank"}.`);
  }
  console.log(`[DEBUG] fillVerifiedText: ${label} filled successfully, actual=${actualValue}`);
}

async function commitInputValue(input: Locator): Promise<void> {
  await input.blur().catch(() => {});
}

export async function verifyWaystarMemberIdAndDob(page: Page, memberId: string, dateOfBirth: string): Promise<void> {
  console.log("[DEBUG] verifyWaystarMemberIdAndDob started");
  const actualMemberId = await page.locator(WAYSTAR_SELECTORS.inquiry.memberId).first().inputValue();
  const actualDob = await page.locator(WAYSTAR_SELECTORS.inquiry.dateOfBirth).first().inputValue();
  console.log(`[DEBUG] verifyWaystarMemberIdAndDob: expected memberId=${memberId}, actual=${actualMemberId}, expected DOB=${dateOfBirth}, actual=${actualDob}`);
  if (!memberId.trim() || actualMemberId.trim() !== memberId.trim() || !dateOfBirth || !waystarDatesMatch(actualDob, dateOfBirth)) {
    throw new Error("MedRevenue Member ID or Date of Birth did not retain the input value before submit.");
  }
  console.log("[DEBUG] verifyWaystarMemberIdAndDob passed");
}

export async function repairWaystarMemberIdAndDob(page: Page, memberId: string, dateOfBirth: string): Promise<void> {
  console.log("[DEBUG] repairWaystarMemberIdAndDob started");
  if (!memberId.trim() || !dateOfBirth.trim()) throw new Error("Blue Shield requires a nonempty Member ID and Date of Birth before submit.");
  let mismatches: string[] = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    console.log(`[DEBUG] repairWaystarMemberIdAndDob: attempt ${attempt + 1}/3`);
    await waitForBlockingOverlaysToClear(page, 30000);
    await restoreMedRevenuePatientLookup(page, true);
    // DOB blur can clear an ID that passed its individual fill check. Repair
    // only the changed field so a retained DOB does not trigger another reset.
    const memberInput = page.locator(WAYSTAR_SELECTORS.inquiry.memberId).first();
    if ((await memberInput.inputValue()).trim() !== memberId.trim()) {
      await fillVerifiedText(page, WAYSTAR_SELECTORS.inquiry.memberId, memberId, "Member ID");
    }
    const dobInput = page.locator(WAYSTAR_SELECTORS.inquiry.dateOfBirth).first();
    if (!waystarDatesMatch(await dobInput.inputValue(), dateOfBirth)) {
      await fillVerifiedText(page, WAYSTAR_SELECTORS.inquiry.dateOfBirth, dateOfBirth, "Date of Birth", true);
    }
    await dismissWaystarDatePicker(page);
    await page.waitForTimeout(350);
    await waitForBlockingOverlaysToClear(page, 30000);
    const actualMemberId = await memberInput.inputValue();
    const actualDob = await dobInput.inputValue();
    mismatches = [];
    if (actualMemberId.trim() !== memberId.trim()) mismatches.push(`Member ID ${actualMemberId.trim() ? "changed" : "was cleared"}`);
    if (!waystarDatesMatch(actualDob, dateOfBirth)) mismatches.push(`Date of Birth ${actualDob.trim() ? "changed" : "was cleared"}`);
    if (!mismatches.length) {
      console.log("[DEBUG] repairWaystarMemberIdAndDob passed");
      return;
    }
  }
  throw new Error(`Blue Shield patient values did not remain stable after three repair attempts: ${mismatches.join("; ")}. Inquiry was not submitted.`);
}

export async function repairMedRevenueAetnaUmrPatientFields(
  page: Page,
  expected: { memberId: string; lastName: string; firstName?: string; dateOfBirth?: string },
  payerLabel = "Aetna/UMR",
): Promise<void> {
  console.log(`[DEBUG] repairMedRevenueAetnaUmrPatientFields: ${payerLabel} started`);
  // Demographic blur handlers can clear fields filled earlier. Refill only
  // mismatches so a retained DOB does not repeatedly clear the Member ID.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    console.log(`[DEBUG] repairMedRevenueAetnaUmrPatientFields: attempt ${attempt + 1}/3`);
    await waitForBlockingOverlaysToClear(page, 30000);
    for (const [selector, value, label, date] of [
      [WAYSTAR_SELECTORS.inquiry.dateOfBirth, expected.dateOfBirth, "Date of Birth", true],
      [WAYSTAR_SELECTORS.inquiry.lastName, expected.lastName, "Last Name", false],
      [WAYSTAR_SELECTORS.inquiry.firstName, expected.firstName, "First Name", false],
      [WAYSTAR_SELECTORS.inquiry.memberId, expected.memberId, "Member ID", false],
    ] as const) {
      if (value === undefined) continue;
      const actual = await page.locator(selector).first().inputValue();
      if (date ? !waystarDatesMatch(actual, value) : actual.trim() !== value.trim()) {
        console.log(`[DEBUG] repairMedRevenueAetnaUmrPatientFields: refilling ${label}, expected=${value}, actual=${actual}`);
        await fillVerifiedText(page, selector, value, label, date);
      }
    }
    await dismissWaystarDatePicker(page);
    await page.waitForTimeout(350);
    try {
      await verifyMedRevenueMedicarePatientFields(page, expected);
      console.log(`[DEBUG] repairMedRevenueAetnaUmrPatientFields: ${payerLabel} passed`);
      return;
    } catch {
      if (attempt === 2) throw new Error(`MedRevenue ${payerLabel} patient fields did not retain their input values after three repair attempts. Inquiry was not submitted.`);
    }
  }
}

async function verifyMedRevenueMedicarePatientFields(
  page: Page,
  expected: { memberId: string; lastName: string; firstName?: string; dateOfBirth?: string },
): Promise<void> {
  console.log("[DEBUG] verifyMedRevenueMedicarePatientFields started");
  const actual = {
    memberId: await page.locator(WAYSTAR_SELECTORS.inquiry.memberId).first().inputValue().catch(() => ""),
    lastName: await page.locator(WAYSTAR_SELECTORS.inquiry.lastName).first().inputValue().catch(() => ""),
    firstName: await page.locator(WAYSTAR_SELECTORS.inquiry.firstName).first().inputValue().catch(() => ""),
    dateOfBirth: await page.locator(WAYSTAR_SELECTORS.inquiry.dateOfBirth).first().inputValue().catch(() => ""),
  };
  console.log(`[DEBUG] verifyMedRevenueMedicarePatientFields: expected=${JSON.stringify(expected)}, actual=${JSON.stringify(actual)}`);
  const missing: string[] = [];
  if (actual.memberId.trim() !== expected.memberId.trim()) missing.push(`memberId=${actual.memberId || "blank"}`);
  if (actual.lastName.trim() !== expected.lastName.trim()) missing.push(`lastName=${actual.lastName || "blank"}`);
  if (expected.firstName && actual.firstName.trim() !== expected.firstName.trim()) missing.push(`firstName=${actual.firstName || "blank"}`);
  if (expected.dateOfBirth && !waystarDatesMatch(actual.dateOfBirth, expected.dateOfBirth)) {
    missing.push(`dateOfBirth=${actual.dateOfBirth || "blank"}`);
  }
  if (missing.length) {
    throw new Error(`MedRevenue Medicare patient fields were not present before submit. ${missing.join(", ")}.`);
  }
  console.log("[DEBUG] verifyMedRevenueMedicarePatientFields passed");
}

async function verifySelectedServiceType(page: Page, serviceTypeCode: string): Promise<void> {
  console.log(`[DEBUG] verifySelectedServiceType: ${serviceTypeCode} started`);
  const selected = page.locator(WAYSTAR_SELECTORS.inquiry.serviceType).first().locator("option:checked").first();
  const option = {
    value: await selected.getAttribute("value").then((value) => value || "").catch(() => ""),
    label: (await selected.textContent().catch(() => "") || "").trim(),
  };
  console.log(`[DEBUG] verifySelectedServiceType: current selection value="${option.value}", label="${option.label}"`);
  if (!findWaystarServiceTypeOption([option], serviceTypeCode)) {
    throw new Error(`Waystar Service Type ${serviceTypeCode} was not selected before submit.`);
  }
  console.log(`[DEBUG] verifySelectedServiceType: ${serviceTypeCode} verified`);
}

async function ensureSelectedServiceType(page: Page, serviceTypeCode: string): Promise<void> {
  console.log(`[DEBUG] ensureSelectedServiceType: ${serviceTypeCode} started`);
  try {
    await verifySelectedServiceType(page, serviceTypeCode);
    console.log(`[DEBUG] ensureSelectedServiceType: ${serviceTypeCode} already selected`);
  } catch {
    console.log(`[DEBUG] ensureSelectedServiceType: ${serviceTypeCode} not selected, re-selecting`);
    await waitForBlockingOverlaysToClear(page, 30000);
    await selectServiceTypeByValue(page, serviceTypeCode);
    await verifySelectedServiceType(page, serviceTypeCode);
    console.log(`[DEBUG] ensureSelectedServiceType: ${serviceTypeCode} re-selected successfully`);
  }
}

async function verifyInquiryFieldsBeforeSubmit(
  page: Page,
  expected: {
    serviceTypeCode: string;
    patientLookupCode?: string;
    requireSubscriberLookup?: boolean;
    memberId: string;
    lastName: string;
    firstName: string;
    dateOfBirth: string;
    skipFirstName?: boolean;
    skipDateOfBirth?: boolean;
  },
  retryCount = 0,
): Promise<void> {
  console.log(`[DEBUG] verifyInquiryFieldsBeforeSubmit started, retryCount=${retryCount}`);
  const snapshot = await readInquirySnapshot(page);
  console.log(`[DEBUG] verifyInquiryFieldsBeforeSubmit snapshot:`, snapshot);
  const missing: string[] = [];

  if (!findWaystarServiceTypeOption([
    { value: snapshot.serviceTypeValue, label: snapshot.serviceTypeLabel },
  ], expected.serviceTypeCode)) {
    missing.push(`serviceType=${snapshot.serviceTypeLabel || snapshot.serviceTypeValue || "blank"}`);
  }
  // Only validate patientLookup if the dropdown is actually visible on the page
  const patientLookupVisible = await page.locator(WAYSTAR_SELECTORS.inquiry.patientLookup).first().isVisible().catch(() => false);
  console.log(`[DEBUG] verifyInquiryFieldsBeforeSubmit: patientLookupVisible=${patientLookupVisible}`);
  if (patientLookupVisible && (expected.patientLookupCode || expected.requireSubscriberLookup) && !findWaystarPatientLookupOption([
    { value: snapshot.patientLookupValue, label: snapshot.patientLookupLabel },
  ], expected.patientLookupCode ?? "10")) {
    missing.push(`patientLookup=${snapshot.patientLookupLabel || snapshot.patientLookupValue || "blank"}`);
  }
  if (snapshot.memberId.trim() !== expected.memberId.trim()) {
    missing.push(`memberId=${snapshot.memberId || "blank"}`);
  }
  if (snapshot.lastName.trim() !== expected.lastName.trim()) {
    missing.push(`lastName=${snapshot.lastName || "blank"}`);
  }
  if (!expected.skipFirstName && snapshot.firstName.trim() !== expected.firstName.trim()) {
    missing.push(`firstName=${snapshot.firstName || "blank"}`);
  }
  if (!expected.skipDateOfBirth && !waystarDatesMatch(snapshot.dateOfBirth, expected.dateOfBirth)) {
    missing.push(`dateOfBirth=${snapshot.dateOfBirth || "blank"}`);
  }

  if (missing.length > 0 && retryCount === 0) {
    console.log(`[DEBUG] verifyInquiryFieldsBeforeSubmit: missing fields, retrying: ${missing.join(", ")}`);
    await dismissWaystarDatePicker(page);
    await selectServiceType(page, expected.serviceTypeCode);
    if (expected.patientLookupCode) {
      await selectPatientLookupOption(page, expected.patientLookupCode);
    } else if (expected.requireSubscriberLookup) {
      await ensureWaystarSubscriberLookup(page);
    }
    await fillVerifiedText(page, WAYSTAR_SELECTORS.inquiry.memberId, expected.memberId, "Member ID");
    await fillVerifiedText(page, WAYSTAR_SELECTORS.inquiry.lastName, expected.lastName, "Last Name");
    if (!expected.skipFirstName) {
      await fillVerifiedText(page, WAYSTAR_SELECTORS.inquiry.firstName, expected.firstName, "First Name");
    }
    if (!expected.skipDateOfBirth) {
      await fillVerifiedText(page, WAYSTAR_SELECTORS.inquiry.dateOfBirth, expected.dateOfBirth, "Date of Birth", true);
    }
    await dismissWaystarDatePicker(page);
    return verifyInquiryFieldsBeforeSubmit(page, expected, 1);
  }
  if (missing.length > 0) {
    throw new Error(`Waystar inquiry fields were not present on the page before submit after one refill. ${missing.join(", ")}.`);
  }
  console.log("[DEBUG] verifyInquiryFieldsBeforeSubmit passed");
}

function waystarDatesMatch(actual: string, expected: string): boolean {
  try {
    return normalizeWaystarDate(actual) === normalizeWaystarDate(expected);
  } catch {
    return false;
  }
}

async function readInquirySnapshot(page: Page): Promise<WaystarInquirySnapshot> {
  const serviceType = page.locator(WAYSTAR_SELECTORS.inquiry.serviceType).first();
  const selectedServiceOption = serviceType.locator("option:checked").first();
  const selectedService = {
    value: await selectedServiceOption.getAttribute("value").then((value) => value || "").catch(() => ""),
    label: (await selectedServiceOption.textContent().catch(() => "") || "").trim(),
  };

  const patientLookup = page.locator(WAYSTAR_SELECTORS.inquiry.patientLookup).first();
  const selectedPatientLookupOption = patientLookup.locator("option:checked").first();
  const selectedPatientLookup = {
    value: await selectedPatientLookupOption.getAttribute("value").then((value) => value || "").catch(() => ""),
    label: (await selectedPatientLookupOption.textContent().catch(() => "") || "").trim(),
  };

  return {
    serviceTypeValue: selectedService.value,
    serviceTypeLabel: selectedService.label,
    patientLookupValue: selectedPatientLookup.value,
    patientLookupLabel: selectedPatientLookup.label,
    memberId: await page.locator(WAYSTAR_SELECTORS.inquiry.memberId).first().inputValue().catch(() => ""),
    lastName: await page.locator(WAYSTAR_SELECTORS.inquiry.lastName).first().inputValue().catch(() => ""),
    firstName: await page.locator(WAYSTAR_SELECTORS.inquiry.firstName).first().inputValue().catch(() => ""),
    dateOfBirth: await page.locator(WAYSTAR_SELECTORS.inquiry.dateOfBirth).first().inputValue().catch(() => ""),
  };
}

async function selectProvider(page: Page, credentials: WaystarCredentials): Promise<void> {
  const provider = page.locator(WAYSTAR_SELECTORS.inquiry.provider).first();
  await provider.waitFor({ state: "visible", timeout: 30000 });
  if (credentials.providerId) {
    await humanPause(page, 300, 650);
    await provider.selectOption(credentials.providerId);
    return;
  }
  if (credentials.providerName) {
    await humanPause(page, 300, 650);
    await provider.selectOption({ label: credentials.providerName }).catch(async () => {
      const normalizedTarget = normalizeText(credentials.providerName || "");
      const options = await readWaystarSelectOptions(provider);
      const match = options.find((option) => normalizeText(option.label) === normalizedTarget);
      if (!match?.value) {
        throw new Error(`Waystar provider ${credentials.providerName} was not found in the inquiry form.`);
      }
      await provider.selectOption(match.value);
    });
  }
}

async function selectProviderWithProjectFallback(
  page: Page,
  credentials: WaystarCredentials,
  projectConfig?: WaystarPayerProjectConfig,
): Promise<void> {
  const startedAt = Date.now();
  logWaystarStage("selectProvider started", startedAt);
  try {
    await selectProvider(page, credentials);
    if (credentials.providerId || credentials.providerName || !projectConfig?.provider) {
      logWaystarStage("selectProvider completed", startedAt);
      return;
    }
  } catch (error) {
    if (projectConfig?.allowAutoPopulatedProviderFallback && await isAutoPopulatedProviderReady(page)) {
      logWaystarStage("selectProvider completed via auto-populated provider fallback", startedAt);
      return;
    }
    if (!projectConfig?.provider?.id && !projectConfig?.provider?.name) throw error;
  }

  await selectProvider(page, {
    ...credentials,
    providerId: projectConfig?.provider?.id,
    providerName: projectConfig?.provider?.name,
  });
  logWaystarStage("selectProvider completed via project provider fallback", startedAt);
}

async function isAutoPopulatedProviderReady(page: Page): Promise<boolean> {
  const provider = page.locator([
    "input[id*='provider' i]:visible",
    "input[name*='provider' i]:visible",
    "input[aria-label*='provider' i]:visible",
  ].join(", ")).first();
  if (!(await provider.isVisible().catch(() => false))) return false;
  if (await provider.isDisabled().catch(() => true)) return false;
  return Boolean((await provider.inputValue().catch(() => "")).trim());
}

export async function fillPlanDatesFromDateOfService(
  page: Page,
  dateOfService: string,
  projectConfig: WaystarPayerProjectConfig,
): Promise<void> {
  console.log("[DEBUG] fillPlanDatesFromDateOfService started");
  const planDate = normalizeWaystarDate(dateOfService);
  if (!planDate) throw new Error("DOS is missing for this row. Cannot submit Waystar eligibility using the default Plan Date.");
  console.log(`[DEBUG] fillPlanDatesFromDateOfService: planDate=${planDate}`);
  const fromSelector = projectConfig.selectorFallbacks?.planDateFrom ?? "#txtPlanFrom";
  const toSelector = projectConfig.selectorFallbacks?.planDateTo ?? "#txtPlanTo";
  if (projectConfig.typePlanDate) {
    // UHC exposes a single visible Plan Date. Use real input/blur events so
    // its date widget commits the DOS before moving to the service code.
    await fillVerifiedText(page, `${fromSelector}:visible`, planDate, "Plan Date", true);
    const visibleToSelector = `${toSelector}:visible`;
    if (!projectConfig.planDateToOptional || await page.locator(visibleToSelector).first().isVisible()) {
      await fillVerifiedText(page, visibleToSelector, planDate, "Plan Date To", true);
    }
    await dismissWaystarDatePicker(page);
    console.log("[DEBUG] fillPlanDatesFromDateOfService (typePlanDate) completed");
    return;
  }
  const fromInput = page.locator(fromSelector).first();
  const toInput = page.locator(toSelector).first();
  console.log("[DEBUG] fillPlanDatesFromDateOfService: waiting for fromInput visible");
  await fromInput.waitFor({ state: "visible", timeout: 30000 });
  console.log("[DEBUG] fillPlanDatesFromDateOfService: fromInput visible, waiting for enabled");
  await waitForEnabled(fromInput, "Waystar Plan Date From");
  console.log("[DEBUG] fillPlanDatesFromDateOfService: fromInput enabled");
  const hasToInput = projectConfig.planDateToOptional
    ? await toInput.isVisible().catch(() => false)
    : true;
  if (hasToInput) {
    console.log("[DEBUG] fillPlanDatesFromDateOfService: waiting for toInput visible");
    await toInput.waitFor({ state: "visible", timeout: 30000 });
    console.log("[DEBUG] fillPlanDatesFromDateOfService: toInput visible, waiting for enabled");
    await waitForEnabled(toInput, "Waystar Plan Date To");
    console.log("[DEBUG] fillPlanDatesFromDateOfService: toInput enabled");
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    console.log(`[DEBUG] fillPlanDatesFromDateOfService: attempt ${attempt + 1}/2`);
    await evaluateWaystarPage(page, (args) => {
      const from = document.querySelector<HTMLInputElement>(args.fromSelector);
      const to = args.hasToInput ? document.querySelector<HTMLInputElement>(args.toSelector) : null;
      if (!from || (!args.toOptional && !to)) throw new Error("Waystar Plan Date inputs were not found.");
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (!setter) throw new Error("Browser input value setter is unavailable.");
      // Set both values before dispatching either change event so Waystar never
      // validates a temporary range containing one old/default date.
      setter.call(from, args.value);
      if (to) setter.call(to, args.value);
      for (const input of [from, to].filter((entry): entry is HTMLInputElement => Boolean(entry))) {
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
        input.dispatchEvent(new Event("blur", { bubbles: true }));
      }
    }, { fromSelector, toSelector, value: planDate, hasToInput, toOptional: projectConfig.planDateToOptional === true });
    await dismissWaystarDatePicker(page);
    await page.waitForTimeout(150);
    const actualFrom = await fromInput.inputValue().catch(() => "");
    const actualTo = hasToInput ? await toInput.inputValue().catch(() => "") : "";
    console.log(`[DEBUG] fillPlanDatesFromDateOfService: actualFrom=${actualFrom}, actualTo=${actualTo}`);
    if (waystarDatesMatch(actualFrom, planDate) && (!hasToInput || waystarDatesMatch(actualTo, planDate))) {
      console.log("[DEBUG] fillPlanDatesFromDateOfService passed");
      return;
    }
  }
  if (projectConfig.retryPlanDatesWithKeyboard) {
    // UMR's widget may discard values assigned through script. Retry the same
    // input DOS via keyboard; response dates never participate in this step.
    console.log("[DEBUG] fillPlanDatesFromDateOfService: retrying with keyboard");
    await waitForBlockingOverlaysToClear(page, 30000);
    await fillVerifiedText(page, `${fromSelector}:visible`, planDate, "Plan Date From", true);
    const visibleToInput = projectConfig.planDateToOptional
      ? await toInput.isVisible().catch(() => false)
      : hasToInput;
    if (visibleToInput) await fillVerifiedText(page, `${toSelector}:visible`, planDate, "Plan Date To", true);
    await dismissWaystarDatePicker(page);
    await page.waitForTimeout(200);
    await waitForBlockingOverlaysToClear(page, 30000);
  }
  const finalHasToInput = projectConfig.planDateToOptional
    ? await toInput.isVisible().catch(() => false)
    : hasToInput;
  const actualFrom = await fromInput.inputValue().catch(() => "");
  const actualTo = finalHasToInput ? await toInput.inputValue().catch(() => "") : "";
  console.log(`[DEBUG] fillPlanDatesFromDateOfService: final actualFrom=${actualFrom}, actualTo=${actualTo}`);
  if (waystarDatesMatch(actualFrom, planDate) && (!finalHasToInput || waystarDatesMatch(actualTo, planDate))) {
    console.log("[DEBUG] fillPlanDatesFromDateOfService passed (final check)");
    return;
  }
  throw new Error(
    `MedRevenue Plan Date(s) did not retain the input DOS ${planDate}. From=${actualFrom || "blank"}, To=${finalHasToInput ? actualTo || "blank" : "not shown"}.`,
  );
}

export function payerSearchTerms(payerName: string, projectConfig?: WaystarPayerProjectConfig): string[] {
  if (projectConfig?.payerSearchText?.trim()) return [projectConfig.payerSearchText.trim()];
  if (projectConfig?.requireExactPayerSuggestionCommit) return [payerName];
  const normalized = normalizeText(payerName);
  if (extractWaystarPayerId(payerName) === "61101" && normalized.includes("humana")) {
    return ["humana"];
  }
  if (normalized.includes("aarp medicare advantage choice plan")) {
    return ["AARP Medicare Advantage Choice Plan", payerName];
  }
  if (extractWaystarPayerId(payerName) === "87726") {
    return ["UHC", payerName];
  }
if (normalized.includes("united healthcare") && normalized.includes("all states")) {
    return ["UHC", payerName];
  }
  if (!normalized.includes("bcbs") && !normalized.includes("blue cross")) return [payerName];

  const state = normalized.includes("texas") ? "Texas" : normalized.includes("florida") ? "Florida" : "";
  return Array.from(new Set(["BCBS", state ? `BCBS ${state}` : "", payerName].filter(Boolean)));
}

async function waitForWaystarEligibilityOutcome(
  page: Page,
  timeoutMs: number,
  isCancelled?: () => boolean,
  onWaiting?: (elapsedSeconds: number) => Promise<void>,
): Promise<"response" | "timeout" | "login" | "stalled" | "cancelled"> {
  console.log(`[DEBUG] waitForWaystarEligibilityOutcome started, timeout=${timeoutMs}ms`);
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  let nextHeartbeatAt = startedAt + 15000;
  let pollCount = 0;
  while (Date.now() < deadline) {
    if (isCancelled?.()) {
      console.log("[DEBUG] waitForWaystarEligibilityOutcome: cancelled");
      return "cancelled";
    }
    if (page.isClosed()) {
      console.log("[DEBUG] waitForWaystarEligibilityOutcome: page closed");
      return "stalled";
    }
    if (onWaiting && Date.now() >= nextHeartbeatAt) {
      await onWaiting(Math.round((Date.now() - startedAt) / 1000));
      nextHeartbeatAt = Date.now() + 15000;
    }
    pollCount++;
    const state = await evaluateWaystarPage(page, ({ overallStatusSelector, sectionStatusSelector }) => {
      const bodyText = document.body?.innerText || "";
      if (/Eligibility Inquiry Timed Out/i.test(bodyText)) return "timeout";
      if (/login\.zirmed\.com/i.test(location.href) || document.querySelector("#loginName")) return "login";

      const overallStatus = document.querySelector(overallStatusSelector)?.textContent || "";
      const sectionStatuses = Array.from(document.querySelectorAll(sectionStatusSelector))
        .map((element) => element.textContent || "")
        .join(" ");
      const returnedStatus = `${overallStatus} ${sectionStatuses}`;
      const hasCoverageOutcome = /\b(?:inactive|active)\b/i.test(returnedStatus) ||
        /\b(?:failed at payer|subscriber not found)\b/i.test(returnedStatus) ||
        /\b(?:inactive|active)\s+coverage\b/i.test(bodyText);
      const hasRenderedResult = Boolean(document.querySelector("#btnUpdateInquiry")) &&
        (Boolean(document.querySelector(".SectionHeader")) || /Coverage Details/i.test(bodyText));
      return hasCoverageOutcome || hasRenderedResult ? "response" : "waiting";
    }, {
      overallStatusSelector: sanitizeDomSelector(WAYSTAR_SELECTORS.inquiry.activeCoverage),
      sectionStatusSelector: sanitizeDomSelector(WAYSTAR_SELECTORS.inquiry.sectionStatus),
    }).catch(() => "waiting") as "response" | "timeout" | "login" | "waiting";

    if (pollCount % 10 === 0) {
      console.log(`[DEBUG] waitForWaystarEligibilityOutcome: poll ${pollCount}, state=${state}`);
    }
    if (state !== "waiting") {
      console.log(`[DEBUG] waitForWaystarEligibilityOutcome: returning ${state}`);
      return state;
    }
    await page.waitForTimeout(1000);
  }
  console.log("[DEBUG] waitForWaystarEligibilityOutcome: timed out, returning stalled");
  return "stalled";
}
async function waitForBlockingOverlaysToClear(page: Page, timeoutMs: number): Promise<void> {
  console.log(`[DEBUG] waitForBlockingOverlaysToClear started, timeout=${timeoutMs}ms`);
  const overlays = page.locator(WAYSTAR_SELECTORS.inquiry.blockingOverlay);
  const deadline = Date.now() + timeoutMs;
  let logged = false;
  while (Date.now() < deadline) {
    const count = await overlays.count().catch(() => 0);
    if (count === 0) {
      console.log("[DEBUG] waitForBlockingOverlaysToClear completed - no overlays");
      return;
    }
    if (!logged) {
      console.log(`[DEBUG] waitForBlockingOverlaysToClear: ${count} overlay(s) present, waiting...`);
      logged = true;
    }
    await page.waitForTimeout(500);
  }
  throw new Error(`Waystar remained on its loading screen for ${Math.round(timeoutMs / 1000)} seconds.`);
}
async function recoverStaleInquiryOverlay(page: Page): Promise<void> {
  const overlays = page.locator(WAYSTAR_SELECTORS.inquiry.blockingOverlay);
  if (await overlays.count().catch(() => 0) === 0) return;

  await overlays.first().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
  if (await overlays.count().catch(() => 0) === 0) return;

  await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
  await waitForInquiryControls(page);
}
async function humanType(locator: Locator, value: string): Promise<void> {
  // Waystar can leave its jQuery date picker over other form fields between
  // inquiries. Programmatic focus avoids a pointer click being intercepted by
  // the calendar while still sending keyboard input to the field.
  const delay = authenticatedWaystarContexts.has(locator.page().context())
    ? randomBetween(8, 18)
    : randomBetween(85, 140);
  await typeIntoWaystarInput(locator, value, delay);
}

async function typeIntoWaystarInput(locator: Locator, value: string, delay: number): Promise<void> {
  await locator.focus();
  await locator.press("Control+A").catch(() => {});
  await locator.press("Backspace").catch(() => {});
  try {
    await locator.pressSequentially(value, { delay, timeout: 5000 });
  } catch (error) {
    if (!isPlaywrightTimeout(error)) throw error;
    await setInputValueWithEvents(locator, value);
  }
}

async function setInputValueWithEvents(locator: Locator, value: string): Promise<void> {
  await locator.evaluate((element, nextValue) => {
    if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) {
      throw new Error("Waystar text field was not an input element.");
    }
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")?.set ||
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (!setter) throw new Error("Browser input value setter is unavailable.");
    setter.call(element, nextValue);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    element.dispatchEvent(new Event("blur", { bubbles: true }));
  }, value);
}

function isPlaywrightTimeout(error: unknown): boolean {
  return error instanceof Error && /timeout/i.test(error.message);
}
async function humanPause(page: Page, minimumMs = 300, maximumMs = 600): Promise<void> {
  if (authenticatedWaystarContexts.has(page.context())) return;
  await page.waitForTimeout(randomBetween(minimumMs, maximumMs));
}
function randomBetween(minimum: number, maximum: number): number {
  return Math.floor(Math.random() * (maximum - minimum + 1)) + minimum;
}

function normalizeServiceTypeCode(value?: string): string | null {
  const text = (value || "").trim();
  if (!text) return null;
  const match = text.match(/^([A-Za-z0-9]{1,3})\b/);
  return match ? match[1].toUpperCase() : null;
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

function normalizeQuestion(value: string): string {
  return normalizeText(value)
    .replace(/\bwhat was\b/g, "")
    .replace(/\bwhat is\b/g, "")
    .replace(/\bwhat was your\b/g, "")
    .replace(/\bwhat is your\b/g, "")
    .trim();
}

function normalizePayerSuggestion(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function extractWaystarPayerId(value: string): string {
  const match = value.match(/\(([a-z]{0,3}\d{3,})\)\s*$/i);
  return match?.[1]?.toLowerCase() || "";
}

function sanitizeDomSelector(selector: string): string {
  return selector.replace(/:visible/g, "");
}

async function waitForEnabled(locator: Locator, label: string): Promise<void> {
  console.log(`[DEBUG] waitForEnabled: ${label} started`);
  const deadline = Date.now() + 30000;
  let logged = false;
  while (Date.now() < deadline) {
    const disabled = await locator.isDisabled().catch(() => true);
    if (!disabled) {
      console.log(`[DEBUG] waitForEnabled: ${label} enabled`);
      return;
    }
    if (!logged) {
      console.log(`[DEBUG] waitForEnabled: ${label} still disabled, waiting...`);
      logged = true;
    }
    await locator.page().waitForTimeout(250);
  }

  throw new Error(`${label} did not become enabled.`);
}





