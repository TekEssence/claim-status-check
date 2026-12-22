import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { chromium } from "playwright";
import { ensureSelectedServiceType, findWaystarPatientLookupOption, findWaystarServiceTypeOption, resolveWaystarServiceTypeCode } from "../portal";

const executablePath = [process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, chromium.executablePath(),
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find((path) => path && existsSync(path));

test("reselects a service code when the dropdown value includes its description", { skip: !executablePath }, async () => {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<select id="ddlSTCCode">
      <option value="" selected>Select Code</option>
      <option value="30 - Health Benefit Plan Coverage">30 - Health Benefit Plan Coverage</option>
    </select>`);
    await ensureSelectedServiceType(page, "30");
    assert.equal(await page.locator("#ddlSTCCode").inputValue(), "30 - Health Benefit Plan Coverage");
  } finally {
    await browser.close();
  }
});

test("matches Waystar service type options by code or full label", () => {
  const options = [
    { value: "", label: "Select Code" },
    { value: "30 - Health Benefit Plan Coverage", label: "30 - Health Benefit Plan Coverage" },
    { value: "1", label: "1 - Medical Care" },
  ];

  assert.deepEqual(findWaystarServiceTypeOption(options, "30"), options[1]);
  assert.deepEqual(findWaystarServiceTypeOption(options, "30 - Health Benefit Plan Coverage"), options[1]);
});

test("ignores placeholder service type options", () => {
  const options = [{ value: "", label: "Select Code" }];

  assert.equal(findWaystarServiceTypeOption(options, "30"), null);
});
test("AV Med payer service type 98 overrides row and credential defaults", () => {
  assert.equal(resolveWaystarServiceTypeCode("98", "30", "30"), "98");
  assert.equal(resolveWaystarServiceTypeCode("98 - Professional (Physician) Visit - Office", undefined, "30"), "98");
});
test("matches the AV Med subscriber ID and demographics lookup option", () => {
  const options = [
    { value: "7", label: "Sbr ID, DOB" },
    { value: "10", label: "Sbr ID, LName, FName, DOB" },
  ];
  assert.deepEqual(findWaystarPatientLookupOption(options, "10"), options[1]);
  assert.deepEqual(
    findWaystarPatientLookupOption([{ value: "different", label: "Sbr ID, LName, FName, DOB" }], "10"),
    { value: "different", label: "Sbr ID, LName, FName, DOB" },
  );
});
