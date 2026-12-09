import type { Frame, Locator, Page } from "playwright-core";

const partnership = "Apex Cardiology of Silicon Valley A Medical Partnership";
// The live Availity option also appears with "Partnershp" in its label.
const partnershipName = /Apex\s+Cardiology\s+of\s+Silicon\s+Valley\s+A\s+Medical\s+Partnershi?p/;
const providerIdentifiers = /(?:\s*\(\s*NPI\s*:\s*\d+(?:\s*[\u2022\u00b7,;|-]?\s*Tax\s+ID\s*:\s*[\d-]+)?\s*\))?/;
const optionSelector = "[role='option'], [id^='react-select-'][id*='-option-'], .organization-select__option, .provider-select__option, .av__option";

async function typeApexSearch(input: Locator): Promise<void> {
  await input.click({ timeout: 10_000 });
  await input.fill("");
  await input.pressSequentially("apex", { delay: 50 });
  await new Promise((resolve) => setTimeout(resolve, 200));
}

async function waitForPartnership(input: Locator, expected: RegExp): Promise<boolean> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const retained = await input.evaluate((element, expectedPattern) => {
      const control = element.closest("#orgSelect, #providerSelect, [class*='__control'], [class*='-control']")
        ?? element.parentElement?.parentElement;
      const displayed = control?.querySelectorAll("[class*='single-value'], [class*='singleValue']") ?? [];
      const values = [(element as HTMLInputElement).value, element.getAttribute("aria-valuetext"),
        ...Array.from(displayed, (value) => value.textContent)];
      const expected = new RegExp(expectedPattern, "i");
      return values.some((value) => expected.test(value ?? ""));
    }, expected.source, { timeout: 500 }).catch(() => false);
    if (retained) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

export async function chooseApexPartnership(page: Page | Frame, field: "Organization" | "Provider"): Promise<void> {
  const identifiers = field === "Provider" ? providerIdentifiers.source : "";
  const partnershipText = new RegExp(`^\\s*${partnershipName.source}${identifiers}\\s*$`, "i");
  const inputSelector = field === "Organization"
    ? "input#organization, input#organizationId, #orgSelect input[role='combobox']"
    : "input#provider, #providerSelect input[role='combobox']";
  const label = new RegExp(`^${field}\\s*\\*?$`, "i");
  const input = page.getByRole("combobox", { name: label }).or(page.locator(inputSelector))
    .filter({ visible: true }).first();
  await typeApexSearch(input);

  const canCommitWithEnter = await input.evaluate((element, expectedPattern) => {
    const activeId = element.getAttribute("aria-activedescendant");
    const activeOption = activeId ? element.ownerDocument.getElementById(activeId) : null;
    const activeText = activeOption?.getAttribute("aria-label") || activeOption?.textContent;
    return activeText ? new RegExp(expectedPattern, "i").test(activeText) : element.getAttribute("aria-expanded") === "true";
  }, partnershipText.source);
  if (field === "Organization" && canCommitWithEnter) {
    await input.press("Enter");
    if (await waitForPartnership(input, partnershipText)) return;
    await typeApexSearch(input);
  }

  const exactText = page.getByText(partnershipText).filter({ visible: true });
  const menuOption = page.locator(optionSelector).filter({ hasText: partnershipText })
    .or(page.getByRole("option", { name: partnershipText })).filter({ visible: true });
  await menuOption.or(exactText).first().waitFor({ state: "visible", timeout: 10_000 });
  const option = await menuOption.count() === 1 ? menuOption : exactText;
  await option.click({ timeout: 10_000 });
  if (!await waitForPartnership(input, partnershipText)) throw new Error(`${field} did not retain "${partnership}" after selecting it.`);
}
