export const noridianEligibilityFrontendPortalConfig = {
  id: "noridian",
  name: "Noridian",
  description: "Medicare eligibility verification through Noridian.",
  supportedPayers: ["Medicare"],
  projects: ["medrevenue", "apex"] as const,
} as const;
