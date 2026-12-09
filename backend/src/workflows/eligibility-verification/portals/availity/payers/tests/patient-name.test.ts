import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, type Browser } from "playwright-core";
import { chooseApexPartnership } from "../../apex-inquiry";
import { fillAvailityPatientName, resolveAvailityPatientName } from "../patient-name";

let browser: Browser;
before(async () => { browser = await chromium.launch({ channel: "chrome", headless: true }); });
after(async () => { await browser?.close(); });

test("resolves populated patient columns ahead of subscriber columns and blank aliases", () => {
  assert.deepEqual(resolveAvailityPatientName({
    "First Name": "", "Subscriber First Name": "Subscriber", " Patient First Name ": "Jane",
    "Last Name": "", "PATIENT_LAST_NAME": "Doe",
  }), { firstName: "Jane", lastName: "Doe" });
});

test("fills visible required names and replaces the previous patient's names", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`<input name="patientFirstName" hidden value="hidden">
      <label>Patient First Name<input name="patientFirstName" required value="Previous"></label>
      <label>Patient Last Name<input name="patientLastName" required value="Patient"></label>`);
    await fillAvailityPatientName(page, { "Patient First Name": "Jane", "Patient Last Name": "Doe" });
    assert.equal(await page.getByLabel("Patient First Name", { exact: true }).inputValue(), "Jane");
    assert.equal(await page.getByLabel("Patient Last Name", { exact: true }).inputValue(), "Doe");
    await assert.rejects(fillAvailityPatientName(page, { "Patient First Name": "Jane" }), /Missing Patient Last Name/);
  } finally { await page.close(); }
});

test("selects the patient name search option when the workbook supplies names", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`<label>Patient Search Option<select onchange="document.getElementById('names').hidden=false">
      <option>Patient ID, Date of Birth</option>
      <option>Patient ID, Patient Last Name, Patient First Name, Date of Birth</option>
      </select></label><div id="names" hidden>
      <input name="patientFirstName" required><input name="patientLastName" required></div>`);
    await fillAvailityPatientName(page, { "Patient First Name": "Jane", "Patient Last Name": "Doe" });
    assert.equal(await page.locator("input[name='patientFirstName']").inputValue(), "Jane");
    assert.equal(await page.locator("input[name='patientLastName']").inputValue(), "Doe");
  } finally { await page.close(); }
});

test("supports custom portal search dropdowns inside an iframe", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent('<iframe></iframe>');
    const frame = page.frames()[1];
    await frame.setContent(`<label id="search-label">Patient Search Option</label>
      <button role="combobox" aria-labelledby="search-label" onclick="document.getElementById('options').hidden=false">Patient ID, Date of Birth</button>
      <div id="options" hidden><div role="option" onclick="document.getElementById('names').hidden=false;document.getElementById('options').hidden=true">Patient ID, Patient Last Name, Patient First Name, Date of Birth</div></div>
      <div id="names" hidden><label>Patient First Name<input id="patientFirstName" aria-required="true"></label>
      <label>Patient Last Name<input id="patientLastName" aria-required="true"></label></div>`);
    await fillAvailityPatientName(frame, { "Patient First Name": "Jane", "Patient Last Name": "Doe" }, true);
    assert.equal(await frame.locator("#patientFirstName").inputValue(), "Jane");
    assert.equal(await frame.locator("#patientLastName").inputValue(), "Doe");
  } finally { await page.close(); }
});

test("selects a patient search option while the menu replaces its option nodes", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`<label>Patient Search Option<input role="combobox" id="search" onclick="document.getElementById('options').hidden=false"></label>
      <ul id="options" hidden><li role="option">Patient ID, Patient Last Name, Patient First Name, Date of Birth</li></ul>
      <div id="names" hidden><input name="patientFirstName"><input name="patientLastName"></div>
      <script>
        const options = document.getElementById('options');
        setInterval(() => {
          if (options.hidden) return;
          const oldOption = options.querySelector('[role=option]');
          const replacement = oldOption.cloneNode(true);
          oldOption.replaceWith(replacement);
        }, 20);
        options.addEventListener('click', () => {
          document.getElementById('search').value = 'Patient ID, Patient Last Name, Patient First Name, Date of Birth';
          options.hidden = true;
          document.getElementById('names').hidden = false;
        });
      </script>`);
    await fillAvailityPatientName(page, { "Patient First Name": "Jane", "Patient Last Name": "Doe" }, false, true);
    assert.equal(await page.locator("[name='patientFirstName']").inputValue(), "Jane");
    assert.equal(await page.locator("[name='patientLastName']").inputValue(), "Doe");
  } finally { await page.close(); }
});

test("allows ID and DOB only forms and clears optional stale names", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent('<input name="memberId">');
    await fillAvailityPatientName(page, {});
    await page.setContent('<input name="patientFirstName" value="Previous"><input name="patientLastName" value="Patient">');
    await fillAvailityPatientName(page, {});
    assert.equal(await page.locator("input[name='patientFirstName']").inputValue(), "");
    assert.equal(await page.locator("input[name='patientLastName']").inputValue(), "");
  } finally { await page.close(); }
});

test("Apex types only apex in both fields and selects the exact partnership", async () => {
  const page = await browser.newPage();
  const partnership = "Apex Cardiology of Silicon Valley A Medical Partnership";
  try {
    await page.setContent(["Organization", "Provider"].map((field) => `
      <label>${field}<input id="${field.toLowerCase()}" role="combobox" aria-expanded="false"
        oninput="this.dataset.typed = this.value; this.setAttribute('aria-expanded', String(this.value === 'apex')); this.parentElement.nextElementSibling.hidden = this.value !== 'apex'"></label>
      <div role="listbox" hidden onclick="this.previousElementSibling.querySelector('input').value = event.target.textContent; this.hidden = true">
        <div role="option">Apex Other Provider</div><div role="option">${partnership}</div>
      </div>`).join(""));
    for (const field of ["Organization", "Provider"] as const) {
      await chooseApexPartnership(page, field);
      const input = page.getByRole("combobox", { name: field });
      assert.equal(await input.getAttribute("data-typed"), "apex");
      assert.equal(await input.inputValue(), partnership);
    }
  } finally { await page.close(); }
});

test("Apex requires the name-based patient search option before entering names", async () => {
  const page = await browser.newPage();
  const names = { "Patient First Name": "Jane", "Patient Last Name": "Doe" };
  try {
    await page.setContent(`<label>Patient Search Option<select>
      <option>Patient ID, Date of Birth</option>
    </select></label><input name="patientFirstName"><input name="patientLastName">`);
    await assert.rejects(fillAvailityPatientName(page, names, false, true), /Could not select Patient ID/);
    await page.locator("select").evaluate((select) => {
      (select as HTMLSelectElement).add(new Option("Patient ID, Patient Last Name, Patient First Name, Date of Birth"));
    });
    await fillAvailityPatientName(page, names, false, true, true);
    assert.equal(await page.locator("select").inputValue(), "Patient ID, Patient Last Name, Patient First Name, Date of Birth");
    assert.equal(await page.locator("[name='patientFirstName']").inputValue(), "Jane");
    assert.equal(await page.locator("[name='patientLastName']").inputValue(), "Doe");
  } finally { await page.close(); }
});

test("Apex commits the live Partnershp spelling in a dropdown without an option role", async () => {
  const page = await browser.newPage();
  const partnership = "Apex Cardiology of Silicon Valley A Medical Partnershp";
  try {
    await page.setContent(`<label for="organization">Organization</label>
      <div id="orgSelect"><div class="organization-select__control">
        <div class="organization-select__single-value">Other Organization</div>
        <input id="organization" role="combobox" oninput="document.getElementById('menu').hidden = this.value !== 'apex'">
      </div></div>
      <div id="menu" hidden onclick="document.querySelector('.organization-select__single-value').textContent = event.target.textContent; document.getElementById('organization').value = ''; this.hidden = true">
        <div id="react-select-2-option-0" class="organization-select__option">Apex Other Organization</div>
        <div id="react-select-2-option-1" class="organization-select__option"><span>${partnership}</span></div>
      </div>`);
    await chooseApexPartnership(page, "Organization");
    assert.equal(await page.locator(".organization-select__single-value").innerText(), partnership);
    assert.equal(await page.locator("#organization").inputValue(), "");
    assert.equal(await page.locator("#menu").isVisible(), false);
  } finally { await page.close(); }
});

test("Apex commits the highlighted Partnershp option with Enter when it cannot be clicked", async () => {
  const page = await browser.newPage();
  const partnership = "Apex Cardiology of Silicon Valley A Medical Partnershp";
  try {
    await page.setContent(`<label for="organization">Organization</label>
      <div id="orgSelect"><input id="organization" role="combobox" aria-expanded="false"
        oninput="if (this.value === 'apex') { this.setAttribute('aria-expanded', 'true'); this.setAttribute('aria-activedescendant', 'highlighted'); document.getElementById('highlighted').hidden = false; }"
        onkeydown="if (event.key === 'Enter' && this.getAttribute('aria-expanded') === 'true') { this.dataset.committedBy = 'keyboard'; this.value = document.getElementById('highlighted').textContent; this.setAttribute('aria-expanded', 'false'); document.getElementById('highlighted').hidden = true; }"></div>
      <div id="highlighted" hidden style="pointer-events: none">${partnership}</div>`);
    await chooseApexPartnership(page, "Organization");
    assert.equal(await page.locator("#organization").inputValue(), partnership);
    assert.equal(await page.locator("#organization").getAttribute("data-committed-by"), "keyboard");
  } finally { await page.close(); }
});

test("Apex selects the Provider option with NPI and Tax ID appended to the name", async () => {
  const page = await browser.newPage();
  const partnership = "Apex Cardiology of Silicon Valley A Medical Partnership";
  try {
    await page.setContent(`<label for="provider">Provider</label>
      <div id="providerSelect"><input id="provider" role="combobox"
        oninput="document.getElementById('menu').hidden = this.value !== 'apex'"></div>
      <input id="providerNpi"><input id="providerTaxId">
      <div id="menu" hidden>
        <div class="provider-select__option">Apex Other Provider (NPI: 1234567890 &bull; Tax ID: 123456789)</div>
        <div class="provider-select__option" onclick="document.getElementById('provider').value = this.textContent; document.getElementById('providerNpi').value = '1234567890'; document.getElementById('providerTaxId').value = '123456789'; this.parentElement.hidden = true">${partnership} (NPI: 1234567890 &bull;<br>Tax ID: 123456789)</div>
      </div>`);
    await chooseApexPartnership(page, "Provider");
    const selected = await page.locator("#provider").inputValue();
    assert.ok(selected.startsWith(partnership));
    assert.ok(selected.includes("Tax ID:"));
    assert.equal(await page.locator("#providerNpi").inputValue(), "1234567890");
    assert.equal(await page.locator("#providerTaxId").inputValue(), "123456789");
    assert.equal(await page.locator("#menu").isVisible(), false);
  } finally { await page.close(); }
});
