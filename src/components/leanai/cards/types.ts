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
  };

export type LeanAiStatus = CardIdentity & {
  kind: "status";
  title: string;
  description?: string;
  metrics?: readonly { label: string; value: string | number }[];
  link?: { label: string; href: string };
};

export type LeanAiAdaptiveCard = LeanAiChoice | LeanAiProposal | LeanAiStatus;

export type LeanAiChoiceAction =
  | { type: "choose"; optionId: string }
  | { type: "custom"; text: string }
  | { type: "skip" };
export type LeanAiProposalAction =
  { type: "approve" } | { type: "request-tweak" } | { type: "decline" };
export type LeanAiCardAction = LeanAiChoiceAction | LeanAiProposalAction;
export type LeanAiActionHandler<Action = LeanAiCardAction> = (
  action: Action,
) => void | Promise<void>;
