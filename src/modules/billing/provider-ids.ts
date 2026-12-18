/** Synthetic trial snapshots must not be sent to Stripe or the fake provider. */
export function billingProviderIdForUse(
  id: string | null | undefined,
): string | null {
  const trimmed = id?.trim() ?? "";
  if (!trimmed || trimmed.startsWith("internal-trial:")) return null;
  return trimmed;
}

export function liveStripeCheckoutEnabled() {
  return process.env.STRIPE_SECRET_KEY?.startsWith("sk_live") === true;
}
