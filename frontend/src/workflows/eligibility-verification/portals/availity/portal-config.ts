export const availityEligibilityFrontendPortalConfig = {
  id: "availity",
  name: "Availity",
  description: "Eligibility verification through the Availity portal.",
  supportedPayers: ["BCBS", "Van Lang IPA", "Amerigroup", "Wellpoint"],
  projects: ["minimax", "medrevenue"] as const,
} as const;

export const apexAvailityEligibilityFrontendPortalConfig = {
  id: "apex-availity",
  name: "Availity",
  description: "Apex eligibility verification for Aetna, Humana, Blue Cross Anthem, and Health Net.",
  supportedPayers: ["Aetna", "Humana", "Blue Cross Anthem", "Health Net"],
  projects: ["apex"] as const,
} as const;
