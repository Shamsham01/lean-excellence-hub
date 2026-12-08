/** Copy for the early-access page and its form. */
export const earlyAccessCopy = {
  access: {
    kicker: "30-day trial",
    title: "Get free access.",
    intro:
      "Start a 30-day Professional trial. Tell us about your organisation, then create your account and set up one site yourself. No card is required.",
    demoTitle: "Prefer to see it first?",
    submitting: "Sending…",
    successTitle: "Next, create your account.",
    successBody:
      "Create your account with this work email. You will set up one organisation and one site. No card is needed.",
    /** LAUNCH form-consent-copy.md: line under the submit button. */
    privacyNote:
      "We'll use your details to set up your 30-day trial and contact you about Lean Excellence Hub.",
  },
  fields: {
    fullName: { label: "Full name", placeholder: "Your full name" },
    workEmail: { label: "Work email", placeholder: "name@company.com" },
    company: { label: "Company", placeholder: "Company name" },
    role: { label: "Role or job title", placeholder: "e.g. CI Manager" },
    sites: { label: "Number of sites", placeholder: "e.g. 3" },
    employees: { label: "Number of employees", placeholder: "Choose a range" },
    ciAreas: { label: "Which CI areas interest you?" },
  },
} as const;
