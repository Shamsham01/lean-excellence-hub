import "server-only";

import { LEANAI_TERMINAL_ATTEMPT_MESSAGE } from "@/modules/leanai-context/assistant/constants";
import type { SupabaseClient } from "@supabase/supabase-js";

export async function recordAiRunProviderDispatch(
  supabase: SupabaseClient,
  runId: string,
): Promise<void> {
  const { error } = await supabase.rpc("record_ai_run_provider_dispatch", {
    target_ai_run_id: runId,
  });
  if (error) {
    throw error;
  }
}

/** Only the winning execution claim may dispatch a provider for the reserved run. */
export async function claimReservedAiRun(
  supabase: SupabaseClient,
  runId: string,
): Promise<void> {
  const { data, error } = await supabase.rpc("claim_ai_run_execution", {
    target_ai_run_id: runId,
  });
  if (error) throw error;
  if (data === "claimed") return;
  if (data === "in_progress") {
    throw new Error("This LeanAI request is already in progress.");
  }
  if (data === "completed") {
    throw new Error(
      "This LeanAI request was already completed. Start a new request to continue.",
    );
  }
  throw new Error(LEANAI_TERMINAL_ATTEMPT_MESSAGE);
}
