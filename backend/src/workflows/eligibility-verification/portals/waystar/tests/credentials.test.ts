import assert from "node:assert/strict";
import test from "node:test";
import * as XLSX from "xlsx";
import { findWaystarCredentialsForPayer, readWaystarCredentialProfiles, readWaystarCredentials } from "../credentials";
import { medRevenueBlueShieldPayer } from "../payers/blue-shield";
import { bcbsPpoPayer } from "../payers/bcbs-ppo";

function workbookFile(options: {
  credentialsRows: Record<string, unknown>[];
  verificationRows?: Record<string, unknown>[];
  verificationSheetName?: string;
}): File {
  const workbook = XLSX.utils.book_new();
  const credentialSheet = XLSX.utils.json_to_sheet(options.credentialsRows);
  XLSX.utils.book_append_sheet(workbook, credentialSheet, "Sheet1");

  if (options.verificationRows) {
    const verificationSheet = XLSX.utils.json_to_sheet(options.verificationRows);
    XLSX.utils.book_append_sheet(workbook, verificationSheet, options.verificationSheetName ?? "verification");
  }

  const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
  return new File([buffer], "credentials.xlsx");
}

test("MedRevenue Blue Shield reuses the Blue Cross login and its verification answers", async () => {
  for (const project of ["MedRevenue", ""]) {
    const profiles = await readWaystarCredentialProfiles(workbookFile({
      credentialsRows: [
        { Username: "minimax-user", Password: "test", Portal: "Waystar", Payer: "BCBS PPO", Project: "FL2" },
        { Username: "cross-user", Password: "test", Portal: "Waystar", Payer: "BCBS PPO", Project: project },
      ],
      verificationRows: [{ Username: "cross-user", Question: "First Job", Answer: "Test answer" }],
    }));
    const options = { allowUnscopedCredentials: true };
    const selected = findWaystarCredentialsForPayer(profiles, medRevenueBlueShieldPayer, "medrevenue", options);
    assert.equal(selected?.username, "cross-user");
    assert.equal(selected, findWaystarCredentialsForPayer(profiles, bcbsPpoPayer, "medrevenue", options));
    assert.equal(selected?.verificationAnswers[0].answer, "Test answer");
    assert.equal(findWaystarCredentialsForPayer(profiles, medRevenueBlueShieldPayer, "minimax", options), null);
    assert.equal(findWaystarCredentialsForPayer(profiles, bcbsPpoPayer, "minimax", options)?.username, "minimax-user");
    if (!project) assert.equal(findWaystarCredentialsForPayer(profiles, medRevenueBlueShieldPayer, "medrevenue"), null);
  }
});

test("MedRevenue Blue Shield prefers its dedicated login and never borrows Minimax credentials", async () => {
  const profiles = await readWaystarCredentialProfiles(workbookFile({ credentialsRows: [
    { Username: "cross-user", Password: "test", Portal: "Waystar", Payer: "BCBS PPO", Project: "MedRevenue" },
    { Username: "shield-user", Password: "test", Portal: "Waystar", Payer: "Blue Shield", Project: "MedRevenue" },
    { Username: "minimax-user", Password: "test", Portal: "Waystar", Payer: "BCBS PPO", Project: "FL2" },
  ] }));
  assert.equal(findWaystarCredentialsForPayer(profiles, medRevenueBlueShieldPayer, "medrevenue")?.username, "shield-user");
  assert.equal(findWaystarCredentialsForPayer([profiles[2]], medRevenueBlueShieldPayer, "medrevenue", { allowUnscopedCredentials: true }), null);
});

test("reads Waystar credentials and verification answers from workbook", async () => {
  const file = workbookFile({
    credentialsRows: [
      {
        URL: "https://portal.example.com/login",
        Username: "demo-user",
        Password: "demo-pass",
        "Provider Name": "PINELLAS COUNTY PRIMARY CARE AND HOSPITALISTS",
        "Service Type Code": "30 - Health Benefit Plan Coverage",
      },
    ],
    verificationRows: [
      {
        Question: "What was the first car you owned?",
        Answer: "Dzire",
      },
      {
        Question: "First Job",
        Answer: "Biller",
      },
    ],
  });

  const credentials = await readWaystarCredentials(file);
  assert.equal(credentials.loginUrl, "https://portal.example.com/login");
  assert.equal(credentials.username, "demo-user");
  assert.equal(credentials.password, "demo-pass");
  assert.equal(credentials.providerName, "PINELLAS COUNTY PRIMARY CARE AND HOSPITALISTS");
  assert.equal(credentials.serviceTypeCode, "30");
  assert.deepEqual(credentials.verificationAnswers, [
    { username: undefined, question: "What was the first car you owned?", answer: "Dzire" },
    { username: undefined, question: "First Job", answer: "Biller" },
  ]);
});

test("scopes verification answers to the matching username", async () => {
  const profiles = await readWaystarCredentialProfiles(workbookFile({
    credentialsRows: [
      { Username: "user-one", Password: "pass-one" },
      { Username: "user-two", Password: "pass-two" },
    ],
    verificationRows: [
      { Username: "user-one", Question: "First Job", Answer: "Biller" },
      { Username: "user-two", Question: "First Job", Answer: "Nurse" },
    ],
  }));

  assert.deepEqual(profiles[0].verificationAnswers, [
    { username: "user-one", question: "First Job", answer: "Biller" },
  ]);
  assert.deepEqual(profiles[1].verificationAnswers, [
    { username: "user-two", question: "First Job", answer: "Nurse" },
  ]);
});

test("prefers the current account's answer over an unscoped answer for the same question", async () => {
  const profiles = await readWaystarCredentialProfiles(workbookFile({
    credentialsRows: [{ Username: "account-one", Password: "sample-password" }],
    verificationRows: [
      { Question: "First Job", Answer: "GlobalAnswer" },
      { Username: "account-one", Question: "First Job", Answer: "AccountAnswer" },
    ],
  }));
  assert.equal(profiles[0].verificationAnswers[0].answer, "AccountAnswer");
});
test("selects the credential row matching the routed payer", async () => {
  const profiles = await readWaystarCredentialProfiles(workbookFile({
    credentialsRows: [
      { URL: "https://waystar.example.com", "User Name": "med-user", Password: "med-pass", Portal: "Waystar", Payer: "Medicare" },
      { URL: "https://waystar.example.com", "User Name": "bcbs-user", Password: "bcbs-pass", Portal: "Waystar", Payer: "BCBS PPO" },
    ],
  }));

  const selected = findWaystarCredentialsForPayer(profiles, {
    id: "bcbs-ppo",
    name: "BCBS PPO",
    portalPayerName: "BCBS Florida (SB590)",
    insuranceNameAliases: ["bcbs ppo"],
  });

  assert.equal(selected?.username, "bcbs-user");
  assert.equal(selected?.payer, "BCBS PPO");
});

test("does not silently use another payer credential row", async () => {
  const profiles = await readWaystarCredentialProfiles(workbookFile({
    credentialsRows: [
      { URL: "https://waystar.example.com", "User Name": "med-user", Password: "med-pass", Portal: "Waystar", Payer: "Medicare" },
      { URL: "https://waystar.example.com", "User Name": "fl-user", Password: "fl-pass", Portal: "Waystar", Payer: "BCBS Texas" },
    ],
  }));

  const selected = findWaystarCredentialsForPayer(profiles, {
    id: "bcbs-ppo",
    name: "BCBS PPO",
    portalPayerName: "BCBS Florida (SB590)",
    insuranceNameAliases: ["bcbs ppo"],
  });

  assert.equal(selected, null);
});

test("reads the MedRevenue QUESTION and ANSWER layout from the Verification sheet", async () => {
  const credentials = await readWaystarCredentials(workbookFile({
    credentialsRows: [
      { URL: "https://www.waystar.com/", Username: "medrevenue-user", Password: "demo-pass" },
    ],
    verificationSheetName: "Verification",
    verificationRows: [
      { QUESTION: "what was the first car you owned ?", ANSWER: "Benz" },
      { QUESTION: "What was name of your first pet ?", ANSWER: "Tammy" },
    ],
  }));

  assert.deepEqual(credentials.verificationAnswers, [
    { username: undefined, question: "what was the first car you owned ?", answer: "Benz" },
    { username: undefined, question: "What was name of your first pet ?", answer: "Tammy" },
  ]);
});

test("uses an unscoped credential for MedRevenue only when project config permits it", async () => {
  const profiles = await readWaystarCredentialProfiles(workbookFile({
    credentialsRows: [
      { URL: "https://waystar.example.com", "User Name": "shared-user", Password: "shared-pass", Portal: "Waystar", Payer: "Medicare" },
      { URL: "https://waystar.example.com", "User Name": "minimax-user", Password: "minimax-pass", Portal: "Waystar", Payer: "Medicare", Project: "Minimax" },
    ],
  }));
  const payer = {
    id: "medicare",
    name: "Medicare",
    portalPayerName: "Medicare A & B Eligibility (All States) (Z1073)",
    insuranceNameAliases: ["medicare"],
  };

  assert.equal(findWaystarCredentialsForPayer(profiles, payer, "medrevenue"), null);
  assert.equal(
    findWaystarCredentialsForPayer(profiles, payer, "medrevenue", { allowUnscopedCredentials: true })?.username,
    "shared-user",
  );
});
