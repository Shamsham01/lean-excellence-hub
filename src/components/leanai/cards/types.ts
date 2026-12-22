import type {
  WorkspaceQuestionCard,
  WorkspaceRecordProposal,
} from "@/platform/ai/workspace-interactive";

type CardIdentity = { id: string };
type ActionState = { loading?: boolean; settled?: string };

export type LeanAiChoice = CardIdentity &
  ActionState & {
    kind: "choice";
    prompt: string;
    options: readonly {
      id: string;
      label: string;
      description?: string;
      recommended?: boolean;
    }[];
    allowCustom?: boolean;
    allowSkip?: boolean;
  };

export type LeanAiQuestions = CardIdentity &
  ActionState & {
    kind: "questions";
    questions: WorkspaceQuestionCard["questions"];
  };

export type WorkspaceOptionAnswer = {
  fieldKey: string;
  label: string;
  value: string;
};

export type RecordApproval = {
  token: string;
  turnId: string;
  proposalKey: string;
  preview: {
    title: string;
    target: string;
    changes: { label: string; value: string }[];
    note?: string;
  };
};

export type LeanAiProposal = CardIdentity &
  ActionState & {
    kind: "proposal";
    title: string;
    target: string;
    rows: readonly {
      label: string;
      value?: string;
      before?: string;
      after?: string;
    }[];
    why?: string;
    note?: string;
    error?: string;
    assessmentHref?: string;
    shopfloorHref?: string;
    scheduleHref?: string;
    suggestionReviewHref?: string;
    approval?: Omit<RecordApproval, "preview"> & {
      proposal: WorkspaceRecordProposal;
      sessionId: string;
      draftSuggestionId?: string;
      draftRetryToken?: string;
      unitRetryToken?: string;
      setupRetryToken?: string;
    };
  };

export type LeanAiStatus = CardIdentity & {
  kind: "status";
  title: string;
  description?: string;
  metrics?: readonly { label: string; value: string | number }[];
  link?: { label: string; href: string };
};

export type LeanAiAdaptiveCard =
  LeanAiChoice | LeanAiQuestions | LeanAiProposal | LeanAiStatus;

export type LeanAiChoiceAction =
  | { type: "choose"; optionId: string }
  | { type: "custom"; text: string }
  | { type: "skip" };
export type LeanAiProposalAction =
  { type: "approve" } | { type: "request-tweak" } | { type: "decline" };
export type LeanAiQuestionsAction = {
  type: "answer-questions";
  answers: { text: string; optionIndex?: number }[];
};
export type LeanAiCardAction =
  LeanAiChoiceAction | LeanAiProposalAction | LeanAiQuestionsAction;
export type LeanAiActionHandler<Action = LeanAiCardAction> = (
  action: Action,
) => void | Promise<void>;
