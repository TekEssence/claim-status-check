import ExcelJS from "exceljs";
import { errors, type Page } from "playwright-core";
import { launchAutomationBrowser } from "@/backend/src/core/browser";
import { closeAutomationResources, getAutomationRuntimeConfig } from "@/backend/src/core/runtime-config";
import { waitForScrapeJobInput } from "@/backend/src/jobs/job-store";
import type { AutomationRunner } from "../../../types";
import type { EligibilityRunInput } from "../../types";
import { normalizeWaystarDate } from "../waystar/dates";
import { readApexNoridianCredentials, type NoridianCredentials } from "./apex-credentials";
import { APEX_NORIDIAN_BENEFIT_TABS, APEX_NORIDIAN_OUTPUT_HEADERS, parseApexNoridianResult, readApexNoridianPartB, readApexNoridianTransactionId, readNoridianBenefitSections, reportsNoBenefits, type ApexNoridianPrimaryPlan, type ApexNoridianResult, type ApexNoridianStay } from "./apex-result";

export type ApexNoridianRunInput = Omit<EligibilityRunInput, "projectId"> & { projectId: "apex" };

const normalize = (value: unknown) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const cellText = (value: ExcelJS.CellValue) => value && typeof value === "object" && "text" in value ? String(value.text ?? "").trim() : String(value ?? "").trim();
const emptyResult = (): ApexNoridianResult => Object.fromEntries(APEX_NORIDIAN_OUTPUT_HEADERS.map((header) => [header, ""])) as ApexNoridianResult;
const outputValue = (value: string) => value.trim() || "-";

function styleNoridianOutputColumns(sheet: ExcelJS.Worksheet, outputColumns: Map<string, number>) {
  const headerRow = sheet.getRow(1);
  headerRow.eachCell({ includeEmpty: false }, (cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E78" } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.border = {
      top: { style: "thin", color: { argb: "FFB4C6E7" } },
      left: { style: "thin", color: { argb: "FFB4C6E7" } },
      bottom: { style: "thin", color: { argb: "FFB4C6E7" } },
      right: { style: "thin", color: { argb: "FFB4C6E7" } },
    };
  });
  for (const [header, column] of outputColumns) {
    sheet.getColumn(column).width = header === "Notes" || header in APEX_NORIDIAN_BENEFIT_TABS
      ? 64
      : Math.max(14, Math.min(32, header.length + 2));
  }
  headerRow.height = Math.max(headerRow.height || 15, 30);
}

function styleNoridianOutputCell(cell: ExcelJS.Cell) {
  cell.alignment = { vertical: "top", wrapText: true };
  cell.border = {
    top: { style: "thin", color: { argb: "FFD9E2F3" } },
    left: { style: "thin", color: { argb: "FFD9E2F3" } },
    bottom: { style: "thin", color: { argb: "FFD9E2F3" } },
    right: { style: "thin", color: { argb: "FFD9E2F3" } },
  };
}

function copyWorksheetValues(source: ExcelJS.Worksheet, target: ExcelJS.Worksheet) {
  source.eachRow({ includeEmpty: true }, (sourceRow, rowNumber) => {
    const targetRow = target.getRow(rowNumber);
    sourceRow.eachCell({ includeEmpty: true }, (sourceCell, columnNumber) => {
      targetRow.getCell(columnNumber).value = sourceCell.value;
    });
    targetRow.height = sourceRow.height;
  });
  for (let column = 1; column <= source.columnCount; column += 1) {
    target.getColumn(column).width = source.getColumn(column).width;
  }
}

function styleLogSheet(sheet: ExcelJS.Worksheet) {
  const header = sheet.getRow(1);
  header.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF5B9BD5" } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  });
  header.height = 26;
  sheet.columns.forEach((column) => { column.width = 24; });
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber > 1) row.eachCell((cell) => { cell.alignment = { vertical: "top", wrapText: true }; });
  });
}

function apexNoridianNameOrders(patientName: string) {
  const parts = patientName.split(",").map((part) => part.trim());
  const [left, right, initial] = parts;
  const validSuffix = parts.length === 2 || (parts.length === 3 && /^\p{L}\.?$/u.test(initial));
  if (!left || !right || !validSuffix) {
    throw new Error('Patient Name must contain two comma-separated names with an optional trailing initial.');
  }
  return [
    { firstName: left, lastName: right },
    { firstName: right, lastName: left },
  ];
}

function requireFile(formData: FormData, key: string, label: string): File {
  const file = formData.get(key);
  if (!(file instanceof File) || !file.size) throw new Error(`${label} is required.`);
  return file;
}

async function acceptDisclaimer(page: Page) {
  const accept = page.getByRole("button", { name: /^Accept$/i }).first();
  if (await accept.isVisible({ timeout: 3000 }).catch(() => false)) await accept.click();
}

async function enterNoridianLoginValue(page: Page, selector: "#username" | "#password", value: string, label: string) {
  const field = page.locator(selector);
  await field.waitFor({ state: "visible", timeout: 30_000 });
  await field.scrollIntoViewIfNeeded();
  // Noridian intentionally renders login inputs readonly and removes the
  // attribute from its onfocus handler. Remove it after an explicit focus so
  // Playwright does not wait forever for the field to become editable.
  await field.focus();
  await field.evaluate((element: HTMLInputElement) => {
    element.readOnly = false;
    element.removeAttribute("readonly");
  });
  await field.click({ force: true });
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Backspace");
  // Noridian flags programmatic fill() as browser autofill. Dispatch genuine
  // key events so the portal observes normal user-style credential entry.
  await field.pressSequentially(value, { delay: selector === "#password" ? 110 : 70 });
  if (await field.inputValue() !== value) throw new Error(`Noridian ${label} field did not retain the entered value.`);
}

async function continueNoridianAutofillWarning(page: Page, timeoutMs = 8000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      const continueButton = frame.locator("button#btn-continue").first();
      if (!await continueButton.isVisible({ timeout: 250 }).catch(() => false)) continue;
      await continueButton.scrollIntoViewIfNeeded().catch(() => {});
      await continueButton.waitFor({ state: "visible", timeout: 5000 });
      let clicked = await continueButton.click({ force: true, timeout: 3000 }).then(() => true).catch(() => false);
      if (!clicked || await continueButton.isVisible({ timeout: 1000 }).catch(() => false)) {
        clicked = await continueButton.evaluate((button: HTMLElement) => {
          for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
            button.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
          }
          return true;
        }).catch(() => false);
      }
      if (!clicked) throw new Error("Noridian password-autofill Continue button was visible but could not be clicked.");
      const closed = await continueButton.waitFor({ state: "hidden", timeout: 10_000 }).then(() => true).catch(() => false);
      if (!closed) throw new Error("Noridian Continue was clicked, but the password-autofill dialog remained open.");
      return true;
    }
    await page.waitForTimeout(200);
  }
  return false;
}

async function selectNoridianEmailOtpDelivery(page: Page): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      const heading = frame.getByText(/choose the delivery method for your one-time passcode/i).first();
      if (!await heading.isVisible({ timeout: 250 }).catch(() => false)) continue;

      // Noridian renders the delivery name as a span; it is not itself the
      // checkbox. Use that stable span to stay inside the Email option row.
      const emailText = frame.locator("span.dispName").filter({ hasText: /^\s*Email\s*$/i }).first();
      await emailText.waitFor({ state: "visible", timeout: 5000 });
      const associatedEmailControl = emailText.locator(
        'xpath=ancestor::*[.//input[@type="radio" or @type="checkbox"]][1]//input[@type="radio" or @type="checkbox"]',
      ).first();
      const emailControl = await associatedEmailControl.count() ? associatedEmailControl : frame.locator([
        'input[type="radio"][value*="email" i]',
        'input[type="checkbox"][value*="email" i]',
        'input[type="radio"][id*="email" i]',
        'input[type="checkbox"][id*="email" i]',
        'input[type="radio"][name*="email" i]',
        'input[type="checkbox"][name*="email" i]',
        'input[type="radio"]',
        'input[type="checkbox"]',
        '[role="radio"]',
        '[role="checkbox"]',
      ].join(", ")).first();

      let selected = false;
      if (await emailControl.count()) {
        selected = await emailControl.evaluate((control: HTMLElement) => {
          if (control instanceof HTMLInputElement) {
            if (!control.checked) control.click();
            if (!control.checked) {
              control.checked = true;
              control.dispatchEvent(new Event("input", { bubbles: true }));
              control.dispatchEvent(new Event("change", { bubbles: true }));
            }
            return control.checked;
          }
          control.click();
          return control.getAttribute("aria-checked") === "true";
        }).catch(() => false);
      }
      if (!selected) {
        // The visible square is commonly a sibling of span.dispName. Clicking
        // the enclosing Email option lets the portal's own widget handler run.
        await emailText.evaluate((span) => {
          let option: HTMLElement | null = span.parentElement;
          for (let depth = 0; option && depth < 5; depth += 1, option = option.parentElement) {
            const input = option.querySelector<HTMLInputElement>('input[type="radio"], input[type="checkbox"]');
            if (input) {
              input.click();
              return;
            }
          }
          (span.parentElement ?? span as HTMLElement).click();
        }).catch(() => {});
        selected = await emailControl.isChecked().catch(() => false);
      }
      if (!selected) {
        const box = await emailText.boundingBox();
        if (box) {
          await page.mouse.click(Math.max(1, box.x - 42), box.y + box.height / 2);
          selected = await emailControl.isChecked().catch(() => true);
        }
      }
      if (!selected) throw new Error("Noridian Email delivery option was visible but could not be selected.");

      const submit = frame.getByRole("button", { name: /^Submit$/i }).first()
        .or(frame.locator('input[type="submit"][value="Submit"], input[type="button"][value="Submit"]').first());
      await submit.waitFor({ state: "visible", timeout: 10_000 });
      await submit.click({ force: true });
      return;
    }
    await page.waitForTimeout(250);
  }
  // Some accounts proceed directly to the OTP input without asking for a
  // delivery method; do not fail that supported path.
  if (await page.locator("#EMailPassword").isVisible({ timeout: 1000 }).catch(() => false)) return;
  throw new Error("Noridian did not display either the email delivery selection or the OTP input after login.");
}

const NORIDIAN_PORTAL_HOME = "https://www.noridianmedicareportal.com/group/end-user";
const NORIDIAN_PORTAL_MENU = "Eligibility or MBI Lookup";

export async function openApexNoridianPortalHome(page: Page, onRetry: (attempt: number) => Promise<void>): Promise<void> {
  const menu = page.getByText(NORIDIAN_PORTAL_MENU, { exact: false }).first();
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (await menu.isVisible()) return;
    try {
      await page.goto(NORIDIAN_PORTAL_HOME, { waitUntil: "domcontentloaded", timeout: 30_000 });
      return;
    } catch (error) {
      const retryable = error instanceof errors.TimeoutError || (error instanceof Error
        && /net::ERR_(?:NETWORK_CHANGED|INTERNET_DISCONNECTED|CONNECTION_RESET|CONNECTION_CLOSED|TIMED_OUT|ABORTED)\b/i.test(error.message));
      if (!retryable) throw error;
      // A portal redirect can interrupt navigation while the destination is still loading.
      try {
        await menu.waitFor({ state: "visible", timeout: 4000 });
        return;
      } catch (waitError) {
        if (!(waitError instanceof errors.TimeoutError)) throw waitError;
      }
      if (attempt === maxAttempts) {
        throw new Error("Noridian’s portal home page could not load after three attempts because the connection was interrupted. Start a new run once the connection is stable.");
      }
      await onRetry(attempt + 1);
      await page.waitForTimeout(1000 * attempt);
    }
  }
}

async function login(page: Page, credentials: NoridianCredentials, context: Parameters<AutomationRunner<ApexNoridianRunInput>["run"]>[1]) {
  const directLoginUrl = "https://esp.noridianmedicareportal.com/nidp/app/login?id=AC_NMP&option=credential&sid=0";
  const loginUrls = Array.from(new Set([
    credentials.loginUrl,
    directLoginUrl,
    "https://www.noridianmedicareportal.com/",
  ]));
  let lastError: unknown = null;
  for (const [index, loginUrl] of loginUrls.entries()) {
    try {
      await context.log({ level: "info", message: `Opening Noridian login page (attempt ${index + 1}/${loginUrls.length}).`, eventName: "eligibility_apex_noridian_login_navigation", meta: { loginUrl } });
      await page.goto(loginUrl, { waitUntil: "domcontentloaded", timeout: 45_000 });
      lastError = null;
      break;
    } catch (error) {
      lastError = error;
      await context.log({ level: "warn", message: `Noridian login navigation attempt ${index + 1} failed: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`, eventName: "eligibility_apex_noridian_login_navigation_failed", meta: { loginUrl } });
    }
  }
  if (lastError) throw lastError;
  await acceptDisclaimer(page);
  await enterNoridianLoginValue(page, "#username", credentials.username, "username");
  await enterNoridianLoginValue(page, "#password", credentials.password, "password");
  const continued = await continueNoridianAutofillWarning(page, 5000);
  if (!continued) {
    const loginButton = page.locator('input[type="submit"][value="Login"]').first();
    const loginClicked = await loginButton.click({ timeout: 5000 }).then(() => true).catch(() => false);
    if (!loginClicked) {
      throw new Error("Noridian Login button could not be clicked.");
    }
    await continueNoridianAutofillWarning(page, 8000);
  }
  await selectNoridianEmailOtpDelivery(page);
  const otpField = page.locator("#EMailPassword");
  await otpField.waitFor({ state: "visible", timeout: 60_000 });
  const inputName = `apex_noridian_otp_${crypto.randomUUID()}`;
  const timeoutMs = 10 * 60 * 1000;
  const [otp] = await Promise.all([
    waitForScrapeJobInput(context.jobId, inputName, timeoutMs),
    context.emit({ type: "otp_request", inputName, label: "Noridian email verification code", message: "Enter the one-time password sent by Noridian email.", timeoutMs }),
  ]);
  await otpField.fill(otp.trim());
  await page.locator('input[name="loginButton2"]').click();

  // A successful OTP first lands on an OpenText Access Manager page saying
  // "Your session has been authenticated." Noridian then performs a delayed
  // server-side redirect to the actual portal, which can take about a minute.
  const authenticatedMessage = page.getByText(/your session has been authenticated/i).first();
  const authenticated = await authenticatedMessage.isVisible({ timeout: 15_000 }).catch(() => false);
  if (authenticated) {
    await context.log({
      level: "info",
      message: "Noridian authenticated the session. Waiting for the portal home page redirect.",
      eventName: "eligibility_apex_noridian_authenticated_waiting_for_portal",
    });
  }

  const portalMenu = page.getByText(NORIDIAN_PORTAL_MENU, { exact: false }).first();
  let portalReady = await portalMenu.waitFor({ state: "visible", timeout: 15_000 })
    .then(() => true)
    .catch(() => false);

  const strandedOnAccessManager = /esp\.noridianmedicareportal\.com\/nidp\/app/i.test(page.url());
  if (!portalReady && (authenticated || strandedOnAccessManager)) {
    // Access Manager sometimes authenticates successfully but loses the relay
    // destination and remains on /nidp/app?sid=0. Reuse that authenticated
    // session and explicitly open the official Noridian portal home page.
    // Chrome hides the leading "www" in its address bar, but the bare host
    // does not resolve in every DNS/VPN environment.
    await context.log({
      level: "info",
      message: "Noridian did not complete its automatic redirect. Opening the authenticated portal home page.",
      eventName: "eligibility_apex_noridian_opening_authenticated_portal_home",
      meta: { portalHomeUrl: NORIDIAN_PORTAL_HOME },
    });
    await openApexNoridianPortalHome(page, (attempt) => context.log({
      level: "warn",
      message: `Connection interrupted while opening Noridian. Retrying the portal home page (attempt ${attempt}/3).`,
      eventName: "eligibility_apex_noridian_portal_home_retry",
    }));
    portalReady = await portalMenu.waitFor({ state: "visible", timeout: 90_000 })
      .then(() => true)
      .catch(() => false);
  }

  if (!portalReady) {
    throw new Error(
      `Noridian authenticated the session but the portal home page did not become available. Current URL: ${page.url()}.`,
    );
  }
}

async function chooseConfiguredValue(page: Page, label: RegExp) {
  // Noridian's provider fields are jQuery-style comboboxes rather than native
  // selects. Their stable markup is three ordered "Please Type or Select"
  // inputs with adjacent span.combo-icon buttons: TIN/SSN, NPI, then PTAN.
  const source = label.source.toLowerCase();
  const comboIndex = source.includes("tin") || source.includes("ssn")
    ? 0
    : source.includes("npi")
      ? 1
      : 2;
  const comboInputs = page.locator('input[placeholder*="Please Type or Select" i]');
  if (await comboInputs.count() >= 3) {
    const input = comboInputs.nth(comboIndex);
    const icons = page.locator("span.combo-icon");
    const icon = icons.nth(comboIndex);
    await input.scrollIntoViewIfNeeded();
    await icon.click({ timeout: 15_000 });

    const visibleOption = page.locator([
      ".ui-autocomplete:visible .ui-menu-item",
      ".ui-menu:visible .ui-menu-item",
      "[role='listbox']:visible [role='option']",
      ".yui3-aclist:visible .yui3-aclist-item",
    ].join(", ")).filter({ hasNotText: /^\s*(?:select|choose)\s*$/i }).first();
    await visibleOption.click({ timeout: 15_000 });
    const selectedValue = await waitForNoridianText(page, () => input.inputValue({ timeout: 1000 }).catch(() => ""),
      (value) => Boolean(value.trim()) && !/please type or select/i.test(value), 10);
    if (!selectedValue) {
      throw new Error(`Noridian ${label.source} dropdown opened but no configured value was selected.`);
    }
    return;
  }

  const labeledControl = page.getByLabel(label).first();
  if (await labeledControl.count() && await labeledControl.evaluate((element) => element.tagName === "SELECT").catch(() => false)) {
    const optionValue = await labeledControl.locator("option").evaluateAll((options) =>
      options.map((option) => ({
        value: (option as HTMLOptionElement).value,
        text: option.textContent?.trim() ?? "",
      })).find((option) => option.value && !/select|choose/i.test(option.text))?.value ?? "",
    );
    if (!optionValue) throw new Error(`No configured ${label.source} value is available in Noridian.`);
    await labeledControl.selectOption(optionValue);
    return;
  }
  const labelNode = page.getByText(label, { exact: false }).first();
  const container = labelNode.locator("xpath=ancestor::*[self::div or self::td][1]");
  const button = container.locator("button, [role='combobox'], .combo-icon").first();
  await button.click();
  const option = page.locator("[role='option']:visible, .ui-menu-item:visible, .yui3-aclist-item:visible").filter({ hasNotText: /select|choose/i }).first();
  await option.click({ timeout: 15_000 });
}

const NORIDIAN_PROVIDER_INPUTS = 'input[placeholder*="Please Type or Select" i]:visible';
const PROVIDER_PLACEHOLDER = /^(?:-+|0|-1|select\b.*|choose\b.*|please\b.*)$/i;

async function readProviderSelection(page: Page): Promise<string[] | undefined> {
  const fields = page.locator(NORIDIAN_PROVIDER_INPUTS);
  if (await fields.count() < 3) return undefined;
  return Promise.all([0, 1, 2].map(async (index) =>
    (await fields.nth(index).inputValue({ timeout: 1000 }).catch(() => "")).trim()));
}

function isProviderValue(value: string): boolean {
  return Boolean(value) && !PROVIDER_PLACEHOLDER.test(value);
}

function providerStateReader(page: Page): () => Promise<string> {
  const labeled = page.getByLabel(/^(?:\*\s*)?(?:Medicare\s+)?Program\b/i).filter({ visible: true }).first();
  const fallback = page.locator(
    ':is(input, select):is([id*="program" i], [name*="program" i]):visible',
  ).first();
  const validation = page.getByText(
    /\b(?:TIN(?:\s*(?:\/|or)\s*SSN)?|NPI|PTAN|(?:Medicare\s+)?Program)\s+is required\b|\b(?:a\s+)?Medicare Program must be selected\b/i,
  ).filter({ visible: true }).first();
  return async () => {
    const program = await labeled.isVisible() ? labeled : fallback;
    if (!await program.isVisible() || await validation.isVisible()) return "";
    const selected = await readProviderSelection(page) ?? [];
    selected.push((await program.inputValue({ timeout: 1000 }).catch(() => "")).trim());
    return selected.every(isProviderValue) ? selected.join("\n") : "";
  };
}

export async function waitForApexNoridianProviderReady(page: Page): Promise<void> {
  // Require five full seconds of stable provider selections before submission.
  const value = await waitForNoridianText(page, providerStateReader(page), Boolean, 60, 6);
  if (!value) throw new Error("Noridian did not finish populating Program and validating the provider selection within 60 seconds. The eligibility lookup was not submitted.");
}

async function selectProviderDetails(page: Page) {
  await chooseConfiguredValue(page, /TIN\s*\/\s*SSN|TIN|SSN/i);
  await chooseConfiguredValue(page, /NPI/i);
  await chooseConfiguredValue(page, /PTAN/i);
}

async function openLookup(page: Page) {
  await page.getByText("Eligibility or MBI Lookup", { exact: false }).first().click();
  await page.locator("#hicn").waitFor({ state: "visible", timeout: 60_000 });
  await selectProviderDetails(page);
  await waitForApexNoridianProviderReady(page);
}

export function formatApexNoridianDob(value: ExcelJS.CellValue): string {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) throw new Error("Patient DOB must be a valid date.");
    return value.toLocaleDateString("en-US", { timeZone: "UTC", month: "2-digit", day: "2-digit", year: "numeric" });
  }
  if (value && typeof value === "object" && "result" in value) return formatApexNoridianDob(value.result);
  try {
    return normalizeWaystarDate(cellText(value));
  } catch {
    throw new Error("Patient DOB must be a valid date. Use MM/DD/YYYY or YYYY-MM-DD.");
  }
}

async function fillNoridianDob(page: Page, dateOfBirth: string): Promise<void> {
  const label = page.getByLabel(/date\s+of\s+birth|\bDOB\b/i).filter({ visible: true }).first();
  const input = await label.isVisible() ? label : page.locator(
    'input:is([id="dob" i], [name="dob" i], [id="birthDate" i], [name="birthDate" i], [id="dateOfBirth" i], [name="dateOfBirth" i], [placeholder="Date of Birth" i], [placeholder="DOB" i]):visible',
  ).first();
  if (!dateOfBirth && !await input.isVisible()) return;
  await input.waitFor({ state: "visible", timeout: 5000 }).catch((error: unknown) => {
    if (!(error instanceof errors.TimeoutError)) throw error;
    throw new Error("Noridian did not display the Date of Birth input.");
  });
  const isNativeDate = await input.getAttribute("type") === "date";
  const dateParts = dateOfBirth.split("/");
  const value = dateOfBirth && isNativeDate ? [dateParts[2], dateParts[0], dateParts[1]].join("-") : dateOfBirth;
  const expectedDigits = value.replace(/\D/g, "");
  let retained = false;
  try {
    await input.fill(value, { timeout: 5000 });
    await input.press("Tab");
    retained = (await input.inputValue()).replace(/\D/g, "") === expectedDigits;
  } catch (error) {
    if (!(error instanceof errors.TimeoutError) || isNativeDate || !value) throw error;
  }

  if (!retained && !isNativeDate && value && await input.isEditable()) {
    // Masked date inputs may accept typing even when they discard a bulk fill.
    await input.press("ControlOrMeta+A");
    await input.press("Backspace");
    await input.pressSequentially(value, { delay: 35, timeout: 5000 });
    await input.press("Tab");
    retained = (await input.inputValue()).replace(/\D/g, "") === expectedDigits;
  }
  if (!retained) {
    throw new Error("Noridian Date of Birth did not retain the workbook value.");
  }
}

type NameLookupOutcome = "matched" | "mismatch" | "timeout";

async function submitNameOrder(page: Page, subscriberNumber: string, name: { firstName: string; lastName: string }, dateOfBirth: string): Promise<NameLookupOutcome> {
  const results = page.locator('a[href="#eligibility"]:visible').first();
  const mismatch = page.getByText(
    /\bbeneficiary first name or last name entered does not match\b|\b(?:beneficiary|patient)(?:\s+(?:was|is))?\s+not found\b|\b(?:beneficiary(?:['’]s)?|patient(?:['’]s)?|first|last)\s+name[^.\n]*(?:does not match|did not match|do not match|could not be matched|is invalid)\b/i,
  ).filter({ visible: true }).first();
  const medicareNumber = page.locator("#hicn");
  const firstName = page.locator("#firstName");
  const lastName = page.locator("#lastName");
  const providerSelection = await readProviderSelection(page);
  if (providerSelection?.some((value) => !isProviderValue(value))) {
    await selectProviderDetails(page);
  }
  await medicareNumber.fill(subscriberNumber.trim());
  await firstName.fill(name.firstName);
  await lastName.fill(name.lastName);
  await fillNoridianDob(page, dateOfBirth);
  await waitForApexNoridianProviderReady(page);
  const normalized = (value: string) => value.trim().normalize("NFC").toUpperCase();
  const retained = await Promise.all([medicareNumber.inputValue(), firstName.inputValue(), lastName.inputValue()]);
  const expected = [subscriberNumber, name.firstName, name.lastName];
  if (retained.some((value, index) => normalized(value) !== normalized(expected[index]))) {
    throw new Error("Noridian changed the Medicare number or patient name before submission.");
  }
  if (await results.isVisible()) throw new Error("A previous Noridian result is still visible. Open a new inquiry before submitting.");
  // Dismiss the previous rejection so it cannot be mistaken for this attempt's response.
  if (await mismatch.isVisible()) {
    const close = mismatch.locator("xpath=ancestor-or-self::*[@role='alert' or contains(concat(' ',normalize-space(@class),' '),' alert ')][1]")
      .locator('button[aria-label="Close" i], button[title="Close" i], button.close, button.btn-close, [data-dismiss="alert"], [data-bs-dismiss="alert"]')
      .filter({ visible: true }).first();
    if (await close.isVisible()) {
      await close.click({ timeout: 2000 });
      await mismatch.waitFor({ state: "hidden", timeout: 2000 }).catch((error: unknown) => {
        if (!(error instanceof errors.TimeoutError)) throw error;
      });
    }
  }
  const existingMismatch = await mismatch.isVisible();
  await page.locator("#btnSubmit").click();
  const response = existingMismatch ? results : results.or(mismatch).first();
  try {
    await response.waitFor({ state: "visible", timeout: 60_000 });
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
    return !existingMismatch && await mismatch.isVisible() ? "mismatch" : "timeout";
  }
  if (await results.isVisible() && (existingMismatch || !await mismatch.isVisible())) return "matched";
  return "mismatch";
}

export async function submitApexNoridianLookup(
  page: Page,
  patientName: string,
  subscriberNumber: string,
  onRetry: (strategy: "swapped" | "dob") => Promise<void>,
  dateOfBirth = "",
): Promise<void> {
  const [preferred, reversed] = apexNoridianNameOrders(patientName);
  const firstAttempt = await submitNameOrder(page, subscriberNumber, preferred, dateOfBirth);
  if (firstAttempt === "matched") return;

  const swapped = preferred.firstName !== reversed.firstName || preferred.lastName !== reversed.lastName;
  let mismatch = firstAttempt === "mismatch";
  if (swapped) {
    await onRetry("swapped");
    if (!await page.locator("#hicn").isVisible()) await openLookup(page);
    const retry = await submitNameOrder(page, subscriberNumber, reversed, dateOfBirth);
    if (retry === "matched") return;
    mismatch ||= retry === "mismatch";
  }
  if (mismatch && dateOfBirth.trim()) {
    await onRetry("dob");
    // Noridian supports Medicare number, last name and DOB with First Name left blank.
    for (const lastName of new Set([preferred.lastName, reversed.lastName])) {
      if (!await page.locator("#hicn").isVisible()) await openLookup(page);
      const retry = await submitNameOrder(page, subscriberNumber, { firstName: "", lastName }, dateOfBirth);
      if (retry === "matched") return;
      if (retry === "timeout") throw new Error("Noridian did not return an eligibility response for the last-name and date-of-birth retry.");
    }
    throw new Error("Noridian reported a beneficiary mismatch after the name and date-of-birth lookups.");
  }
  if (mismatch) throw new Error(`Noridian reported a beneficiary mismatch after trying ${swapped ? "both patient-name orders" : "the submitted patient name"}.`);
  throw new Error("Noridian did not return eligibility results for the patient name.");
}

async function waitForNoridianText(
  page: Page,
  read: () => Promise<string>,
  ready: (text: string) => boolean,
  seconds: number,
  stableSamples = 2,
): Promise<string> {
  let previous = "";
  let text = "";
  let stable = 0;
  for (let second = 0; second <= seconds; second += 1) {
    text = await read();
    stable = text && ready(text) ? (text === previous ? stable + 1 : 1) : 0;
    if (stable >= stableSamples) return text;
    previous = text;
    if (second < seconds) await page.waitForTimeout(1000);
  }
  return stableSamples === 2 && ready(text) ? text : "";
}

async function panelText(
  page: Page,
  href: string,
  ready: (text: string) => boolean,
  seconds: number,
): Promise<string> {
  await page.locator(`a[href="${href}"]`).first().click({ timeout: 5000 });
  const panel = page.locator(href).filter({ visible: true }).first();
  return waitForNoridianText(page, async () => await panel.isVisible()
    ? (await panel.innerText({ timeout: 1000 }).catch(() => "")).trim()
    : "", ready, seconds);
}

const BENEFIT_RECORD: Record<keyof typeof APEX_NORIDIAN_BENEFIT_TABS, RegExp> = {
  "HMO/MA": /\b(?:Insurer Name|Plan Code Number|(?:MA|MCO) Plan Type)\s*:[ \t]*[A-Z0-9]/i,
  MSP: /\b(?:Insurer Name|Policy Number)\s*:[ \t]*[A-Z0-9]|\bMedicare is (?:primary|secondary)\b/i,
  "Hospital/SNF": /\b(?:Earliest Billing Date|Latest Billing Date|Date of (?:Earliest|Latest) Billing)\s*:\s*\d|\bDays Remaining\s*:\s*\d|\bAdmit Date\b[\s\S]*\b\d{1,2}\/\d{1,2}\/\d{4}\b/i,
};

async function readHospitalSnfStays(page: Page): Promise<ApexNoridianStay[]> {
  return page.locator(`${APEX_NORIDIAN_BENEFIT_TABS["Hospital/SNF"]} table:visible`).evaluateAll((tables) =>
    tables.flatMap((element) => {
      const rows = Array.from((element as HTMLTableElement).rows).filter((row) => row.getClientRects().length > 0);
      const headerIndex = rows.findIndex((row) =>
        Array.from(row.cells).some((cell) => /^end\s+date$/i.test(cell.innerText.trim())));
      if (headerIndex < 0) return [];
      const headers = Array.from(rows[headerIndex].cells, (cell) => cell.innerText.trim().replace(/\s+/g, " ").toLowerCase());
      const admitColumn = headers.indexOf("admit date");
      const endColumn = headers.indexOf("end date");
      if (admitColumn < 0) return [];

      return rows.slice(headerIndex + 1).flatMap((row) => {
        const admitDate = row.cells[admitColumn]?.innerText.trim() ?? "";
        const endDate = row.cells[endColumn]?.innerText.trim() ?? "";
        return /\d/.test(admitDate + endDate) ? [{ admitDate, endDate }] : [];
      });
    }),
  );
}

export async function readApexNoridianInquiry(page: Page, subscriberNumber: string) {
  const response = page.getByText(/^Eligibility Benefits Response$/i, { exact: true }).filter({ visible: true }).first();
  const containers = response.locator("xpath=ancestor-or-self::*[not(self::html or self::body)]");
  try {
    await containers.filter({ hasText: /\bTransaction\s+ID\b\s*:?\s*[A-Z0-9._/-]*\d/i, visible: true })
      .first().waitFor({ state: "visible", timeout: 60_000 });
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
    throw new Error("Noridian did not display a Transaction ID in the inquiry header.");
  }
  const texts = await containers.evaluateAll((elements) => elements.map((element) => (element as HTMLElement).innerText).reverse());
  const transactionId = texts.map((text) => readApexNoridianTransactionId(text, subscriberNumber)).find(Boolean);
  if (!transactionId) throw new Error("Noridian did not show a verifiable Transaction ID for the submitted Medicare number.");
  return { containers, subscriberNumber, transactionId };
}

type ApexNoridianInquiry = Awaited<ReturnType<typeof readApexNoridianInquiry>>;

async function verifiedResponseText(inquiry: ApexNoridianInquiry) {
  const { containers, subscriberNumber, transactionId } = inquiry;
  const texts = await containers.evaluateAll((elements) =>
    elements.map((element) => (element as HTMLElement).innerText).reverse());
  return texts.filter((text) => readApexNoridianTransactionId(text, subscriberNumber) === transactionId);
}

async function readEligibilityResponse(
  page: Page,
  inquiry: ApexNoridianInquiry,
  today: Date,
  datesOnly = false,
): Promise<string> {
  let partial = "";
  let partialScore = 0;
  const complete = (text: string) => {
    const { "Eff Date": start, "Termed date": end, "Coverage Status": status } = readApexNoridianPartB(text, today);
    const score = [start, end, status].filter(Boolean).length;
    if (score > 0 && score >= partialScore) {
      partial = text;
      partialScore = score;
    }
    return Boolean(start && end && (datesOnly || status));
  };
  const panel = await panelText(page, "#eligibility", complete, 15).catch((error: unknown) => {
    if (!(error instanceof errors.TimeoutError)) throw error;
    return "";
  });

  if (panel) return panel;

  const viewAll = page.getByText(/^View All$/i, { exact: true }).filter({ visible: true }).first();
  if (await viewAll.isVisible()) {
    await viewAll.click({ timeout: 5000 }).catch((error: unknown) => {
      if (!(error instanceof errors.TimeoutError)) throw error;
    });
  }
  const eligibility = await waitForNoridianText(page, async () => {
    return (await verifiedResponseText(inquiry)).find(complete) ?? "";
  }, complete, 60);
  return eligibility || partial;
}

export async function extractApexNoridianResult(page: Page, inquiry: ApexNoridianInquiry, primaryPlan?: ApexNoridianPrimaryPlan): Promise<ApexNoridianResult> {
  const today = new Date();
  const eligibility = readApexNoridianPartB(await readEligibilityResponse(page, inquiry, today), today);
  type BenefitTab = keyof typeof APEX_NORIDIAN_BENEFIT_TABS;
  const ready = (tab: BenefitTab, text: string) => reportsNoBenefits(text) || BENEFIT_RECORD[tab].test(text);
  const readBenefit = (tab: BenefitTab) => panelText(
    page, APEX_NORIDIAN_BENEFIT_TABS[tab], (text) => ready(tab, text), 60,
  ).catch(() => "");
  const benefits = {
    "HMO/MA": await readBenefit("HMO/MA"),
    MSP: await readBenefit("MSP"),
    "Hospital/SNF": await readBenefit("Hospital/SNF"),
  };
  const stays = benefits["Hospital/SNF"] && !reportsNoBenefits(benefits["Hospital/SNF"])
    ? await readHospitalSnfStays(page).catch(() => [])
    : [];
  const missing = (Object.keys(benefits) as BenefitTab[]).filter((tab) => !benefits[tab]);
  if (missing.length) {
    const viewAll = page.getByText(/^View All$/i, { exact: true }).filter({ visible: true }).first();
    if (await viewAll.isVisible() && await viewAll.click({ timeout: 5000 }).then(() => true, () => false)) {
      await waitForNoridianText(page, async () => (await verifiedResponseText(inquiry)).at(-1) ?? "", (response) => {
        const sections = readNoridianBenefitSections(response);
        for (const tab of missing) {
          const text = sections[tab];
          if (text && ready(tab, text)) benefits[tab] = text;
        }
        return missing.every((tab) => Boolean(benefits[tab]));
      }, 15);
      if (missing.includes("Hospital/SNF") && benefits["Hospital/SNF"] && !reportsNoBenefits(benefits["Hospital/SNF"])) {
        stays.push(...await readHospitalSnfStays(page).catch(() => []));
      }
    }
  }
  if (!eligibility["Eff Date"] || !eligibility["Termed date"]) {
    const rechecked = readApexNoridianPartB(await readEligibilityResponse(page, inquiry, today, true), today);
    if (rechecked["Eff Date"] && rechecked["Termed date"]) {
      eligibility["Eff Date"] = rechecked["Eff Date"];
      eligibility["Termed date"] = rechecked["Termed date"];
    }
    eligibility["Coverage Status"] ||= rechecked["Coverage Status"];
    eligibility.network ||= rechecked.network;
  }
  return parseApexNoridianResult(eligibility, benefits, inquiry.transactionId, today, primaryPlan, stays);
}

function findColumn(sheet: ExcelJS.Worksheet, aliases: string[]): number {
  const wanted = new Set(aliases.map(normalize));
  let found = 0;
  sheet.getRow(1).eachCell({ includeEmpty: false }, (cell, column) => { if (wanted.has(normalize(cellText(cell.value)))) found = column; });
  return found;
}

export function getApexNoridianInputRows(sheet: ExcelJS.Worksheet): number[] {
  const inputColumns: number[] = [];
  sheet.getRow(1).eachCell((cell, column) => {
    if (cell.text.trim()) inputColumns.push(column);
  });

  const rowNumbers: number[] = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber > 1 && inputColumns.some((column) => row.getCell(column).text.trim())) {
      rowNumbers.push(rowNumber);
    }
  });
  return rowNumbers;
}

export function createApexNoridianEligibilityRunner(): AutomationRunner<ApexNoridianRunInput> {
  return {
    workflowId: "eligibility-verification",
    portalId: "noridian",
    name: "Noridian Eligibility Verification",
    validateInput(input) {
      if (!(input instanceof FormData)) throw new Error("Noridian eligibility input must be multipart form data.");
      const projectId = input.get("projectId");
      if (projectId !== "apex") throw new Error("Noridian eligibility is available only for the Apex project.");
      return { projectId, inputFile: requireFile(input, "inputFile", "Eligibility input file"), credentialFile: requireFile(input, "credentialFile", "Noridian login file") };
    },
    async run(input, context) {
      // Noridian is itself restricted to Apex, so the supplied workbook
      // does not need a Project column in addition to its required patient fields.
      const inputFile = input.inputFile;
      const credentials = await readApexNoridianCredentials(input.credentialFile);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(await inputFile.arrayBuffer());
      const inputSheet = workbook.worksheets[0];
      if (!inputSheet) throw new Error("Noridian eligibility workbook does not contain a worksheet.");
      inputSheet.name = "Input";
      const sheet = workbook.addWorksheet("Output");
      copyWorksheetValues(inputSheet, sheet);
      const auditSheet = workbook.addWorksheet("Audit Log");
      auditSheet.addRow(["Timestamp", "Row", "Patient Name", "Primary Insurance ID#", "Status", "Message"]);
      const errorSheet = workbook.addWorksheet("Error Log");
      errorSheet.addRow(["Timestamp", "Row", "Patient Name", "Primary Insurance ID#", "Error"]);
      const patientNameColumn = findColumn(sheet, ["Patient Name"]);
      const dateOfBirthColumn = findColumn(sheet, ["Patient DOB", "Patient Date of Birth", "Date of Birth", "DOB"]);
      const medicareNumberColumns = [
        "Subscriber No", "Subscriber Number", "Subscriber ID",
        "Primary Subscriber Number", "Primary Subscriber No", "Member ID", "Primary Insurance ID#",
      ].map((header) => findColumn(sheet, [header])).filter(Boolean);
      if (!patientNameColumn || !medicareNumberColumns.length) {
        throw new Error('Noridian input requires "Patient Name" and a Medicare number column such as "Subscriber No", "Primary Subscriber Number", or "Member ID".');
      }
      const primaryPlanColumns = Object.entries({
        payer: findColumn(sheet, ["Primary Insurance Name"]),
        effectiveDate: findColumn(sheet, ["Primary Effective Date"]),
        status: findColumn(sheet, ["Primary Coverage Status"]),
        planType: findColumn(sheet, ["Primary Plan Type"]),
        network: findColumn(sheet, ["Primary Network Status"]),
      }).filter(([, column]) => column > 0);
      const outputColumns = new Map<string, number>();
      for (const header of APEX_NORIDIAN_OUTPUT_HEADERS) { const column = sheet.columnCount + 1; sheet.getCell(1, column).value = header; outputColumns.set(header, column); }
      styleNoridianOutputColumns(sheet, outputColumns);
      const rowNumbers = getApexNoridianInputRows(inputSheet);
      if (!rowNumbers.length) throw new Error("The Noridian eligibility workbook has no populated data rows.");
      await context.emit({ type: "progress", completed: 0, total: rowNumbers.length });
      await context.log({ level: "info", message: `Starting ${rowNumbers.length} Noridian eligibility row(s).`, eventName: "eligibility_apex_noridian_started", meta: { projectId: "apex" } });
      const runtime = getAutomationRuntimeConfig();
      const noridianHeadless = runtime.environment !== "local";
      await context.log({ level: "info", message: `Launching Noridian browser in ${noridianHeadless ? "headless" : "visible headed"} mode.`, eventName: "eligibility_apex_noridian_browser_launch" });
      const { browser, context: browserContext } = await launchAutomationBrowser({ headless: noridianHeadless });
      const page = await browserContext.newPage();
      try {
        await login(page, credentials, context);
        await openLookup(page);
        let completed = 0;
        for (const rowNumber of rowNumbers) {
          const row = sheet.getRow(rowNumber);
          const patientName = row.getCell(patientNameColumn).text.trim();
          const medicareNumber = medicareNumberColumns.map((column) => row.getCell(column).text.replace(/\s+/g, "")).find(Boolean) ?? "";
          let result = emptyResult();
          let rowError = "";
          try {
            await context.log({ level: "info", message: `Row ${rowNumber}: submitting the Noridian eligibility lookup.`, eventName: "eligibility_apex_noridian_row_started", rowIndex: rowNumber });
            if (!patientName) throw new Error("Patient Name is missing.");
            if (!/^[A-Za-z0-9]{2,12}$/.test(medicareNumber)) throw new Error("Medicare number must contain 2 to 12 alphanumeric characters.");
            const dateOfBirth = dateOfBirthColumn ? formatApexNoridianDob(row.getCell(dateOfBirthColumn).value) : "";
            await submitApexNoridianLookup(page, patientName, medicareNumber, (strategy) => context.log({
              level: "info",
              message: strategy === "swapped"
                ? `Row ${rowNumber}: retrying the Noridian lookup with the first and last names swapped.`
                : `Row ${rowNumber}: retrying Noridian with the Medicare number, last name, and date of birth.`,
              eventName: strategy === "swapped" ? "eligibility_apex_noridian_name_order_retry" : "eligibility_apex_noridian_dob_retry",
              rowIndex: rowNumber,
            }), dateOfBirth);
            const primaryPlan = Object.fromEntries(primaryPlanColumns.map(([key, column]) => {
              const value = row.getCell(column).value;
              return [key, value instanceof Date ? value.toLocaleDateString("en-US", {
                timeZone: "UTC", month: "2-digit", day: "2-digit", year: "numeric",
              }) : cellText(value)];
            }));
            const inquiry = await readApexNoridianInquiry(page, medicareNumber);
            result["Transaction ID"] = inquiry.transactionId;
            result = await extractApexNoridianResult(page, inquiry, primaryPlan);
            const unreadableTabs = Object.keys(APEX_NORIDIAN_BENEFIT_TABS)
              .filter((tab) => !result[tab as keyof typeof APEX_NORIDIAN_BENEFIT_TABS]);
            if (unreadableTabs.length) {
              await context.log({ level: "warn", message: `Row ${rowNumber}: No text could be read from the following Noridian tabs: ${unreadableTabs.join(", ")}.`, eventName: "eligibility_apex_noridian_benefit_tabs_unreadable", rowIndex: rowNumber });
            }
            if (!result["Eff Date"] || !result["Termed date"]) {
              const message = "Eligibility begin and termed dates could not be read from the first Part B Benefit Period after rechecking the Eligibility tab.";
              result.Notes = [result.Notes, message].filter(Boolean).join(" ");
              throw new Error(message);
            }
            await context.log({ level: "info", message: `Row ${rowNumber}: Noridian eligibility results extracted.`, eventName: "eligibility_apex_noridian_row_complete", rowIndex: rowNumber });
          } catch (error) {
            rowError = error instanceof Error ? error.message : "Noridian row processing failed.";
            if (!result.Notes) result.Notes = `Noridian verification incomplete. ${rowError.split("\n", 1)[0]}`;
            await context.log({ level: "error", message: `Row ${rowNumber}: ${rowError}`, eventName: "eligibility_apex_noridian_row_failed", rowIndex: rowNumber });
            const screenshot = await page.screenshot({ type: "jpeg", quality: 80, fullPage: true }).catch(() => null);
            if (screenshot) await context.emit({ type: "error_screenshot", index: rowNumber, filename: `noridian-row-${rowNumber}.jpg`, image: screenshot.toString("base64"), mimeType: "image/jpeg" });
          }
          for (const header of APEX_NORIDIAN_OUTPUT_HEADERS) {
            const cell = row.getCell(outputColumns.get(header)!);
            cell.value = outputValue(result[header]);
            styleNoridianOutputCell(cell);
          }
          const processedAt = new Date().toISOString();
          const status = rowError ? "Failed" : "Completed";
          const message = rowError || "Noridian eligibility verification completed.";
          auditSheet.addRow([processedAt, rowNumber, patientName || "N/A", medicareNumber || "N/A", status, message]);
          if (rowError) {
            errorSheet.addRow([processedAt, rowNumber, patientName || "N/A", medicareNumber || "N/A", rowError]);
          }
          await context.emit({ type: "eligibility_noridian_result", rowIndex: rowNumber, update: { __rowKey: String(rowNumber), ...result, __error: rowError } });
          completed += 1;
          await context.emit({ type: "progress", completed, total: rowNumbers.length, currentRow: rowNumber });
          if (context.isCancelled?.()) break;
          const newLookup = page.getByText("Eligibility or MBI Lookup", { exact: false }).first();
          if (await newLookup.isVisible({ timeout: 1000 }).catch(() => false)) await openLookup(page);
        }
        styleLogSheet(auditSheet);
        styleLogSheet(errorSheet);
        const output = await workbook.xlsx.writeBuffer();
        await context.emit({ type: "file_download", filename: "noridian-eligibility-output.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", base64: Buffer.from(output).toString("base64") });
        await context.log({ level: "info", message: "Noridian eligibility processing completed and the output workbook was created.", eventName: "eligibility_apex_noridian_complete" });
      } finally {
        await closeAutomationResources({ browser, context: browserContext, page, log: (message) => context.log({ level: "debug", message, eventName: "eligibility_apex_noridian_browser_cleanup" }) });
      }
    },
  };
}
