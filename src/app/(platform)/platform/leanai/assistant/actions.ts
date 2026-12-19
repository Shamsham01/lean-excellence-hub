"use server";

import {
  loadLeanAiAssistantViewAction as loadView,
  loadLeanAiAssistantConversationAction as loadConversation,
  getLeanAiWorkspaceScopeAction as getScope,
  sendLeanAiAssistantMessage,
  applyLeanAiProposalAction as applyProposal,
  type AssistantChatInput,
  type AssistantChatResult,
} from "./assistant-service";

export type {
  AssistantViewResult,
  AssistantConversationResult,
  AssistantChatInput,
  AssistantChatResult,
  WorkspaceExpectedScope,
  WorkspaceRecordApproval,
} from "./assistant-service";

export async function loadLeanAiAssistantViewAction(
  input: Parameters<typeof loadView>[0],
) {
  return loadView(input);
}

export async function loadLeanAiAssistantConversationAction(
  input: Parameters<typeof loadConversation>[0],
) {
  return loadConversation(input);
}

export async function getLeanAiWorkspaceScopeAction() {
  return getScope();
}

export async function sendLeanAiAssistantMessageAction(
  input: AssistantChatInput,
): Promise<AssistantChatResult> {
  return sendLeanAiAssistantMessage(input);
}

/** Explicit click only. */
export async function applyLeanAiProposalAction(
  input: Parameters<typeof applyProposal>[0],
) {
  return applyProposal(input);
}
