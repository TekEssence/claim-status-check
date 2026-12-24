import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { chromium } from "playwright";
import { ensureWaystarSubscriberLookup, findWaystarPatientLookupOption, verifyInquiryFieldsBeforeSubmit } from "../portal";

const executablePath = [process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, chromium.executablePath(),
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find((path) => path && existsSync(path));

test("matches Medicare subscriber lookup options by code and label", () => {
  const options = [
    { value: "", label: "Sbr ID, LName, FName" },
    { value: "", label: "Sbr ID, LName, DOB" },
    { value: "", label: "Sbr ID, LName, FName, DOB" },
    { value: "83", label: "Member ID, Last Name, First Name, Date of Birth" },
  ];

  assert.equal(findWaystarPatientLookupOption(options, "9")?.label, "Sbr ID, LName, FName");
  assert.equal(findWaystarPatientLookupOption(options, "49")?.label, "Sbr ID, LName, DOB");
  assert.equal(findWaystarPatientLookupOption(options, "10")?.label, "Sbr ID, LName, FName, DOB");
  assert.equal(findWaystarPatientLookupOption(options.slice(3), "10")?.value, "83");
});

test("Minimax lookup reveals subscriber ID, preserves a correct selection, and recovers a reset", {
  skip: !executablePath,
}, async () => {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<select id="PatientLookup">
      <option value="3">Sbr ID, DOB</option><option value="29">CUMB ID, DOB</option>
      <option value="25" selected>LName, FName, DOB</option>
      <option value="10">Sbr ID, LName, FName, DOB</option></select>
      <input id="SbrId" style="display:none"><input id="LName"><input id="FName"><input id="DOB">
      <script>
        let resetOnce = false;
        PatientLookup.addEventListener('change', () => {
          if (resetOnce) { PatientLookup.value = '25'; resetOnce = false; }
          SbrId.style.display = PatientLookup.value === '10' ? '' : 'none';
        });
      </script>`);
    await ensureWaystarSubscriberLookup(page);
    assert.equal(await page.locator("#PatientLookup").inputValue(), "10");
    assert.equal(await page.locator("#SbrId").isVisible(), true);
    await page.locator("#SbrId").fill("TEST-MEMBER");
    await page.evaluate("PatientLookup.addEventListener('change', () => { SbrId.value = ''; })");
    await ensureWaystarSubscriberLookup(page);
    assert.equal(await page.locator("#SbrId").inputValue(), "TEST-MEMBER", "a correct lookup should not trigger another form reset");
    await page.evaluate("PatientLookup.value = '25'; SbrId.style.display = 'none'; resetOnce = true;");
    await ensureWaystarSubscriberLookup(page);
    assert.equal(await page.locator("#PatientLookup").inputValue(), "10");
    assert.equal(await page.locator("#SbrId").isVisible(), true);
  } finally {
    await browser.close();
  }
});

test("ensureWaystarSubscriberLookup waits for option attachment on retry and uses 10s field timeout (mocked)", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  const optionWaitCalls: Array<{ state?: string; timeout?: number }> = [];
  const fieldWaitTimeouts: number[] = [];
  let attempt = 0;

  const mockOptionLocator = {
    first: () => ({
      waitFor: async (opts: { state?: string; timeout?: number }) => {
        optionWaitCalls.push(opts);
      },
    }),
    evaluateAll: async () => [
      { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => (attempt === 0 ? "0" : "10"),
    selectOption: async () => {},
    evaluate: async () => [
      { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
    ],
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const makeFieldLocator = (selector: string) => ({
    count: async () => 1,
    first: () => ({
      isVisible: async () => false,
      isEnabled: async () => false,
      waitFor: async (opts: { state?: string; timeout?: number }) => {
        fieldWaitTimeouts.push(opts.timeout ?? 0);
        if (attempt === 0 && selector.includes("#DOB")) {
          attempt += 1;
          throw new Error("Timeout 10000ms exceeded");
        }
      },
    }),
  });

  const mockPage = {
    isClosed: () => false,
    frames: () => [],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return makeFieldLocator(selector);
    },
  };

  await ensureWaystarSubscriberLookup(mockPage as never);
  assert.equal(optionWaitCalls.length, 2);
  assert.deepEqual(optionWaitCalls[0], { state: "attached", timeout: 5000 });
  assert.ok(fieldWaitTimeouts.every((t) => t === 10000));
});

test("Aetna Meritain lookup selects Sbr ID, LName, DOB and validates only 3 fields without waiting for FName", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  const waitedSelectors: string[] = [];
  let selectedValue = "9";

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
    evaluateAll: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => selectedValue,
    evaluate: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
    selectOption: async (val: string) => {
      selectedValue = val;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    frames: () => [{}],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        count: async () => (selector === "#FName" ? 0 : 1),
        first: () => ({
          isVisible: async () => false,
          isEnabled: async () => selector !== "#FName",
          waitFor: async () => {
            waitedSelectors.push(selector);
          },
        }),
      };
    },
  };

  await ensureWaystarSubscriberLookup(mockPage as never, "49");
  assert.equal(selectedValue, "49");
  assert.equal(waitedSelectors.includes("#FName"), false);
  assert.deepEqual(waitedSelectors, ["#SbrId:visible", "#LName:visible", "#DOB:visible"]);
});

test("Aetna Meritain lookup fails safely when a required field is missing", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  let selectedValue = "9";

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
    evaluateAll: async () => [
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => selectedValue,
    evaluate: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
    selectOption: async (val: string) => {
      selectedValue = val;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    frames: () => [{}],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        count: async () => (selector.includes("#DOB") ? 0 : 1),
        first: () => ({
          isVisible: async () => false,
          isEnabled: async () => !selector.includes("#DOB"),
          waitFor: async () => {
            if (selector.includes("#DOB")) throw new Error("Timeout 10000ms exceeded");
          },
        }),
      };
    },
  };

  await assert.rejects(
    () => ensureWaystarSubscriberLookup(mockPage as never, "49"),
    /Member ID, Last Name and DOB, with all three fields visible/,
  );
});

test("Aetna Meritain lookup selects Sbr ID, LName, DOB by label regardless of option value", async () => {
  const { findWaystarPatientLookupOption } = await import("../portal");
  const options = [
    { value: "3", label: "Sbr ID, DOB" },
    { value: "9", label: "Sbr ID, LName, FName" },
    { value: "25", label: "LName, FName, DOB" },
    { value: "50", label: "Sbr ID, FName, DOB" },
    { value: "10", label: "Sbr ID, LName, FName, DOB" },
    { value: "12", label: "Sbr ID, LName, DOB" },
  ];
  const matched = findWaystarPatientLookupOption(options, "49");
  assert.deepEqual(matched, { value: "12", label: "Sbr ID, LName, DOB" });
});

test("Aetna Meritain lookup stops without retrying when Sbr ID, LName, DOB is absent from live options", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  let evaluateCalls = 0;

  const liveErrorOptions = [
    { value: "3", label: "Sbr ID, DOB", disabled: false },
    { value: "9", label: "Sbr ID, LName, FName", disabled: false },
    { value: "25", label: "LName, FName, DOB", disabled: false },
    { value: "50", label: "Sbr ID, FName, DOB", disabled: false },
    { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
  ];

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => "9",
    evaluate: async () => {
      evaluateCalls += 1;
      return liveErrorOptions;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    waitForTimeout: async () => {},
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        first: () => ({ isVisible: async () => false }),
      };
    },
  };

  await assert.rejects(
    () => ensureWaystarSubscriberLookup(mockPage as never, "49"),
    (err: Error) => err.name === "WaystarLookupOptionUnavailableError",
  );
  // Polls within attempt 1, then throws WaystarLookupOptionUnavailableError without retrying attempts 2 or 3.
  assert.ok(evaluateCalls >= 1);
});

test("Aetna Meritain verifyInquiryFieldsBeforeSubmit skips querying First Name when skipFirstName is true", async () => {
  const { verifyInquiryFieldsBeforeSubmit } = await import("../portal");
  const queriedSelectors: string[] = [];

  const mockCheckedOption = {
    first: () => ({
      getAttribute: async (attr: string) => (attr === "value" ? "30" : ""),
      textContent: async () => "30 - Health Benefit Plan Coverage",
    }),
  };

  const mockLookupCheckedOption = {
    first: () => ({
      getAttribute: async (attr: string) => (attr === "value" ? "49" : ""),
      textContent: async () => "Sbr ID, LName, DOB",
    }),
  };

  const mockPage = {
    locator: (selector: string) => {
      queriedSelectors.push(selector);
      if (selector.includes("FName")) {
        throw new Error("Should not query First Name when skipFirstName is true");
      }
      if (selector.toLowerCase().includes("service")) {
        return {
          first: () => ({
            locator: () => mockCheckedOption,
          }),
        };
      }
      if (selector.includes("PatientLookup")) {
        return {
          first: () => ({
            isVisible: async () => true,
            locator: () => mockLookupCheckedOption,
          }),
        };
      }
      if (selector.includes("SbrId")) {
        return { first: () => ({ inputValue: async () => "MEM123" }) };
      }
      if (selector.includes("LName")) {
        return { first: () => ({ inputValue: async () => "DOE" }) };
      }
      if (selector.includes("DOB")) {
        return { first: () => ({ inputValue: async () => "01/02/1980" }) };
      }
      return { first: () => ({ inputValue: async () => "", locator: () => mockCheckedOption }) };
    },
  };

  await verifyInquiryFieldsBeforeSubmit(mockPage as never, {
    serviceTypeCode: "30",
    patientLookupCode: "49",
    requireSubscriberLookup: true,
    memberId: "MEM123",
    lastName: "DOE",
    firstName: "JANE",
    dateOfBirth: "01/02/1980",
    skipFirstName: true,
  });

  assert.equal(queriedSelectors.some((s) => s.includes("FName")), false);
});

test("verifyInquiryFieldsBeforeSubmit skips absent PatientLookup on retry without timing out", {
  skip: !executablePath,
}, async () => {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <select id="ddlSTCCode">
        <option value="" selected>Select Code</option>
        <option value="30">30 - Health Benefit Plan Coverage</option>
      </select>
      <input id="SbrId" value="MEM-123" />
      <input id="LName" value="DOE" />
      <input id="FName" value="JANE" />
      <input id="DOB" value="01/15/1980" />
    `);
    await verifyInquiryFieldsBeforeSubmit(page, {
      serviceTypeCode: "30",
      patientLookupCode: "10",
      requireSubscriberLookup: true,
      memberId: "MEM-123",
      lastName: "DOE",
      firstName: "JANE",
      dateOfBirth: "01/15/1980",
    });
    assert.equal(await page.locator("#ddlSTCCode").inputValue(), "30");
  } finally {
    await browser.close();
  }
});

test("ensureWaystarSubscriberLookup waits for option attachment on retry and uses 10s field timeout (mocked)", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  const optionWaitCalls: Array<{ state?: string; timeout?: number }> = [];
  const fieldWaitTimeouts: number[] = [];
  let attempt = 0;

  const mockOptionLocator = {
    first: () => ({
      waitFor: async (opts: { state?: string; timeout?: number }) => {
        optionWaitCalls.push(opts);
      },
    }),
    evaluateAll: async () => [
      { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => (attempt === 0 ? "0" : "10"),
    selectOption: async () => {},
    evaluate: async () => [
      { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
    ],
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const makeFieldLocator = (selector: string) => ({
    count: async () => 1,
    first: () => ({
      isVisible: async () => false,
      isEnabled: async () => false,
      waitFor: async (opts: { state?: string; timeout?: number }) => {
        fieldWaitTimeouts.push(opts.timeout ?? 0);
        if (attempt === 0 && selector.includes("#DOB")) {
          attempt += 1;
          throw new Error("Timeout 10000ms exceeded");
        }
      },
    }),
  });

  const mockPage = {
    isClosed: () => false,
    frames: () => [],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return makeFieldLocator(selector);
    },
  };

  await ensureWaystarSubscriberLookup(mockPage as never);
  assert.equal(optionWaitCalls.length, 2);
  assert.deepEqual(optionWaitCalls[0], { state: "attached", timeout: 5000 });
  assert.ok(fieldWaitTimeouts.every((t) => t === 10000));
});

test("Aetna Meritain lookup selects Sbr ID, LName, DOB and validates only 3 fields without waiting for FName", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  const waitedSelectors: string[] = [];
  let selectedValue = "9";

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
    evaluateAll: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => selectedValue,
    evaluate: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
    selectOption: async (val: string) => {
      selectedValue = val;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    frames: () => [{}],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        count: async () => (selector === "#FName" ? 0 : 1),
        first: () => ({
          isVisible: async () => false,
          isEnabled: async () => selector !== "#FName",
          waitFor: async () => {
            waitedSelectors.push(selector);
          },
        }),
      };
    },
  };

  await ensureWaystarSubscriberLookup(mockPage as never, "49");
  assert.equal(selectedValue, "49");
  assert.equal(waitedSelectors.includes("#FName"), false);
  assert.deepEqual(waitedSelectors, ["#SbrId:visible", "#LName:visible", "#DOB:visible"]);
});

test("Aetna Meritain lookup fails safely when a required field is missing", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  let selectedValue = "9";

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
    evaluateAll: async () => [
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => selectedValue,
    evaluate: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
    selectOption: async (val: string) => {
      selectedValue = val;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    frames: () => [{}],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        count: async () => (selector.includes("#DOB") ? 0 : 1),
        first: () => ({
          isVisible: async () => false,
          isEnabled: async () => !selector.includes("#DOB"),
          waitFor: async () => {
            if (selector.includes("#DOB")) throw new Error("Timeout 10000ms exceeded");
          },
        }),
      };
    },
  };

  await assert.rejects(
    () => ensureWaystarSubscriberLookup(mockPage as never, "49"),
    /Member ID, Last Name and DOB, with all three fields visible/,
  );
});

test("Aetna Meritain lookup selects Sbr ID, LName, DOB by label regardless of option value", async () => {
  const { findWaystarPatientLookupOption } = await import("../portal");
  const options = [
    { value: "3", label: "Sbr ID, DOB" },
    { value: "9", label: "Sbr ID, LName, FName" },
    { value: "25", label: "LName, FName, DOB" },
    { value: "50", label: "Sbr ID, FName, DOB" },
    { value: "10", label: "Sbr ID, LName, FName, DOB" },
    { value: "12", label: "Sbr ID, LName, DOB" },
  ];
  const matched = findWaystarPatientLookupOption(options, "49");
  assert.deepEqual(matched, { value: "12", label: "Sbr ID, LName, DOB" });
});

test("Aetna Meritain lookup stops without retrying when Sbr ID, LName, DOB is absent from live options", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  let evaluateCalls = 0;

  const liveErrorOptions = [
    { value: "3", label: "Sbr ID, DOB", disabled: false },
    { value: "9", label: "Sbr ID, LName, FName", disabled: false },
    { value: "25", label: "LName, FName, DOB", disabled: false },
    { value: "50", label: "Sbr ID, FName, DOB", disabled: false },
    { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
  ];

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => "9",
    evaluate: async () => {
      evaluateCalls += 1;
      return liveErrorOptions;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    waitForTimeout: async () => {},
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        first: () => ({ isVisible: async () => false }),
      };
    },
  };

  await assert.rejects(
    () => ensureWaystarSubscriberLookup(mockPage as never, "49"),
    (err: Error) => err.name === "WaystarLookupOptionUnavailableError",
  );
  // Polls within attempt 1, then throws WaystarLookupOptionUnavailableError without retrying attempts 2 or 3.
  assert.ok(evaluateCalls >= 1);
});

test("Aetna Meritain verifyInquiryFieldsBeforeSubmit skips querying First Name when skipFirstName is true", async () => {
  const { verifyInquiryFieldsBeforeSubmit } = await import("../portal");
  const queriedSelectors: string[] = [];

  const mockCheckedOption = {
    first: () => ({
      getAttribute: async (attr: string) => (attr === "value" ? "30" : ""),
      textContent: async () => "30 - Health Benefit Plan Coverage",
    }),
  };

  const mockLookupCheckedOption = {
    first: () => ({
      getAttribute: async (attr: string) => (attr === "value" ? "49" : ""),
      textContent: async () => "Sbr ID, LName, DOB",
    }),
  };

  const mockPage = {
    locator: (selector: string) => {
      queriedSelectors.push(selector);
      if (selector.includes("FName")) {
        throw new Error("Should not query First Name when skipFirstName is true");
      }
      if (selector.toLowerCase().includes("service")) {
        return {
          first: () => ({
            locator: () => mockCheckedOption,
          }),
        };
      }
      if (selector.includes("PatientLookup")) {
        return {
          first: () => ({
            isVisible: async () => true,
            locator: () => mockLookupCheckedOption,
          }),
        };
      }
      if (selector.includes("SbrId")) {
        return { first: () => ({ inputValue: async () => "MEM123" }) };
      }
      if (selector.includes("LName")) {
        return { first: () => ({ inputValue: async () => "DOE" }) };
      }
      if (selector.includes("DOB")) {
        return { first: () => ({ inputValue: async () => "01/02/1980" }) };
      }
      return { first: () => ({ inputValue: async () => "", locator: () => mockCheckedOption }) };
    },
  };

  await verifyInquiryFieldsBeforeSubmit(mockPage as never, {
    serviceTypeCode: "30",
    patientLookupCode: "49",
    requireSubscriberLookup: true,
    memberId: "MEM123",
    lastName: "DOE",
    firstName: "JANE",
    dateOfBirth: "01/02/1980",
    skipFirstName: true,
  });

  assert.equal(queriedSelectors.some((s) => s.includes("FName")), false);
});

test("verifyInquiryFieldsBeforeSubmit still throws when a required demographic field is missing", {
  skip: !executablePath,
}, async () => {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <select id="ddlSTCCode">
        <option value="30" selected>30 - Health Benefit Plan Coverage</option>
      </select>
      <input id="SbrId" value="" />
      <input id="LName" value="DOE" />
      <input id="FName" value="JANE" />
      <input id="DOB" value="01/15/1980" />
    `);
    await assert.rejects(
      () => verifyInquiryFieldsBeforeSubmit(page, {
        serviceTypeCode: "30",
        patientLookupCode: "10",
        requireSubscriberLookup: true,
        memberId: "MEM-123",
        lastName: "DOE",
        firstName: "JANE",
        dateOfBirth: "01/15/1980",
      }, 1),
      /Member ID changed or was cleared/,
    );
  } finally {
    await browser.close();
  }
});

test("ensureWaystarSubscriberLookup waits for option attachment on retry and uses 10s field timeout (mocked)", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  const optionWaitCalls: Array<{ state?: string; timeout?: number }> = [];
  const fieldWaitTimeouts: number[] = [];
  let attempt = 0;

  const mockOptionLocator = {
    first: () => ({
      waitFor: async (opts: { state?: string; timeout?: number }) => {
        optionWaitCalls.push(opts);
      },
    }),
    evaluateAll: async () => [
      { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => (attempt === 0 ? "0" : "10"),
    selectOption: async () => {},
    evaluate: async () => [
      { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
    ],
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const makeFieldLocator = (selector: string) => ({
    count: async () => 1,
    first: () => ({
      isVisible: async () => false,
      isEnabled: async () => false,
      waitFor: async (opts: { state?: string; timeout?: number }) => {
        fieldWaitTimeouts.push(opts.timeout ?? 0);
        if (attempt === 0 && selector.includes("#DOB")) {
          attempt += 1;
          throw new Error("Timeout 10000ms exceeded");
        }
      },
    }),
  });

  const mockPage = {
    isClosed: () => false,
    frames: () => [],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return makeFieldLocator(selector);
    },
  };

  await ensureWaystarSubscriberLookup(mockPage as never);
  assert.equal(optionWaitCalls.length, 2);
  assert.deepEqual(optionWaitCalls[0], { state: "attached", timeout: 5000 });
  assert.ok(fieldWaitTimeouts.every((t) => t === 10000));
});

test("Aetna Meritain lookup selects Sbr ID, LName, DOB and validates only 3 fields without waiting for FName", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  const waitedSelectors: string[] = [];
  let selectedValue = "9";

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
    evaluateAll: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => selectedValue,
    evaluate: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
    selectOption: async (val: string) => {
      selectedValue = val;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    frames: () => [{}],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        count: async () => (selector === "#FName" ? 0 : 1),
        first: () => ({
          isVisible: async () => false,
          isEnabled: async () => selector !== "#FName",
          waitFor: async () => {
            waitedSelectors.push(selector);
          },
        }),
      };
    },
  };

  await ensureWaystarSubscriberLookup(mockPage as never, "49");
  assert.equal(selectedValue, "49");
  assert.equal(waitedSelectors.includes("#FName"), false);
  assert.deepEqual(waitedSelectors, ["#SbrId:visible", "#LName:visible", "#DOB:visible"]);
});

test("Aetna Meritain lookup fails safely when a required field is missing", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  let selectedValue = "9";

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
    evaluateAll: async () => [
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => selectedValue,
    evaluate: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
    selectOption: async (val: string) => {
      selectedValue = val;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    frames: () => [{}],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        count: async () => (selector.includes("#DOB") ? 0 : 1),
        first: () => ({
          isVisible: async () => false,
          isEnabled: async () => !selector.includes("#DOB"),
          waitFor: async () => {
            if (selector.includes("#DOB")) throw new Error("Timeout 10000ms exceeded");
          },
        }),
      };
    },
  };

  await assert.rejects(
    () => ensureWaystarSubscriberLookup(mockPage as never, "49"),
    /Member ID, Last Name and DOB, with all three fields visible/,
  );
});

test("Aetna Meritain lookup selects Sbr ID, LName, DOB by label regardless of option value", async () => {
  const { findWaystarPatientLookupOption } = await import("../portal");
  const options = [
    { value: "3", label: "Sbr ID, DOB" },
    { value: "9", label: "Sbr ID, LName, FName" },
    { value: "25", label: "LName, FName, DOB" },
    { value: "50", label: "Sbr ID, FName, DOB" },
    { value: "10", label: "Sbr ID, LName, FName, DOB" },
    { value: "12", label: "Sbr ID, LName, DOB" },
  ];
  const matched = findWaystarPatientLookupOption(options, "49");
  assert.deepEqual(matched, { value: "12", label: "Sbr ID, LName, DOB" });
});

test("Aetna Meritain lookup stops without retrying when Sbr ID, LName, DOB is absent from live options", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  let evaluateCalls = 0;

  const liveErrorOptions = [
    { value: "3", label: "Sbr ID, DOB", disabled: false },
    { value: "9", label: "Sbr ID, LName, FName", disabled: false },
    { value: "25", label: "LName, FName, DOB", disabled: false },
    { value: "50", label: "Sbr ID, FName, DOB", disabled: false },
    { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
  ];

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => "9",
    evaluate: async () => {
      evaluateCalls += 1;
      return liveErrorOptions;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    waitForTimeout: async () => {},
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        first: () => ({ isVisible: async () => false }),
      };
    },
  };

  await assert.rejects(
    () => ensureWaystarSubscriberLookup(mockPage as never, "49"),
    (err: Error) => err.name === "WaystarLookupOptionUnavailableError",
  );
  // Polls within attempt 1, then throws WaystarLookupOptionUnavailableError without retrying attempts 2 or 3.
  assert.ok(evaluateCalls >= 1);
});

test("Aetna Meritain verifyInquiryFieldsBeforeSubmit skips querying First Name when skipFirstName is true", async () => {
  const { verifyInquiryFieldsBeforeSubmit } = await import("../portal");
  const queriedSelectors: string[] = [];

  const mockCheckedOption = {
    first: () => ({
      getAttribute: async (attr: string) => (attr === "value" ? "30" : ""),
      textContent: async () => "30 - Health Benefit Plan Coverage",
    }),
  };

  const mockLookupCheckedOption = {
    first: () => ({
      getAttribute: async (attr: string) => (attr === "value" ? "49" : ""),
      textContent: async () => "Sbr ID, LName, DOB",
    }),
  };

  const mockPage = {
    locator: (selector: string) => {
      queriedSelectors.push(selector);
      if (selector.includes("FName")) {
        throw new Error("Should not query First Name when skipFirstName is true");
      }
      if (selector.toLowerCase().includes("service")) {
        return {
          first: () => ({
            locator: () => mockCheckedOption,
          }),
        };
      }
      if (selector.includes("PatientLookup")) {
        return {
          first: () => ({
            isVisible: async () => true,
            locator: () => mockLookupCheckedOption,
          }),
        };
      }
      if (selector.includes("SbrId")) {
        return { first: () => ({ inputValue: async () => "MEM123" }) };
      }
      if (selector.includes("LName")) {
        return { first: () => ({ inputValue: async () => "DOE" }) };
      }
      if (selector.includes("DOB")) {
        return { first: () => ({ inputValue: async () => "01/02/1980" }) };
      }
      return { first: () => ({ inputValue: async () => "", locator: () => mockCheckedOption }) };
    },
  };

  await verifyInquiryFieldsBeforeSubmit(mockPage as never, {
    serviceTypeCode: "30",
    patientLookupCode: "49",
    requireSubscriberLookup: true,
    memberId: "MEM123",
    lastName: "DOE",
    firstName: "JANE",
    dateOfBirth: "01/02/1980",
    skipFirstName: true,
  });

  assert.equal(queriedSelectors.some((s) => s.includes("FName")), false);
});

test("Minimax lookup restores First Name when the lookup resets to a DOB-only mode", {
  skip: !executablePath,
}, async () => {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<select id="PatientLookup">
      <option value="49" selected>Sbr ID, LName, DOB</option>
      <option value="10">Sbr ID, LName, FName, DOB</option></select>
      <input id="SbrId"><input id="LName"><input id="FName" style="display:none"><input id="DOB">
      <script>
        const syncFields = () => {
          FName.style.display = PatientLookup.value === '10' ? '' : 'none';
        };
        PatientLookup.addEventListener('change', syncFields);
        syncFields();
      </script>`);
    await ensureWaystarSubscriberLookup(page);
    assert.equal(await page.locator("#PatientLookup").inputValue(), "10");
    assert.equal(await page.locator("#FName").isVisible(), true);
  } finally {
    await browser.close();
  }
});

test("ensureWaystarSubscriberLookup waits for option attachment on retry and uses 10s field timeout (mocked)", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  const optionWaitCalls: Array<{ state?: string; timeout?: number }> = [];
  const fieldWaitTimeouts: number[] = [];
  let attempt = 0;

  const mockOptionLocator = {
    first: () => ({
      waitFor: async (opts: { state?: string; timeout?: number }) => {
        optionWaitCalls.push(opts);
      },
    }),
    evaluateAll: async () => [
      { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => (attempt === 0 ? "0" : "10"),
    selectOption: async () => {},
    evaluate: async () => [
      { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
    ],
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const makeFieldLocator = (selector: string) => ({
    count: async () => 1,
    first: () => ({
      isVisible: async () => false,
      isEnabled: async () => false,
      waitFor: async (opts: { state?: string; timeout?: number }) => {
        fieldWaitTimeouts.push(opts.timeout ?? 0);
        if (attempt === 0 && selector.includes("#DOB")) {
          attempt += 1;
          throw new Error("Timeout 10000ms exceeded");
        }
      },
    }),
  });

  const mockPage = {
    isClosed: () => false,
    frames: () => [],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return makeFieldLocator(selector);
    },
  };

  await ensureWaystarSubscriberLookup(mockPage as never);
  assert.equal(optionWaitCalls.length, 2);
  assert.deepEqual(optionWaitCalls[0], { state: "attached", timeout: 5000 });
  assert.ok(fieldWaitTimeouts.every((t) => t === 10000));
});

test("Aetna Meritain lookup selects Sbr ID, LName, DOB and validates only 3 fields without waiting for FName", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  const waitedSelectors: string[] = [];
  let selectedValue = "9";

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
    evaluateAll: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => selectedValue,
    evaluate: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
    selectOption: async (val: string) => {
      selectedValue = val;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    frames: () => [{}],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        count: async () => (selector === "#FName" ? 0 : 1),
        first: () => ({
          isVisible: async () => false,
          isEnabled: async () => selector !== "#FName",
          waitFor: async () => {
            waitedSelectors.push(selector);
          },
        }),
      };
    },
  };

  await ensureWaystarSubscriberLookup(mockPage as never, "49");
  assert.equal(selectedValue, "49");
  assert.equal(waitedSelectors.includes("#FName"), false);
  assert.deepEqual(waitedSelectors, ["#SbrId:visible", "#LName:visible", "#DOB:visible"]);
});

test("Aetna Meritain lookup fails safely when a required field is missing", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  let selectedValue = "9";

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
    evaluateAll: async () => [
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => selectedValue,
    evaluate: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
    selectOption: async (val: string) => {
      selectedValue = val;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    frames: () => [{}],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        count: async () => (selector.includes("#DOB") ? 0 : 1),
        first: () => ({
          isVisible: async () => false,
          isEnabled: async () => !selector.includes("#DOB"),
          waitFor: async () => {
            if (selector.includes("#DOB")) throw new Error("Timeout 10000ms exceeded");
          },
        }),
      };
    },
  };

  await assert.rejects(
    () => ensureWaystarSubscriberLookup(mockPage as never, "49"),
    /Member ID, Last Name and DOB, with all three fields visible/,
  );
});

test("Aetna Meritain lookup selects Sbr ID, LName, DOB by label regardless of option value", async () => {
  const { findWaystarPatientLookupOption } = await import("../portal");
  const options = [
    { value: "3", label: "Sbr ID, DOB" },
    { value: "9", label: "Sbr ID, LName, FName" },
    { value: "25", label: "LName, FName, DOB" },
    { value: "50", label: "Sbr ID, FName, DOB" },
    { value: "10", label: "Sbr ID, LName, FName, DOB" },
    { value: "12", label: "Sbr ID, LName, DOB" },
  ];
  const matched = findWaystarPatientLookupOption(options, "49");
  assert.deepEqual(matched, { value: "12", label: "Sbr ID, LName, DOB" });
});

test("Aetna Meritain lookup stops without retrying when Sbr ID, LName, DOB is absent from live options", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  let evaluateCalls = 0;

  const liveErrorOptions = [
    { value: "3", label: "Sbr ID, DOB", disabled: false },
    { value: "9", label: "Sbr ID, LName, FName", disabled: false },
    { value: "25", label: "LName, FName, DOB", disabled: false },
    { value: "50", label: "Sbr ID, FName, DOB", disabled: false },
    { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
  ];

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => "9",
    evaluate: async () => {
      evaluateCalls += 1;
      return liveErrorOptions;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    waitForTimeout: async () => {},
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        first: () => ({ isVisible: async () => false }),
      };
    },
  };

  await assert.rejects(
    () => ensureWaystarSubscriberLookup(mockPage as never, "49"),
    (err: Error) => err.name === "WaystarLookupOptionUnavailableError",
  );
  // Polls within attempt 1, then throws WaystarLookupOptionUnavailableError without retrying attempts 2 or 3.
  assert.ok(evaluateCalls >= 1);
});

test("Aetna Meritain verifyInquiryFieldsBeforeSubmit skips querying First Name when skipFirstName is true", async () => {
  const { verifyInquiryFieldsBeforeSubmit } = await import("../portal");
  const queriedSelectors: string[] = [];

  const mockCheckedOption = {
    first: () => ({
      getAttribute: async (attr: string) => (attr === "value" ? "30" : ""),
      textContent: async () => "30 - Health Benefit Plan Coverage",
    }),
  };

  const mockLookupCheckedOption = {
    first: () => ({
      getAttribute: async (attr: string) => (attr === "value" ? "49" : ""),
      textContent: async () => "Sbr ID, LName, DOB",
    }),
  };

  const mockPage = {
    locator: (selector: string) => {
      queriedSelectors.push(selector);
      if (selector.includes("FName")) {
        throw new Error("Should not query First Name when skipFirstName is true");
      }
      if (selector.toLowerCase().includes("service")) {
        return {
          first: () => ({
            locator: () => mockCheckedOption,
          }),
        };
      }
      if (selector.includes("PatientLookup")) {
        return {
          first: () => ({
            isVisible: async () => true,
            locator: () => mockLookupCheckedOption,
          }),
        };
      }
      if (selector.includes("SbrId")) {
        return { first: () => ({ inputValue: async () => "MEM123" }) };
      }
      if (selector.includes("LName")) {
        return { first: () => ({ inputValue: async () => "DOE" }) };
      }
      if (selector.includes("DOB")) {
        return { first: () => ({ inputValue: async () => "01/02/1980" }) };
      }
      return { first: () => ({ inputValue: async () => "", locator: () => mockCheckedOption }) };
    },
  };

  await verifyInquiryFieldsBeforeSubmit(mockPage as never, {
    serviceTypeCode: "30",
    patientLookupCode: "49",
    requireSubscriberLookup: true,
    memberId: "MEM123",
    lastName: "DOE",
    firstName: "JANE",
    dateOfBirth: "01/02/1980",
    skipFirstName: true,
  });

  assert.equal(queriedSelectors.some((s) => s.includes("FName")), false);
});

test("Minimax subscriber lookup selects all four fields even when the portal value is not 10", {
  skip: !executablePath,
}, async () => {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<select id="PatientLookup">
      <option value="25" selected>LName, FName, DOB</option>
      <option value="83">Member ID, Last Name, First Name, Date of Birth</option></select>
      <input id="SbrId" style="display:none"><input id="LName"><input id="FName"><input id="DOB">
      <script>
        PatientLookup.addEventListener('change', () => {
          SbrId.style.display = PatientLookup.value === '83' ? '' : 'none';
        });
      </script>`);
    await ensureWaystarSubscriberLookup(page);
    assert.equal(await page.locator("#PatientLookup").inputValue(), "83");
    assert.equal(await page.locator("#SbrId").isVisible(), true);
  } finally {
    await browser.close();
  }
});

test("ensureWaystarSubscriberLookup waits for option attachment on retry and uses 10s field timeout (mocked)", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  const optionWaitCalls: Array<{ state?: string; timeout?: number }> = [];
  const fieldWaitTimeouts: number[] = [];
  let attempt = 0;

  const mockOptionLocator = {
    first: () => ({
      waitFor: async (opts: { state?: string; timeout?: number }) => {
        optionWaitCalls.push(opts);
      },
    }),
    evaluateAll: async () => [
      { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => (attempt === 0 ? "0" : "10"),
    selectOption: async () => {},
    evaluate: async () => [
      { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
    ],
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const makeFieldLocator = (selector: string) => ({
    count: async () => 1,
    first: () => ({
      isVisible: async () => false,
      isEnabled: async () => false,
      waitFor: async (opts: { state?: string; timeout?: number }) => {
        fieldWaitTimeouts.push(opts.timeout ?? 0);
        if (attempt === 0 && selector.includes("#DOB")) {
          attempt += 1;
          throw new Error("Timeout 10000ms exceeded");
        }
      },
    }),
  });

  const mockPage = {
    isClosed: () => false,
    frames: () => [],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return makeFieldLocator(selector);
    },
  };

  await ensureWaystarSubscriberLookup(mockPage as never);
  assert.equal(optionWaitCalls.length, 2);
  assert.deepEqual(optionWaitCalls[0], { state: "attached", timeout: 5000 });
  assert.ok(fieldWaitTimeouts.every((t) => t === 10000));
});

test("Aetna Meritain lookup selects Sbr ID, LName, DOB and validates only 3 fields without waiting for FName", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  const waitedSelectors: string[] = [];
  let selectedValue = "9";

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
    evaluateAll: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => selectedValue,
    evaluate: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
    selectOption: async (val: string) => {
      selectedValue = val;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    frames: () => [{}],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        count: async () => (selector === "#FName" ? 0 : 1),
        first: () => ({
          isVisible: async () => false,
          isEnabled: async () => selector !== "#FName",
          waitFor: async () => {
            waitedSelectors.push(selector);
          },
        }),
      };
    },
  };

  await ensureWaystarSubscriberLookup(mockPage as never, "49");
  assert.equal(selectedValue, "49");
  assert.equal(waitedSelectors.includes("#FName"), false);
  assert.deepEqual(waitedSelectors, ["#SbrId:visible", "#LName:visible", "#DOB:visible"]);
});

test("Aetna Meritain lookup fails safely when a required field is missing", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  let selectedValue = "9";

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
    evaluateAll: async () => [
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => selectedValue,
    evaluate: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
    selectOption: async (val: string) => {
      selectedValue = val;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    frames: () => [{}],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        count: async () => (selector.includes("#DOB") ? 0 : 1),
        first: () => ({
          isVisible: async () => false,
          isEnabled: async () => !selector.includes("#DOB"),
          waitFor: async () => {
            if (selector.includes("#DOB")) throw new Error("Timeout 10000ms exceeded");
          },
        }),
      };
    },
  };

  await assert.rejects(
    () => ensureWaystarSubscriberLookup(mockPage as never, "49"),
    /Member ID, Last Name and DOB, with all three fields visible/,
  );
});

test("Aetna Meritain lookup selects Sbr ID, LName, DOB by label regardless of option value", async () => {
  const { findWaystarPatientLookupOption } = await import("../portal");
  const options = [
    { value: "3", label: "Sbr ID, DOB" },
    { value: "9", label: "Sbr ID, LName, FName" },
    { value: "25", label: "LName, FName, DOB" },
    { value: "50", label: "Sbr ID, FName, DOB" },
    { value: "10", label: "Sbr ID, LName, FName, DOB" },
    { value: "12", label: "Sbr ID, LName, DOB" },
  ];
  const matched = findWaystarPatientLookupOption(options, "49");
  assert.deepEqual(matched, { value: "12", label: "Sbr ID, LName, DOB" });
});

test("Aetna Meritain lookup stops without retrying when Sbr ID, LName, DOB is absent from live options", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  let evaluateCalls = 0;

  const liveErrorOptions = [
    { value: "3", label: "Sbr ID, DOB", disabled: false },
    { value: "9", label: "Sbr ID, LName, FName", disabled: false },
    { value: "25", label: "LName, FName, DOB", disabled: false },
    { value: "50", label: "Sbr ID, FName, DOB", disabled: false },
    { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
  ];

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => "9",
    evaluate: async () => {
      evaluateCalls += 1;
      return liveErrorOptions;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    waitForTimeout: async () => {},
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        first: () => ({ isVisible: async () => false }),
      };
    },
  };

  await assert.rejects(
    () => ensureWaystarSubscriberLookup(mockPage as never, "49"),
    (err: Error) => err.name === "WaystarLookupOptionUnavailableError",
  );
  // Polls within attempt 1, then throws WaystarLookupOptionUnavailableError without retrying attempts 2 or 3.
  assert.ok(evaluateCalls >= 1);
});

test("Aetna Meritain verifyInquiryFieldsBeforeSubmit skips querying First Name when skipFirstName is true", async () => {
  const { verifyInquiryFieldsBeforeSubmit } = await import("../portal");
  const queriedSelectors: string[] = [];

  const mockCheckedOption = {
    first: () => ({
      getAttribute: async (attr: string) => (attr === "value" ? "30" : ""),
      textContent: async () => "30 - Health Benefit Plan Coverage",
    }),
  };

  const mockLookupCheckedOption = {
    first: () => ({
      getAttribute: async (attr: string) => (attr === "value" ? "49" : ""),
      textContent: async () => "Sbr ID, LName, DOB",
    }),
  };

  const mockPage = {
    locator: (selector: string) => {
      queriedSelectors.push(selector);
      if (selector.includes("FName")) {
        throw new Error("Should not query First Name when skipFirstName is true");
      }
      if (selector.toLowerCase().includes("service")) {
        return {
          first: () => ({
            locator: () => mockCheckedOption,
          }),
        };
      }
      if (selector.includes("PatientLookup")) {
        return {
          first: () => ({
            isVisible: async () => true,
            locator: () => mockLookupCheckedOption,
          }),
        };
      }
      if (selector.includes("SbrId")) {
        return { first: () => ({ inputValue: async () => "MEM123" }) };
      }
      if (selector.includes("LName")) {
        return { first: () => ({ inputValue: async () => "DOE" }) };
      }
      if (selector.includes("DOB")) {
        return { first: () => ({ inputValue: async () => "01/02/1980" }) };
      }
      return { first: () => ({ inputValue: async () => "", locator: () => mockCheckedOption }) };
    },
  };

  await verifyInquiryFieldsBeforeSubmit(mockPage as never, {
    serviceTypeCode: "30",
    patientLookupCode: "49",
    requireSubscriberLookup: true,
    memberId: "MEM123",
    lastName: "DOE",
    firstName: "JANE",
    dateOfBirth: "01/02/1980",
    skipFirstName: true,
  });

  assert.equal(queriedSelectors.some((s) => s.includes("FName")), false);
});

test("verifyInquiryFieldsBeforeSubmit skips absent PatientLookup on retry without timing out", {
  skip: !executablePath,
}, async () => {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <select id="ddlSTCCode">
        <option value="" selected>Select Code</option>
        <option value="30">30 - Health Benefit Plan Coverage</option>
      </select>
      <input id="SbrId" value="MEM-123" />
      <input id="LName" value="DOE" />
      <input id="FName" value="JANE" />
      <input id="DOB" value="01/15/1980" />
    `);
    await verifyInquiryFieldsBeforeSubmit(page, {
      serviceTypeCode: "30",
      patientLookupCode: "10",
      requireSubscriberLookup: true,
      memberId: "MEM-123",
      lastName: "DOE",
      firstName: "JANE",
      dateOfBirth: "01/15/1980",
    });
    assert.equal(await page.locator("#ddlSTCCode").inputValue(), "30");
  } finally {
    await browser.close();
  }
});

test("ensureWaystarSubscriberLookup waits for option attachment on retry and uses 10s field timeout (mocked)", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  const optionWaitCalls: Array<{ state?: string; timeout?: number }> = [];
  const fieldWaitTimeouts: number[] = [];
  let attempt = 0;

  const mockOptionLocator = {
    first: () => ({
      waitFor: async (opts: { state?: string; timeout?: number }) => {
        optionWaitCalls.push(opts);
      },
    }),
    evaluateAll: async () => [
      { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => (attempt === 0 ? "0" : "10"),
    selectOption: async () => {},
    evaluate: async () => [
      { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
    ],
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const makeFieldLocator = (selector: string) => ({
    count: async () => 1,
    first: () => ({
      isVisible: async () => false,
      isEnabled: async () => false,
      waitFor: async (opts: { state?: string; timeout?: number }) => {
        fieldWaitTimeouts.push(opts.timeout ?? 0);
        if (attempt === 0 && selector.includes("#DOB")) {
          attempt += 1;
          throw new Error("Timeout 10000ms exceeded");
        }
      },
    }),
  });

  const mockPage = {
    isClosed: () => false,
    frames: () => [],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return makeFieldLocator(selector);
    },
  };

  await ensureWaystarSubscriberLookup(mockPage as never);
  assert.equal(optionWaitCalls.length, 2);
  assert.deepEqual(optionWaitCalls[0], { state: "attached", timeout: 5000 });
  assert.ok(fieldWaitTimeouts.every((t) => t === 10000));
});

test("Aetna Meritain lookup selects Sbr ID, LName, DOB and validates only 3 fields without waiting for FName", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  const waitedSelectors: string[] = [];
  let selectedValue = "9";

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
    evaluateAll: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => selectedValue,
    evaluate: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
    selectOption: async (val: string) => {
      selectedValue = val;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    frames: () => [{}],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        count: async () => (selector === "#FName" ? 0 : 1),
        first: () => ({
          isVisible: async () => false,
          isEnabled: async () => selector !== "#FName",
          waitFor: async () => {
            waitedSelectors.push(selector);
          },
        }),
      };
    },
  };

  await ensureWaystarSubscriberLookup(mockPage as never, "49");
  assert.equal(selectedValue, "49");
  assert.equal(waitedSelectors.includes("#FName"), false);
  assert.deepEqual(waitedSelectors, ["#SbrId:visible", "#LName:visible", "#DOB:visible"]);
});

test("Aetna Meritain lookup fails safely when a required field is missing", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  let selectedValue = "9";

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
    evaluateAll: async () => [
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => selectedValue,
    evaluate: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
    selectOption: async (val: string) => {
      selectedValue = val;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    frames: () => [{}],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        count: async () => (selector.includes("#DOB") ? 0 : 1),
        first: () => ({
          isVisible: async () => false,
          isEnabled: async () => !selector.includes("#DOB"),
          waitFor: async () => {
            if (selector.includes("#DOB")) throw new Error("Timeout 10000ms exceeded");
          },
        }),
      };
    },
  };

  await assert.rejects(
    () => ensureWaystarSubscriberLookup(mockPage as never, "49"),
    /Member ID, Last Name and DOB, with all three fields visible/,
  );
});

test("Aetna Meritain lookup selects Sbr ID, LName, DOB by label regardless of option value", async () => {
  const { findWaystarPatientLookupOption } = await import("../portal");
  const options = [
    { value: "3", label: "Sbr ID, DOB" },
    { value: "9", label: "Sbr ID, LName, FName" },
    { value: "25", label: "LName, FName, DOB" },
    { value: "50", label: "Sbr ID, FName, DOB" },
    { value: "10", label: "Sbr ID, LName, FName, DOB" },
    { value: "12", label: "Sbr ID, LName, DOB" },
  ];
  const matched = findWaystarPatientLookupOption(options, "49");
  assert.deepEqual(matched, { value: "12", label: "Sbr ID, LName, DOB" });
});

test("Aetna Meritain lookup stops without retrying when Sbr ID, LName, DOB is absent from live options", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  let evaluateCalls = 0;

  const liveErrorOptions = [
    { value: "3", label: "Sbr ID, DOB", disabled: false },
    { value: "9", label: "Sbr ID, LName, FName", disabled: false },
    { value: "25", label: "LName, FName, DOB", disabled: false },
    { value: "50", label: "Sbr ID, FName, DOB", disabled: false },
    { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
  ];

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => "9",
    evaluate: async () => {
      evaluateCalls += 1;
      return liveErrorOptions;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    waitForTimeout: async () => {},
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        first: () => ({ isVisible: async () => false }),
      };
    },
  };

  await assert.rejects(
    () => ensureWaystarSubscriberLookup(mockPage as never, "49"),
    (err: Error) => err.name === "WaystarLookupOptionUnavailableError",
  );
  // Polls within attempt 1, then throws WaystarLookupOptionUnavailableError without retrying attempts 2 or 3.
  assert.ok(evaluateCalls >= 1);
});

test("Aetna Meritain verifyInquiryFieldsBeforeSubmit skips querying First Name when skipFirstName is true", async () => {
  const { verifyInquiryFieldsBeforeSubmit } = await import("../portal");
  const queriedSelectors: string[] = [];

  const mockCheckedOption = {
    first: () => ({
      getAttribute: async (attr: string) => (attr === "value" ? "30" : ""),
      textContent: async () => "30 - Health Benefit Plan Coverage",
    }),
  };

  const mockLookupCheckedOption = {
    first: () => ({
      getAttribute: async (attr: string) => (attr === "value" ? "49" : ""),
      textContent: async () => "Sbr ID, LName, DOB",
    }),
  };

  const mockPage = {
    locator: (selector: string) => {
      queriedSelectors.push(selector);
      if (selector.includes("FName")) {
        throw new Error("Should not query First Name when skipFirstName is true");
      }
      if (selector.toLowerCase().includes("service")) {
        return {
          first: () => ({
            locator: () => mockCheckedOption,
          }),
        };
      }
      if (selector.includes("PatientLookup")) {
        return {
          first: () => ({
            isVisible: async () => true,
            locator: () => mockLookupCheckedOption,
          }),
        };
      }
      if (selector.includes("SbrId")) {
        return { first: () => ({ inputValue: async () => "MEM123" }) };
      }
      if (selector.includes("LName")) {
        return { first: () => ({ inputValue: async () => "DOE" }) };
      }
      if (selector.includes("DOB")) {
        return { first: () => ({ inputValue: async () => "01/02/1980" }) };
      }
      return { first: () => ({ inputValue: async () => "", locator: () => mockCheckedOption }) };
    },
  };

  await verifyInquiryFieldsBeforeSubmit(mockPage as never, {
    serviceTypeCode: "30",
    patientLookupCode: "49",
    requireSubscriberLookup: true,
    memberId: "MEM123",
    lastName: "DOE",
    firstName: "JANE",
    dateOfBirth: "01/02/1980",
    skipFirstName: true,
  });

  assert.equal(queriedSelectors.some((s) => s.includes("FName")), false);
});

test("verifyInquiryFieldsBeforeSubmit still throws when a required demographic field is missing", {
  skip: !executablePath,
}, async () => {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <select id="ddlSTCCode">
        <option value="30" selected>30 - Health Benefit Plan Coverage</option>
      </select>
      <input id="SbrId" value="" />
      <input id="LName" value="DOE" />
      <input id="FName" value="JANE" />
      <input id="DOB" value="01/15/1980" />
    `);
    await assert.rejects(
      () => verifyInquiryFieldsBeforeSubmit(page, {
        serviceTypeCode: "30",
        patientLookupCode: "10",
        requireSubscriberLookup: true,
        memberId: "MEM-123",
        lastName: "DOE",
        firstName: "JANE",
        dateOfBirth: "01/15/1980",
      }, 1),
      /Member ID changed or was cleared/,
    );
  } finally {
    await browser.close();
  }
});

test("ensureWaystarSubscriberLookup waits for option attachment on retry and uses 10s field timeout (mocked)", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  const optionWaitCalls: Array<{ state?: string; timeout?: number }> = [];
  const fieldWaitTimeouts: number[] = [];
  let attempt = 0;

  const mockOptionLocator = {
    first: () => ({
      waitFor: async (opts: { state?: string; timeout?: number }) => {
        optionWaitCalls.push(opts);
      },
    }),
    evaluateAll: async () => [
      { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => (attempt === 0 ? "0" : "10"),
    selectOption: async () => {},
    evaluate: async () => [
      { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
    ],
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const makeFieldLocator = (selector: string) => ({
    count: async () => 1,
    first: () => ({
      isVisible: async () => false,
      isEnabled: async () => false,
      waitFor: async (opts: { state?: string; timeout?: number }) => {
        fieldWaitTimeouts.push(opts.timeout ?? 0);
        if (attempt === 0 && selector.includes("#DOB")) {
          attempt += 1;
          throw new Error("Timeout 10000ms exceeded");
        }
      },
    }),
  });

  const mockPage = {
    isClosed: () => false,
    frames: () => [],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return makeFieldLocator(selector);
    },
  };

  await ensureWaystarSubscriberLookup(mockPage as never);
  assert.equal(optionWaitCalls.length, 2);
  assert.deepEqual(optionWaitCalls[0], { state: "attached", timeout: 5000 });
  assert.ok(fieldWaitTimeouts.every((t) => t === 10000));
});

test("Aetna Meritain lookup selects Sbr ID, LName, DOB and validates only 3 fields without waiting for FName", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  const waitedSelectors: string[] = [];
  let selectedValue = "9";

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
    evaluateAll: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => selectedValue,
    evaluate: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
    selectOption: async (val: string) => {
      selectedValue = val;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    frames: () => [{}],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        count: async () => (selector === "#FName" ? 0 : 1),
        first: () => ({
          isVisible: async () => false,
          isEnabled: async () => selector !== "#FName",
          waitFor: async () => {
            waitedSelectors.push(selector);
          },
        }),
      };
    },
  };

  await ensureWaystarSubscriberLookup(mockPage as never, "49");
  assert.equal(selectedValue, "49");
  assert.equal(waitedSelectors.includes("#FName"), false);
  assert.deepEqual(waitedSelectors, ["#SbrId:visible", "#LName:visible", "#DOB:visible"]);
});

test("Aetna Meritain lookup fails safely when a required field is missing", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  let selectedValue = "9";

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
    evaluateAll: async () => [
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => selectedValue,
    evaluate: async () => [
      { value: "9", label: "Sbr ID, LName, FName", disabled: false },
      { value: "10", label: "LName, FName, DOB", disabled: false },
      { value: "49", label: "Sbr ID, LName, DOB", disabled: false },
    ],
    selectOption: async (val: string) => {
      selectedValue = val;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    frames: () => [{}],
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        count: async () => (selector.includes("#DOB") ? 0 : 1),
        first: () => ({
          isVisible: async () => false,
          isEnabled: async () => !selector.includes("#DOB"),
          waitFor: async () => {
            if (selector.includes("#DOB")) throw new Error("Timeout 10000ms exceeded");
          },
        }),
      };
    },
  };

  await assert.rejects(
    () => ensureWaystarSubscriberLookup(mockPage as never, "49"),
    /Member ID, Last Name and DOB, with all three fields visible/,
  );
});

test("Aetna Meritain lookup selects Sbr ID, LName, DOB by label regardless of option value", async () => {
  const { findWaystarPatientLookupOption } = await import("../portal");
  const options = [
    { value: "3", label: "Sbr ID, DOB" },
    { value: "9", label: "Sbr ID, LName, FName" },
    { value: "25", label: "LName, FName, DOB" },
    { value: "50", label: "Sbr ID, FName, DOB" },
    { value: "10", label: "Sbr ID, LName, FName, DOB" },
    { value: "12", label: "Sbr ID, LName, DOB" },
  ];
  const matched = findWaystarPatientLookupOption(options, "49");
  assert.deepEqual(matched, { value: "12", label: "Sbr ID, LName, DOB" });
});

test("Aetna Meritain lookup stops without retrying when Sbr ID, LName, DOB is absent from live options", async () => {
  const { ensureWaystarSubscriberLookup } = await import("../portal");
  let evaluateCalls = 0;

  const liveErrorOptions = [
    { value: "3", label: "Sbr ID, DOB", disabled: false },
    { value: "9", label: "Sbr ID, LName, FName", disabled: false },
    { value: "25", label: "LName, FName, DOB", disabled: false },
    { value: "50", label: "Sbr ID, FName, DOB", disabled: false },
    { value: "10", label: "Sbr ID, LName, FName, DOB", disabled: false },
  ];

  const mockOptionLocator = {
    first: () => ({ waitFor: async () => {} }),
  };

  const mockLookupLocator = {
    first: () => mockLookupLocator,
    isVisible: async () => true,
    waitFor: async () => {},
    isEnabled: async () => true,
    isDisabled: async () => false,
    inputValue: async () => "9",
    evaluate: async () => {
      evaluateCalls += 1;
      return liveErrorOptions;
    },
    locator: (sel: string) => (sel === "option" ? mockOptionLocator : mockLookupLocator),
  };

  const mockPage = {
    isClosed: () => false,
    waitForTimeout: async () => {},
    locator: (selector: string) => {
      if (selector.includes("PatientLookup")) return mockLookupLocator;
      if (selector.includes("loading") || selector.includes("overlay") || selector.includes("spinner") || selector.includes("modal")) {
        return {
          count: async () => 0,
          first: () => ({ isVisible: async () => false, waitFor: async () => {} }),
        };
      }
      return {
        first: () => ({ isVisible: async () => false }),
      };
    },
  };

  await assert.rejects(
    () => ensureWaystarSubscriberLookup(mockPage as never, "49"),
    (err: Error) => err.name === "WaystarLookupOptionUnavailableError",
  );
  // Polls within attempt 1, then throws WaystarLookupOptionUnavailableError without retrying attempts 2 or 3.
  assert.ok(evaluateCalls >= 1);
});

test("Aetna Meritain verifyInquiryFieldsBeforeSubmit skips querying First Name when skipFirstName is true", async () => {
  const { verifyInquiryFieldsBeforeSubmit } = await import("../portal");
  const queriedSelectors: string[] = [];

  const mockCheckedOption = {
    first: () => ({
      getAttribute: async (attr: string) => (attr === "value" ? "30" : ""),
      textContent: async () => "30 - Health Benefit Plan Coverage",
    }),
  };

  const mockLookupCheckedOption = {
    first: () => ({
      getAttribute: async (attr: string) => (attr === "value" ? "49" : ""),
      textContent: async () => "Sbr ID, LName, DOB",
    }),
  };

  const mockPage = {
    locator: (selector: string) => {
      queriedSelectors.push(selector);
      if (selector.includes("FName")) {
        throw new Error("Should not query First Name when skipFirstName is true");
      }
      if (selector.toLowerCase().includes("service")) {
        return {
          first: () => ({
            locator: () => mockCheckedOption,
          }),
        };
      }
      if (selector.includes("PatientLookup")) {
        return {
          first: () => ({
            isVisible: async () => true,
            locator: () => mockLookupCheckedOption,
          }),
        };
      }
      if (selector.includes("SbrId")) {
        return { first: () => ({ inputValue: async () => "MEM123" }) };
      }
      if (selector.includes("LName")) {
        return { first: () => ({ inputValue: async () => "DOE" }) };
      }
      if (selector.includes("DOB")) {
        return { first: () => ({ inputValue: async () => "01/02/1980" }) };
      }
      return { first: () => ({ inputValue: async () => "", locator: () => mockCheckedOption }) };
    },
  };

  await verifyInquiryFieldsBeforeSubmit(mockPage as never, {
    serviceTypeCode: "30",
    patientLookupCode: "49",
    requireSubscriberLookup: true,
    memberId: "MEM123",
    lastName: "DOE",
    firstName: "JANE",
    dateOfBirth: "01/02/1980",
    skipFirstName: true,
  });

  assert.equal(queriedSelectors.some((s) => s.includes("FName")), false);
});
