import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, type Browser } from "playwright-core";
import { hasApexInNetworkEvidence } from "../apex-network";

let browser: Browser;
before(async () => { browser = await chromium.launch({ channel: "chrome", headless: true }); });
after(async () => { await browser?.close(); });

function networkFilters(options: string[]): string {
  return `<header><div>FILTER BY NETWORK</div><div>${options.map((name) =>
    `<button aria-pressed="${name === "All Networks"}">${name}</button>`).join("")}</div></header>`;
}

const allFilters = networkFilters(["Out of Network", "In Network", "All Networks"]);

test("Apex recognizes blue member actions with all three network filters", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`${allFilters}<a href="#card" style="background-color: #134eb9">Member ID Card</a>`);
    assert.equal(await hasApexInNetworkEvidence(page), true);
    await page.getByRole("link", { name: "Member ID Card" }).evaluate((action) => {
      (action as HTMLElement).style.backgroundColor = "#373944";
    });
    assert.equal(await hasApexInNetworkEvidence(page), false);
  } finally { await page.close(); }
});

test("Apex recognizes an In Network filter with no Out of Network option", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(networkFilters(["In Network", "All Networks"]));
    assert.equal(await hasApexInNetworkEvidence(page), true);
    await page.setContent(networkFilters(["Out of Network", "All Networks"]));
    assert.equal(await hasApexInNetworkEvidence(page), false);
  } finally { await page.close(); }
});

test("Apex reads the In Network badge from Limitations when both filters are available", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`${allFilters}<section><h4>Annual Deductible</h4><span>In Network</span></section>
      <section><h4>Limitations</h4><div><span>In Network</span><div>Coverage Level: Family</div></div></section>`);
    assert.equal(await hasApexInNetworkEvidence(page), true);
    await page.getByText("Limitations", { exact: true }).locator("..").getByText("In Network", { exact: true })
      .evaluate((badge) => { badge.textContent = "Out of Network"; });
    assert.equal(await hasApexInNetworkEvidence(page), false);
  } finally { await page.close(); }
});
