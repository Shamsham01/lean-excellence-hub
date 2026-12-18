const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Where an expired trial asks the visitor to continue while live Stripe is off. */
export function trialContactHref() {
  const email = process.env.NEXT_PUBLIC_CONTACT_EMAIL?.trim() ?? "";
  if (EMAIL.test(email)) return `mailto:${email}`;
  return "/demo";
}
