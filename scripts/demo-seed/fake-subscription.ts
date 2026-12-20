import type { SupabaseClient } from "@supabase/supabase-js";

/** Disposable local test/demo fixture only: no live billing or payment. */
export async function ensureLocalFakeAiSubscription(
  admin: SupabaseClient,
  apiUrl: string,
  organisationId: string,
) {
  if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(apiUrl).hostname)) {
    throw new Error("Fake AI billing fixtures require local Supabase");
  }
  const now = new Date();
  const { error } = await admin.rpc(
    "apply_organisation_subscription_snapshot",
    {
      target_organisation_id: organisationId,
      target_provider: "fake",
      target_customer_id: `cus_ai_fixture_${organisationId}`,
      target_subscription_id: `sub_ai_fixture_${organisationId}`,
      target_plan_code: "professional",
      target_billing_interval: "monthly",
      target_site_quantity: 10,
      target_price_id: "price_fake_ai_fixture",
      target_provider_status: "active",
      target_billing_state: "active",
      target_current_period_start: now.toISOString(),
      target_current_period_end: new Date(
        now.getTime() + 30 * 86400000,
      ).toISOString(),
      target_cancel_at_period_end: false,
      target_event_at: now.toISOString(),
    },
  );
  if (error) throw error;
}
