import { LEANAI_COST_CAP_MESSAGE } from "@/modules/billing/leanai-cost-cap-denial";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LeanAiAssistantView } from "@/modules/leanai-context/assistant/types";
import type {
  SiteSetupReadiness,
  SiteSetupStep,
} from "@/modules/leanai-context/workspace/site-setup-readiness-types";

const { send, apply, getScope, reload } = vi.hoisted(() => ({
  send: vi.fn(),
  apply: vi.fn(),
  getScope: vi.fn(),
  reload: vi.fn(),
}));
vi.mock("@/lib/navigation/reload-current-location", () => ({
  reloadCurrentLocation: reload,
}));
vi.mock("@/app/(platform)/platform/leanai/assistant/actions", () => ({
  sendLeanAiAssistantMessageAction: send,
  applyLeanAiProposalAction: apply,
  getLeanAiWorkspaceScopeAction: getScope,
}));

import { LeanAiWorkspace } from "@/components/leanai/leanai-workspace";

const view: LeanAiAssistantView = {
  organisationId: "org-a",
  membershipId: "member-a",
  organisation: { name: "Harbourfield" },
  capabilities: { webSearchEnabled: false },
  applicationAiAvailable: true,
  conversationAvailable: true,
  conversationUnavailableReason: null,
  conversationUnavailableCta: null,
  contextLabel: "Workspace",
  page: {
    module: "lean_ai",
    workflow: "lean_ai_workspace",
    route: "/platform/leanai",
    pageTitle: "LeanAI Workspace",
    authoringStep: null,
    entityValidated: false,
  },
  site: { mode: "site", activeSiteName: "Bodmin Bakery" },
  terminology: [],
  starterPrompts: [],
  summary: "",
  relevantState: {},
  allowedActions: [],
  fieldGuidance: [],
  guidanceFacts: [],
  recommendation: null,
  remainingSetup: [
    { key: "five_s", status: "blocked", reason: "Set up a site first." },
    { key: "sites", status: "incomplete", reason: "Add your area structure." },
  ],
};

const reply = {
  ok: true,
  sessionId: "session-1",
  externalSources: [],
  envelope: {
    message: "Here is a **draft**.",
    follow_up_prompts: ["Show the setup sequence"],
    suggested_next_step: {
      label: "Open structure",
      route: "/platform/settings/structure",
    },
    permission_note: null,
    proposal: {
      title: "Draft area name",
      target: "Organisation structure",
      rows: [{ label: "Name", before: "Line 1", value: "Assembly" }],
      why: "Use the name operators recognise.",
    },
  },
};

const structureStep: SiteSetupStep = {
  key: "site_structure",
  order: 1,
  scope: "site",
  label: "Site structure",
  status: "missing",
  count: 0,
  why: "Areas and lines are where other setup attaches.",
  route: "/platform/settings/structure",
  routeLabel: "Open organisation structure",
  canApplyInChat: true,
};

const blankSiteSetup: Extract<SiteSetupReadiness, { mode: "site" }> = {
  mode: "site",
  siteName: "Bodmin Bakery",
  steps: [
    structureStep,
    {
      ...structureStep,
      key: "org_ci_foundations",
      order: 3,
      label: "CI foundations",
      scope: "organisation",
      status: "restricted",
      canApplyInChat: false,
    },
  ],
  nextPrerequisite: structureStep,
  readyCount: 0,
  checkedCount: 1,
};

function mount(
  overrides: Partial<LeanAiAssistantView> = {},
  siteSetupReadiness: SiteSetupReadiness = blankSiteSetup,
  usageStatus?: "available" | "warning" | "reached",
) {
  return render(
    <LeanAiWorkspace
      view={{ ...view, ...overrides }}
      siteUnitId="site-a"
      siteSetupReadiness={siteSetupReadiness}
      usageStatus={usageStatus}
    />,
  );
}

async function ask(text: string, replyTitle = "Draft area name") {
  fireEvent.change(screen.getByRole("textbox", { name: "Ask LeanAI" }), {
    target: { value: text },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText(replyTitle);
}

describe("LeanAI Workspace", () => {
  beforeEach(() => {
    send.mockReset();
    apply.mockReset();
    getScope.mockReset();
    reload.mockReset();
    send.mockResolvedValue(reply);
  });
  afterEach(cleanup);

  it("warns at 80% without blocking Send", async () => {
    mount({}, blankSiteSetup, "warning");
    expect(screen.getByTestId("leanai-workspace-allowance")).toHaveTextContent(
      "Your organisation has used most of its LeanAI allowance",
    );
    await ask("Is the site set up?");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("disables Send at the cap without disabling the draft field", () => {
    mount({}, blankSiteSetup, "reached");
    const composer = screen.getByRole("textbox", { name: "Ask LeanAI" });
    fireEvent.change(composer, { target: { value: "Review my site" } });
    expect(composer).toHaveValue("Review my site");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(screen.getByTestId("leanai-workspace-allowance")).toHaveTextContent(
      LEANAI_COST_CAP_MESSAGE,
    );
    expect(send).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "keeps the draft and removes the refused bubble (attachments: %s)",
    async (withFile) => {
      const refusal = {
        ok: false,
        reason: "usage_limit",
        message: LEANAI_COST_CAP_MESSAGE,
      };
      send.mockResolvedValueOnce(refusal);
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          json: async () => refusal,
        }),
      );
      try {
        mount();
        if (withFile) {
          fireEvent.change(screen.getByTestId("leanai-workspace-attachments"), {
            target: {
              files: [
                new File(["item,count"], "defects.csv", { type: "text/csv" }),
              ],
            },
          });
          await screen.findByRole("button", { name: "Remove defects.csv" });
        }
        const draft = "Find overdue actions";
        const composer = screen.getByRole("textbox", { name: "Ask LeanAI" });
        fireEvent.change(composer, { target: { value: draft } });
        const submit = screen.getByRole("button", { name: "Send" });
        await waitFor(() => expect(submit).toBeEnabled());
        fireEvent.click(submit);
        expect(await screen.findByRole("alert")).toHaveTextContent(
          LEANAI_COST_CAP_MESSAGE,
        );
        expect(composer).toHaveValue(draft);
        expect(
          screen.queryByText(draft, { selector: "p" }),
        ).not.toBeInTheDocument();
        expect(
          screen.queryByRole("button", { name: "Retry" }),
        ).not.toBeInTheDocument();
        if (withFile)
          expect(
            screen.getByRole("button", { name: "Remove defects.csv" }),
          ).toBeInTheDocument();
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("sends attachment-only turns over multipart and retries the same files and key", async () => {
    const fetchTurn = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({ ok: false, message: "Try again." }),
      })
      .mockResolvedValueOnce({ json: async () => reply });
    vi.stubGlobal("fetch", fetchTurn);
    try {
      mount();
      const file = new File(["item,count\nB,4"], "defects.csv", {
        type: "text/csv",
      });
      fireEvent.change(screen.getByTestId("leanai-workspace-attachments"), {
        target: { files: [file] },
      });
      const submit = screen.getByRole("button", { name: "Send" });
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);
      await screen.findByText("Try again.");
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await screen.findByText("Draft area name");
      expect(send).not.toHaveBeenCalled();
      const keys = fetchTurn.mock.calls.map(([path, init]) => {
        expect(path).toBe("/api/leanai/workspace-turn");
        expect(init.body.get("files")).toMatchObject({
          name: "defects.csv",
          size: file.size,
        });
        const payload = JSON.parse(init.body.get("payload"));
        expect(payload.message).toBe("");
        return payload.idempotencyKey;
      });
      expect(keys).toHaveLength(2);
      expect(keys[0]).toBe(keys[1]);
      expect(
        screen.getByText("[Attached: defects.csv (CSV, 1 KB)]"),
      ).toBeVisible();
      expect(screen.queryByRole("list", { name: "Attached files" })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects unsupported attachments and lets the user remove a file", async () => {
    mount();
    const input = screen.getByTestId("leanai-workspace-attachments");
    fireEvent.change(input, {
      target: { files: [new File(["x"], "work.pdf")] },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "work.pdf is not supported.",
    );
    fireEvent.change(input, {
      target: { files: [new File(["x"], "work.txt")] },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Remove work.txt" }),
    );
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(send).not.toHaveBeenCalled();
  });

  it("sends a readable answer while keeping selected identifiers in structured data", async () => {
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        follow_up_prompts: ["Explore the next step", "Which category fits?"],
        question_card: {
          questions: [
            {
              id: "q1",
              prompt: "Which category?",
              field_key: "category_id",
              options: [{ label: "Safety", value: "hidden-category-id" }],
              allow_custom: false,
            },
          ],
        },
      },
    });
    mount();
    await ask("Help me submit a suggestion");
    expect(screen.queryByText("What would you like to do next?")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Safety" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[1]?.[0]).toMatchObject({
      message: "My answers: 1) Which category? → Safety",
      workspaceAnswers: [
        {
          fieldKey: "category_id",
          label: "Safety",
          value: "hidden-category-id",
        },
      ],
    });
    expect(screen.queryByText(/hidden-category-id/)).toBeNull();
  });

  it("preserves a long Step 30 answer within the existing composer limit", async () => {
    const longAnswer = "Check seal and record the measurement. "
      .repeat(25)
      .trim();
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        question_card: {
          questions: [
            {
              id: "q1",
              prompt: "What will be standardised?",
              field_key: "sustain_plan_standardised",
              options: [],
              allow_custom: true,
            },
          ],
        },
      },
    });
    mount();
    await ask("Save sustain plan for PS-0007");
    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value: longAnswer },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send answers" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[1]?.[0]).toMatchObject({
      message: "My answers: 1) What will be standardised? → " + longAnswer,
    });
  });

  it.each([true, false])(
    "preserves a long exact charter value via %s card or typed response",
    async (useCard) => {
      const value =
        "Save  the line: to - check? Thanks.\n".repeat(140) + "Please";
      const prompt = "What should the objective be?";
      send.mockResolvedValueOnce({
        ...reply,
        envelope: {
          ...reply.envelope,
          question_card: {
            questions: [
              {
                id: "q1",
                prompt,
                field_key: "project_charter_value",
                options: [],
                allow_custom: true,
              },
            ],
          },
        },
      });
      mount();
      await ask("Set the objective of PROJ-2026-0007", prompt);
      if (useCard) {
        fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
          target: { value },
        });
        fireEvent.click(screen.getByRole("button", { name: "Send answers" }));
      } else {
        await ask(value);
      }
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      expect(send.mock.calls[1]?.[0]).toMatchObject({
        message: useCard ? "My answers: 1) " + prompt + " → " + value : value,
      });
    },
  );
  it("uses two required success measure questions before showing one approval", async () => {
    const projectPrompt =
      "Which CI Project should I add the success measure to?";
    const namePrompt =
      "What should the success measure on PROJ-2026-0007 · Guard retrofit be called?";
    const recordProposal = {
      type: "project.add_metric",
      project_metric: {
        target: "PROJ-2026-0007",
        name: "Use standard work; check yield? thanks",
        unit: null,
        baseline: null,
        target_value: null,
      },
    };
    const questionReply = (
      field_key: string,
      prompt: string,
      options: Array<{ label: string; value: string }> = [],
      allow_custom = true,
    ) => ({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        question_card: {
          questions: [
            { id: "metric", prompt, field_key, options, allow_custom },
          ],
        },
      },
    });
    send.mockResolvedValueOnce(
      questionReply(
        "project_metric_target",
        projectPrompt,
        [{ label: "PROJ-2026-0007 · Guard retrofit", value: "PROJ-2026-0007" }],
        false,
      ),
    );
    send.mockResolvedValueOnce(
      questionReply("project_metric_name", namePrompt),
    );
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        record_proposal: recordProposal,
      },
      recordApproval: {
        turnId: "turn",
        proposalKey: "key",
        token: "signed",
        preview: {
          title: "Review success measure",
          target: "CI Project",
          changes: [
            { label: "Name", value: recordProposal.project_metric.name },
            { label: "Unit", value: "(not set)" },
            { label: "Baseline", value: "(not set)" },
            { label: "Target", value: "(not set)" },
          ],
          note: "This adds one success measure. It can be removed on the CI Project page until the project starts.",
        },
      },
    });
    mount();
    await ask("Add a success measure", projectPrompt);
    expect(
      screen.queryByRole("button", { name: "Approve & Add Measure" }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "PROJ-2026-0007 · Guard retrofit" }),
    );
    await screen.findByText(namePrompt);
    expect(
      screen.queryByRole("button", { name: "Approve & Add Measure" }),
    ).toBeNull();
    const value = recordProposal.project_metric.name;
    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
      target: { value },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send answers" }));
    await screen.findByRole("button", { name: "Approve & Add Measure" });
    expect(send.mock.calls[1]?.[0]).toMatchObject({
      message:
        "My answers: 1) " +
        projectPrompt +
        " → PROJ-2026-0007 · Guard retrofit",
    });
    expect(send.mock.calls[2]?.[0]).toMatchObject({
      message: "My answers: 1) " + namePrompt + " → " + value,
    });
    expect(
      screen.getByText(
        "Nothing is saved until you click Approve & Add Measure.",
      ),
    ).toBeVisible();
    expect(apply).not.toHaveBeenCalled();
  });

  it("only offers user-perspective follow-ups and opens a created record after explicit approval", async () => {
    send.mockResolvedValueOnce({
      ...reply,
      recordApproval: {
        token: "approval-signature",
        proposalKey: "proposal-key",
        turnId: "turn-1",
        preview: {
          title: "Record a safety action",
          target: "Actions",
          changes: [{ label: "Title", value: "Inspect guards" }],
        },
      },
      envelope: {
        ...reply.envelope,
        proposal: null,
        follow_up_prompts: [
          "Which site?",
          "Can you provide the site",
          "Explore safety actions",
        ],
        record_proposal: {
          type: "action.create",
          unit: null,
          suggestion: null,
          action: {
            title: "Inspect guards",
            description: null,
            priority: "normal",
            due_date: null,
            assignee_membership_id: null,
          },
          why: "Safety",
        },
      },
    });
    apply.mockResolvedValue({
      ok: true,
      recordType: "action",
      id: "action-1",
      label: "Inspect guards",
      href: "/platform/actions/action-1",
      workspaceRecordLinkToken: "signed-record-receipt",
    });
    mount();
    fireEvent.change(screen.getByRole("textbox", { name: "Ask LeanAI" }), {
      target: { value: "Create a safety action" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const approve = await screen.findByRole("button", {
      name: "Approve & Create",
    });
    expect(screen.queryByRole("button", { name: "Which site?" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Can you provide the site" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Explore safety actions" }),
    ).toBeVisible();
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(approve);
    fireEvent.click(approve);
    expect(
      await screen.findByRole("link", { name: "Open action" }),
    ).toHaveAttribute("href", "/platform/actions/action-1");
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]?.[0]).toMatchObject({
      sessionId: "session-1",
      turnId: "turn-1",
      proposalKey: "proposal-key",
      approvalToken: "approval-signature",
    });
    expect(screen.getByText("Created", { exact: true })).toBeVisible();
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        message: "I cannot edit that action from chat.",
        permission_note: "I cannot edit that action from chat!",
      },
    });
    await ask("Can I edit it?");
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: "session-1",
        workspaceRecordLinkTokens: ["signed-record-receipt"],
      }),
    );
    expect(
      screen.getAllByText(/I cannot edit that action from chat/),
    ).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    await ask("Can I edit it?");
    expect(send.mock.lastCall?.[0]).not.toHaveProperty(
      "workspaceRecordLinkTokens",
    );
  });

  it("shows the missing prerequisite of the active site without using organisation readiness", () => {
    mount();
    expect(screen.getByText("Bodmin Bakery")).toBeVisible();
    const setup = within(
      screen.getByRole("region", {
        name: "Site setup readiness · Bodmin Bakery",
      }),
    );
    expect(setup.getByText(/Next prerequisite: Site structure/)).toBeVisible();
    expect(setup.getAllByRole("term").map((node) => node.textContent)).toEqual([
      "Site structure (site)",
      "CI foundations (organisation)",
    ]);
    expect(setup.getByText("Missing")).toBeVisible();
    expect(setup.getByText("Restricted")).toBeVisible();
    expect(
      setup.getByRole("link", { name: "Open organisation structure" }),
    ).toHaveAttribute("href", "/platform/settings/structure");
    expect(
      setup.queryByText(/Add your area structure/),
    ).not.toBeInTheDocument();
    expect(
      setup.queryByText(/No outstanding setup steps/),
    ).not.toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });

  it("does not link to a setup screen outside the member's management scope", () => {
    const next = {
      ...structureStep,
      canApplyInChat: false,
      canOpenRoute: false as const,
    };
    mount(
      {},
      {
        ...blankSiteSetup,
        steps: [next],
        nextPrerequisite: next,
      },
    );
    expect(screen.getByText(/Next prerequisite: Site structure/)).toBeVisible();
    expect(
      screen.queryByRole("link", { name: "Open organisation structure" }),
    ).not.toBeInTheDocument();
  });

  it("explains that all-site setup requires selecting a specific site", () => {
    mount(
      { site: { mode: "all", activeSiteName: null } },
      {
        mode: "all",
        explanation:
          "Site setup is checked one site at a time. Choose a site in the site selector to see its setup order.",
      },
    );
    expect(
      screen.getByText(/Site setup is checked one site at a time/),
    ).toBeVisible();
    expect(
      screen.queryByText(/All checked setup steps/),
    ).not.toBeInTheDocument();
  });

  it("only calls checked steps ready when all checked steps are ready", () => {
    mount(
      {},
      {
        ...blankSiteSetup,
        steps: [{ ...structureStep, status: "ready", count: 1 }],
        nextPrerequisite: null,
        readyCount: 1,
        checkedCount: 1,
      },
    );
    expect(
      screen.getByText("All checked setup steps for Bodmin Bakery are ready."),
    ).toBeVisible();
    expect(screen.queryByText(/Next prerequisite/)).not.toBeInTheDocument();
  });

  it("reports restricted status rather than claiming setup is complete", () => {
    mount(
      {},
      {
        ...blankSiteSetup,
        steps: [
          { ...structureStep, status: "restricted", canApplyInChat: false },
        ],
        nextPrerequisite: null,
        checkedCount: 0,
      },
    );
    expect(
      screen.getByText(/setup steps are restricted for your account/),
    ).toBeVisible();
    expect(
      screen.queryByText(/All checked setup steps/),
    ).not.toBeInTheDocument();
  });

  it("retains a signed partial retry and names the areas created on approval", async () => {
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        record_proposal: {
          type: "unit.create",
          suggestion: null,
          action: null,
          unit: {
            parent: "active_site",
            units: [
              { name: "Packing", unit_type: "area" },
              { name: "Oven", unit_type: "area" },
            ],
          },
          why: "Create shop floor areas.",
        },
      },
      recordApproval: {
        turnId: "unit-turn",
        proposalKey: "unit-key",
        token: "initial-approval",
        preview: {
          title: "Review new areas for Bodmin Bakery",
          target: "Organisation structure",
          changes: [
            { label: "New units", value: "Packing (Area), Oven (Area)" },
          ],
        },
      },
    });
    apply
      .mockResolvedValueOnce({
        ok: false,
        message: "Packing created. Oven failed.",
        unitRetryToken: "signed-partial",
      })
      .mockResolvedValueOnce({
        ok: true,
        recordType: "unit",
        label: "Packing, Oven",
        href: "/platform/settings/structure",
      });
    mount();
    await ask("Set up these areas.", "Review new areas for Bodmin Bakery");
    const approve = await screen.findByRole("button", {
      name: "Approve & Create",
    });
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(approve);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Packing created. Oven failed.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Approve & Create" }));
    const created = within(
      await screen.findByRole("region", { name: "Areas created" }),
    );
    expect(created.getByText("Packing, Oven")).toBeVisible();
    expect(
      created.getByRole("link", { name: "Open organisation structure" }),
    ).toHaveAttribute("href", "/platform/settings/structure");
    expect(apply).toHaveBeenLastCalledWith(
      expect.objectContaining({
        approvalToken: "initial-approval",
        unitRetryToken: "signed-partial",
      }),
    );
  });

  it("renders schedule-specific approval and opens the created schedule", async () => {
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        record_proposal: {
          type: "schedule.create",
          suggestion: null,
          action: null,
          unit: null,
          setup: null,
          problem_solving_case: null,
          project: null,
          schedule: {
            activity_kind: "five_s",
            activity: "Workplace 5S",
            unit: "Line 2",
            title: null,
            frequency: "weekly",
            interval: null,
            weekdays: ["monday"],
            monthly_day: null,
            start_date: "2099-01-04",
            local_time: "09:00",
            all_day: false,
            end_date: null,
            owner: null,
            description: null,
          },
          why: "Weekly audit",
        },
      },
      recordApproval: {
        turnId: "turn",
        proposalKey: "key",
        token: "signed",
        preview: {
          title: "Review new schedule",
          target: "Schedule",
          changes: [{ label: "Repeats", value: "Weekly on monday" }],
        },
      },
    });
    apply.mockResolvedValueOnce({
      ok: true,
      recordType: "schedule",
      label: "Workplace 5S",
      href: "/platform/schedule/schedule-id",
    });
    mount();
    await ask("Schedule weekly 5S.", "Review new schedule");
    const button = await screen.findByRole("button", {
      name: "Approve & Schedule",
    });
    expect(apply).not.toHaveBeenCalled();
    expect(
      screen.getByText("Nothing is saved until you click Approve & Schedule."),
    ).toBeVisible();
    fireEvent.click(button);
    const created = within(
      await screen.findByRole("region", { name: "Schedule created" }),
    );
    expect(
      created.getByRole("link", { name: "Open schedule" }),
    ).toHaveAttribute("href", "/platform/schedule/schedule-id");
  });

  it.each(["updated", "deactivated", "reactivated"])(
    "renders schedule update status %s",
    async (state) => {
      send.mockResolvedValueOnce({
        ...reply,
        envelope: {
          ...reply.envelope,
          proposal: null,
          record_proposal: {
            type: "schedule.update",
            suggestion: null,
            action: null,
            unit: null,
            setup: null,
            problem_solving_case: null,
            project: null,
            schedule: {
              operation:
                state === "updated"
                  ? "update"
                  : state === "deactivated"
                    ? "deactivate"
                    : "reactivate",
              target: "Weekly 5S",
              target_unit: null,
              clear_end_date: false,
              clear_description: false,
              activity_kind: "five_s",
              activity: "Workplace 5S",
              unit: null,
              title: null,
              frequency: null,
              interval: null,
              weekdays: null,
              monthly_day: null,
              start_date: null,
              local_time: null,
              all_day: null,
              end_date: null,
              owner: null,
              description: null,
            },
            why: "Weekly audit",
          },
        },
        recordApproval: {
          turnId: "turn",
          proposalKey: "key",
          token: "signed",
          preview: {
            title: "Review new schedule",
            target: "Schedule",
            changes: [{ label: "Repeats", value: "Weekly on monday" }],
          },
        },
      });
      apply.mockResolvedValueOnce({
        ok: true,
        recordType: "schedule",
        scheduleUpdated: state,
        label: "Workplace 5S",
        href: "/platform/schedule/schedule-id",
      });
      mount();
      await ask("Schedule weekly 5S.", "Review new schedule");
      const button = await screen.findByRole("button", {
        name: "Approve & Update",
      });
      expect(apply).not.toHaveBeenCalled();
      expect(
        screen.getByText("Nothing is saved until you click Approve & Update."),
      ).toBeVisible();
      fireEvent.click(button);
      const created = within(
        await screen.findByRole("region", { name: "Schedule " + state }),
      );
      expect(
        created.getByRole("link", { name: "Open schedule" }),
      ).toHaveAttribute("href", "/platform/schedule/schedule-id");
    },
  );

  it("renders recognition approval and its direct status link", async () => {
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        record_proposal: {
          type: "recognition.award",
          suggestion: null,
          action: null,
          unit: null,
          setup: null,
          problem_solving_case: null,
          project: null,
          schedule: null,
          suggestion_review: null,
          recognition: {
            recipient: "Adriana",
            recognition_type: "Kaizen",
            title: "Thank you",
            message: "Great support",
            unit: null,
          },
          why: "Recognise the colleague",
        },
      },
      recordApproval: {
        turnId: "turn",
        proposalKey: "key",
        token: "signed",
        preview: {
          title: "Award recognition for Packing",
          target: "Recognition",
          changes: [{ label: "Recipient", value: "Adriana" }],
          note: "Recognition cannot be edited after it is awarded, and the recipient is notified.",
        },
      },
    });
    apply.mockResolvedValueOnce({
      ok: true,
      recordType: "recognition",
      label: "Thank you · Adriana",
      href: "/platform/recognition/award-id",
    });
    mount();
    await ask("Recognise Adriana.", "Award recognition for Packing");
    expect(apply).not.toHaveBeenCalled();
    expect(
      screen.getByText("Nothing is saved until you click Approve & Create."),
    ).toBeVisible();
    expect(
      screen.getByText(
        "Recognition cannot be edited after it is awarded, and the recipient is notified.",
      ),
    ).toBeVisible();
    fireEvent.click(
      await screen.findByRole("button", { name: "Approve & Create" }),
    );
    const created = within(
      await screen.findByRole("region", { name: "Recognition awarded" }),
    );
    expect(
      created.getByRole("link", { name: "Open recognition" }),
    ).toHaveAttribute("href", "/platform/recognition/award-id");
  });
  it("renders Suggestion implementation approval and status link", async () => {
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        record_proposal: {
          type: "suggestion.implement",
          suggestion: null,
          action: null,
          unit: null,
          setup: null,
          problem_solving_case: null,
          project: null,
          schedule: null,
          suggestion_review: null,
          recognition: null,
          suggestion_implementation: {
            target: "IDEA-0007",
            implementation_summary: null,
            employee_outcome: "Installed the board.",
          },
          why: "Mark implemented",
        },
      },
      recordApproval: {
        turnId: "turn",
        proposalKey: "key",
        token: "signed",
        preview: {
          title: "Mark Suggestion implemented for Packing",
          target: "Suggestion",
          changes: [{ label: "Status", value: "Accepted → Implemented" }],
          note: "The outcome is shared with the person who submitted the Suggestion.",
        },
      },
    });
    apply.mockResolvedValueOnce({
      ok: true,
      recordType: "suggestion",
      suggestionImplemented: true,
      label: "IDEA-0007 · Board",
      href: "/platform/suggestions/suggestion-id",
    });
    mount();
    await ask(
      "Mark IDEA-0007 implemented.",
      "Mark Suggestion implemented for Packing",
    );
    expect(apply).not.toHaveBeenCalled();
    expect(
      screen.getByText("Nothing is saved until you click Approve & Update."),
    ).toBeVisible();
    expect(
      screen.getByText(
        "The outcome is shared with the person who submitted the Suggestion.",
      ),
    ).toBeVisible();
    fireEvent.click(
      await screen.findByRole("button", { name: "Approve & Update" }),
    );
    const created = within(
      await screen.findByRole("region", { name: "Suggestion implemented" }),
    );
    expect(
      created.getByRole("link", { name: "Open suggestion" }),
    ).toHaveAttribute("href", "/platform/suggestions/suggestion-id");
  });
  it("renders linked Project approval and status link", async () => {
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        record_proposal: {
          type: "suggestion.create_project",
          suggestion: null,
          action: null,
          unit: null,
          setup: null,
          problem_solving_case: null,
          project: null,
          schedule: null,
          suggestion_review: null,
          recognition: null,
          suggestion_implementation: null,
          suggestion_project: { target: "IDEA-0007" },
          why: "Create project",
        },
      },
      recordApproval: {
        turnId: "turn",
        proposalKey: "key",
        token: "signed",
        preview: {
          title: "Create CI Project from Suggestion for Packing",
          target: "CI Projects",
          changes: [{ label: "Status", value: "Draft" }],
          note: "The Project is created as a draft and linked to the Suggestion. Open it to complete the charter.",
        },
      },
    });
    apply.mockResolvedValueOnce({
      ok: true,
      recordType: "project",
      label: "PROJ-0007",
      href: "/platform/projects/project-id",
    });
    mount();
    await ask(
      "Create a project from IDEA-0007.",
      "Create CI Project from Suggestion for Packing",
    );
    expect(apply).not.toHaveBeenCalled();
    expect(
      screen.getByText("Nothing is saved until you click Approve & Create."),
    ).toBeVisible();
    expect(
      screen.getByText(
        "The Project is created as a draft and linked to the Suggestion. Open it to complete the charter.",
      ),
    ).toBeVisible();
    fireEvent.click(
      await screen.findByRole("button", { name: "Approve & Create" }),
    );
    const created = within(
      await screen.findByRole("region", { name: "CI Project draft created" }),
    );
    expect(
      created.getByRole("link", { name: "Open CI Project" }),
    ).toHaveAttribute("href", "/platform/projects/project-id");
  });
  it("renders linked Action approval and status link", async () => {
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        record_proposal: {
          type: "suggestion.create_action",
          suggestion: null,
          action: null,
          unit: null,
          setup: null,
          problem_solving_case: null,
          project: null,
          schedule: null,
          suggestion_review: null,
          recognition: null,
          suggestion_implementation: null,
          suggestion_project: null,
          suggestion_action: {
            target: "IDEA-0007",
            title: null,
            description: null,
            due_date: null,
          },
          why: "Create action",
        },
      },
      recordApproval: {
        turnId: "turn",
        proposalKey: "key",
        token: "signed",
        preview: {
          title: "Create Action for Suggestion for Packing",
          target: "Actions",
          changes: [{ label: "Status", value: "Open" }],
          note: "The Action is linked to the Suggestion. Open it to assign an owner, add labels or a checklist.",
        },
      },
    });
    apply.mockResolvedValueOnce({
      ok: true,
      recordType: "action",
      label: "ACT-0007",
      href: "/platform/actions/action-id",
    });
    mount();
    await ask(
      "Create an action for IDEA-0007.",
      "Create Action for Suggestion for Packing",
    );
    expect(apply).not.toHaveBeenCalled();
    expect(
      screen.getByText("Nothing is saved until you click Approve & Create."),
    ).toBeVisible();
    expect(
      screen.getByText(
        "The Action is linked to the Suggestion. Open it to assign an owner, add labels or a checklist.",
      ),
    ).toBeVisible();
    fireEvent.click(
      await screen.findByRole("button", { name: "Approve & Create" }),
    );
    const created = within(
      await screen.findByRole("region", { name: "Action created" }),
    );
    expect(created.getByRole("link", { name: "Open action" })).toHaveAttribute(
      "href",
      "/platform/actions/action-id",
    );
  });
  it("renders Project Action approval and status link", async () => {
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        record_proposal: {
          type: "project.create_action",
          suggestion: null,
          action: null,
          unit: null,
          setup: null,
          problem_solving_case: null,
          project: null,
          schedule: null,
          suggestion_review: null,
          recognition: null,
          suggestion_implementation: null,
          suggestion_project: null,
          suggestion_action: null,
          project_benefit: null,
          project_action: {
            target: "PROJ-2026-0007",
            title: "Fit guard",
            description: null,
            due_date: null,
          },
          why: "Create action",
        },
      },
      recordApproval: {
        turnId: "turn",
        proposalKey: "key",
        token: "signed",
        preview: {
          title: "Create Action for CI Project for Packing",
          target: "Actions",
          changes: [{ label: "Status", value: "Open" }],
          note: "The Action is created inside the CI Project. Open it to assign an owner, add labels, a checklist or evidence.",
        },
      },
    });
    apply.mockResolvedValueOnce({
      ok: true,
      recordType: "action",
      label: "ACT-0007",
      href: "/platform/actions/action-id",
    });
    mount();
    await ask(
      "Create an action for PROJ-2026-0007: Fit guard.",
      "Create Action for CI Project for Packing",
    );
    expect(apply).not.toHaveBeenCalled();
    expect(
      screen.getByText("Nothing is saved until you click Approve & Create."),
    ).toBeVisible();
    expect(
      screen.getByText(
        "The Action is created inside the CI Project. Open it to assign an owner, add labels, a checklist or evidence.",
      ),
    ).toBeVisible();
    fireEvent.click(
      await screen.findByRole("button", { name: "Approve & Create" }),
    );
    const created = within(
      await screen.findByRole("region", { name: "Action created" }),
    );
    expect(created.getByRole("link", { name: "Open action" })).toHaveAttribute(
      "href",
      "/platform/actions/action-id",
    );
  });
  it("renders linked Benefit approval and status link", async () => {
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        record_proposal: {
          type: "project.create_benefit",
          suggestion: null,
          action: null,
          unit: null,
          setup: null,
          problem_solving_case: null,
          project: null,
          schedule: null,
          suggestion_review: null,
          recognition: null,
          suggestion_implementation: null,
          suggestion_project: null,
          suggestion_action: null,
          project_benefit: {
            target: "PROJ-2026-0007",
            benefit_class: "financial",
            benefit_type: "cost_avoidance",
            title: null,
            description: null,
          },
          why: "Create benefit",
        },
      },
      recordApproval: {
        turnId: "turn",
        proposalKey: "key",
        token: "signed",
        preview: {
          title: "Create Benefit for CI Project for Packing",
          target: "Benefits",
          changes: [{ label: "Status", value: "Draft" }],
          note: "The Benefit is linked to the CI Project as its primary source. Open the Benefit to complete the baseline and forecast.",
        },
      },
    });
    apply.mockResolvedValueOnce({
      ok: true,
      recordType: "benefit",
      label: "Guard saving",
      href: "/platform/benefits/benefit-id",
    });
    mount();
    await ask(
      "Create a financial Benefit for PROJ-2026-0007.",
      "Create Benefit for CI Project for Packing",
    );
    expect(apply).not.toHaveBeenCalled();
    expect(
      screen.getByText("Nothing is saved until you click Approve & Create."),
    ).toBeVisible();
    expect(
      screen.getByText(
        "The Benefit is linked to the CI Project as its primary source. Open the Benefit to complete the baseline and forecast.",
      ),
    ).toBeVisible();
    fireEvent.click(
      await screen.findByRole("button", { name: "Approve & Create" }),
    );
    const created = within(
      await screen.findByRole("region", { name: "Benefit draft created" }),
    );
    expect(created.getByRole("link", { name: "Open Benefit" })).toHaveAttribute(
      "href",
      "/platform/benefits/benefit-id",
    );
  });
  it.each([
    ["claimed", "Suggestion claimed"],
    ["review_started", "Suggestion review started"],
    ["approved", "Suggestion approved"],
    ["declined", "Suggestion declined"],
    ["parked", "Suggestion parked"],
    ["more_information_requested", "More information requested"],
  ])("renders Suggestion review %s", async (state, statusTitle) => {
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        record_proposal: {
          type: "suggestion.review",
          suggestion: null,
          action: null,
          unit: null,
          setup: null,
          problem_solving_case: null,
          project: null,
          schedule: null,
          suggestion_review: {
            operation: "claim",
            target: "IDEA-2026-0012",
            impact: null,
            effort: null,
            reviewer_notes: null,
            employee_feedback: null,
            implementation_recommendation: null,
          },
          why: "Review the idea",
        },
      },
      recordApproval: {
        turnId: "turn",
        proposalKey: "key",
        token: "signed",
        preview: {
          title: "Review Suggestion action",
          target: "Suggestion",
          changes: [{ label: "Result", value: "Claimed by you" }],
        },
      },
    });
    apply.mockResolvedValueOnce({
      ok: true,
      recordType: "suggestion",
      suggestionReviewed: state,
      label: "IDEA-2026-0012",
      href: "/platform/suggestions/suggestion-id",
    });
    mount();
    await ask("Claim the idea.", "Review Suggestion action");
    expect(apply).not.toHaveBeenCalled();
    expect(
      screen.getByText("Nothing is saved until you click Approve & Update."),
    ).toBeVisible();
    fireEvent.click(
      await screen.findByRole("button", { name: "Approve & Update" }),
    );
    const created = within(
      await screen.findByRole("region", { name: statusTitle }),
    );
    expect(
      created.getByRole("link", { name: "Open suggestion" }),
    ).toHaveAttribute("href", "/platform/suggestions/suggestion-id");
  });
  it("renders standalone Benefit approval and status link", async () => {
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        record_proposal: {
          type: "benefit.create_standalone",
          suggestion: null,
          action: null,
          unit: null,
          setup: null,
          problem_solving_case: null,
          project: null,
          schedule: null,
          suggestion_review: null,
          recognition: null,
          suggestion_implementation: null,
          suggestion_project: null,
          suggestion_action: null,
          project_action: null,
          project_benefit: null,
          standalone_benefit: {
            unit: null,
            benefit_class: "financial",
            benefit_type: "cost_avoidance",
            title: "Reduce scrap",
            description: null,
          },
          why: "Create benefit",
        },
      },
      recordApproval: {
        turnId: "turn",
        proposalKey: "key",
        token: "signed",
        preview: {
          title: "Create standalone Benefit for Packing",
          target: "Benefits",
          changes: [{ label: "Status", value: "Draft" }],
          note: "The Benefit is created as a standalone draft. Open it to change the unit, owner or category and to complete the baseline and forecast.",
        },
      },
    });
    apply.mockResolvedValueOnce({
      ok: true,
      recordType: "benefit",
      label: "Reduce scrap",
      href: "/platform/benefits/benefit-id",
    });
    mount();
    await ask(
      "Create a standalone financial Benefit called Reduce scrap.",
      "Create standalone Benefit for Packing",
    );
    expect(apply).not.toHaveBeenCalled();
    expect(
      screen.getByText("Nothing is saved until you click Approve & Create."),
    ).toBeVisible();
    expect(
      screen.getByText(
        "The Benefit is created as a standalone draft. Open it to change the unit, owner or category and to complete the baseline and forecast.",
      ),
    ).toBeVisible();
    fireEvent.click(
      await screen.findByRole("button", { name: "Approve & Create" }),
    );
    const created = within(
      await screen.findByRole("region", { name: "Benefit draft created" }),
    );
    expect(created.getByRole("link", { name: "Open Benefit" })).toHaveAttribute(
      "href",
      "/platform/benefits/benefit-id",
    );
  });
  it("renders containment approval and status link", async () => {
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        record_proposal: {
          type: "problem_solving.create_containment",
          suggestion: null,
          action: null,
          unit: null,
          setup: null,
          problem_solving_case: null,
          project: null,
          schedule: null,
          suggestion_review: null,
          recognition: null,
          suggestion_implementation: null,
          suggestion_project: null,
          suggestion_action: null,
          project_action: null,
          project_benefit: null,
          standalone_benefit: null,
          containment: {
            target: "PS-0007",
            description: "Quarantine the batch",
            rationale: null,
          },
          why: "Create benefit",
        },
      },
      recordApproval: {
        turnId: "turn",
        proposalKey: "key",
        token: "signed",
        preview: {
          title: "Add containment to PS-0007 for Packing",
          target: "Problem Solving",
          changes: [{ label: "Status", value: "Proposed" }],
          note: "The containment is added as proposed. Open the case to release it or raise a linked Action.",
        },
      },
    });
    apply.mockResolvedValueOnce({
      ok: true,
      recordType: "problem_solving_containment",
      label: "Quarantine the batch",
      href: "/platform/problem-solving/case-id",
    });
    mount();
    await ask(
      "Add containment to PS-0007: Quarantine the batch.",
      "Add containment to PS-0007 for Packing",
    );
    expect(apply).not.toHaveBeenCalled();
    expect(
      screen.getByText("Nothing is saved until you click Approve & Create."),
    ).toBeVisible();
    expect(
      screen.getByText(
        "The containment is added as proposed. Open the case to release it or raise a linked Action.",
      ),
    ).toBeVisible();
    fireEvent.click(
      await screen.findByRole("button", { name: "Approve & Create" }),
    );
    const created = within(
      await screen.findByRole("region", { name: "Containment added" }),
    );
    expect(
      created.getByRole("link", { name: "Open Problem Solving case" }),
    ).toHaveAttribute("href", "/platform/problem-solving/case-id");
  });
  it("renders current condition item approval and status link", async () => {
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        record_proposal: {
          type: "problem_solving.create_current_condition_item",
          suggestion: null,
          action: null,
          unit: null,
          setup: null,
          problem_solving_case: null,
          project: null,
          schedule: null,
          suggestion_review: null,
          recognition: null,
          suggestion_implementation: null,
          suggestion_project: null,
          suggestion_action: null,
          project_action: null,
          project_benefit: null,
          standalone_benefit: null,
          containment: null,
          current_condition_item: {
            target: "PS-0007",
            category: "observation",
            statement: "Seal leaks",
          },
          why: "Create benefit",
        },
      },
      recordApproval: {
        turnId: "turn",
        proposalKey: "key",
        token: "signed",
        preview: {
          title: "Add current condition item to PS-0007 for Packing",
          target: "Problem Solving",
          changes: [{ label: "Status", value: "Active (unverified)" }],
          note: "The current condition item is added as active and unverified.",
        },
      },
    });
    apply.mockResolvedValueOnce({
      ok: true,
      recordType: "problem_solving_current_condition_item",
      label: "Seal leaks",
      href: "/platform/problem-solving/case-id",
    });
    mount();
    await ask(
      "Add current condition item to PS-0007: Seal leaks.",
      "Add current condition item to PS-0007 for Packing",
    );
    expect(apply).not.toHaveBeenCalled();
    expect(
      screen.getByText("Nothing is saved until you click Approve & Create."),
    ).toBeVisible();
    expect(
      screen.getByText(
        "The current condition item is added as active and unverified.",
      ),
    ).toBeVisible();
    fireEvent.click(
      await screen.findByRole("button", { name: "Approve & Create" }),
    );
    const created = within(
      await screen.findByRole("region", {
        name: "Current condition item added",
      }),
    );
    expect(
      created.getByRole("link", { name: "Open Problem Solving case" }),
    ).toHaveAttribute("href", "/platform/problem-solving/case-id");
  });
  it("renders case activation approval and status link", async () => {
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        record_proposal: {
          type: "problem_solving.activate_case",
          suggestion: null,
          action: null,
          unit: null,
          setup: null,
          problem_solving_case: null,
          project: null,
          schedule: null,
          suggestion_review: null,
          recognition: null,
          suggestion_implementation: null,
          suggestion_project: null,
          suggestion_action: null,
          project_action: null,
          project_benefit: null,
          standalone_benefit: null,
          containment: null,
          current_condition_item: null,
          hypothesis: null,
          countermeasure: null,
          case_activation: { target: "PS-0007", method: "A3" },
          why: "Create benefit",
        },
      },
      recordApproval: {
        turnId: "turn",
        proposalKey: "key",
        token: "signed",
        preview: {
          title: "Activate PS-0007 for Packing",
          target: "Problem Solving",
          changes: [{ label: "Status", value: "Active" }],
          note: "The case will become active.",
        },
      },
    });
    apply.mockResolvedValueOnce({
      ok: true,
      recordType: "problem_solving_case_activation",
      label: "A3 · Define",
      href: "/platform/problem-solving/case-id",
    });
    mount();
    await ask("Activate PS-0007 using A3.", "Activate PS-0007 for Packing");
    expect(apply).not.toHaveBeenCalled();
    expect(
      screen.getByText("Nothing is saved until you click Approve & Update."),
    ).toBeVisible();
    expect(screen.getByText("The case will become active.")).toBeVisible();
    fireEvent.click(
      await screen.findByRole("button", { name: "Approve & Update" }),
    );
    const created = within(
      await screen.findByRole("region", {
        name: "Case activated",
      }),
    );
    expect(created.getByText("A3 · Define")).toBeVisible();
    expect(
      created.getByRole("link", { name: "Open Problem Solving case" }),
    ).toHaveAttribute("href", "/platform/problem-solving/case-id");
  });
  it("renders stage move approval and status link", async () => {
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        record_proposal: {
          type: "problem_solving.move_stage",
          suggestion: null,
          action: null,
          unit: null,
          setup: null,
          problem_solving_case: null,
          project: null,
          schedule: null,
          suggestion_review: null,
          recognition: null,
          suggestion_implementation: null,
          suggestion_project: null,
          suggestion_action: null,
          project_action: null,
          project_benefit: null,
          standalone_benefit: null,
          containment: null,
          current_condition_item: null,
          hypothesis: null,
          countermeasure: null,
          case_activation: null,
          stage_move: { target: "PS-0007", stage: "Analyze" },
          why: "Create benefit",
        },
      },
      recordApproval: {
        turnId: "turn",
        proposalKey: "key",
        token: "signed",
        preview: {
          title: "Move stage to PS-0007 for Packing",
          target: "Problem Solving",
          changes: [{ label: "Status", value: "Proposed" }],
          note: "The case stage changes only after approval.",
        },
      },
    });
    apply.mockResolvedValueOnce({
      ok: true,
      recordType: "problem_solving_stage_move",
      label: "Analyze",
      href: "/platform/problem-solving/case-id",
    });
    mount();
    await ask(
      "Move stage to PS-0007: Analyze.",
      "Move stage to PS-0007 for Packing",
    );
    expect(apply).not.toHaveBeenCalled();
    expect(
      screen.getByText("Nothing is saved until you click Approve & Update."),
    ).toBeVisible();
    expect(
      screen.getByText("The case stage changes only after approval."),
    ).toBeVisible();
    fireEvent.click(
      await screen.findByRole("button", { name: "Approve & Update" }),
    );
    const created = within(
      await screen.findByRole("region", {
        name: "Stage moved",
      }),
    );
    expect(
      created.getByRole("link", { name: "Open Problem Solving case" }),
    ).toHaveAttribute("href", "/platform/problem-solving/case-id");
  });
  it.each([
    [
      "create",
      "Approve & Create",
      "Hypothesis test created",
      "problem_solving_hypothesis_test_created",
    ],
    [
      "complete",
      "Approve & Update",
      "Hypothesis test completed",
      "problem_solving_hypothesis_test_completed",
    ],
    [
      "cancel",
      "Approve & Cancel Test",
      "Hypothesis test cancelled",
      "problem_solving_hypothesis_test_cancelled",
    ],
  ])(
    "renders hypothesis test %s approval and status",
    async (operation, button, title, recordType) => {
      const payload =
        operation === "create"
          ? {
              target: "PS-0007",
              hypothesis: "Seal leaks",
              test_question: "Check seal",
              expected_result: "Dry",
              method: "Inspect",
              owner: null,
              planned_date: null,
            }
          : operation === "complete"
            ? {
                target: "PS-0007",
                hypothesis: "Seal leaks",
                test: "Check seal",
                actual_result: "Wet",
                conclusion: "supports",
              }
            : {
                target: "PS-0007",
                hypothesis: "Seal leaks",
                test: "Check seal",
                reason: "No equipment",
              };
      send.mockResolvedValueOnce({
        ...reply,
        envelope: {
          ...reply.envelope,
          proposal: null,
          record_proposal: {
            type: `problem_solving.${operation}_hypothesis_test`,
            suggestion: null,
            action: null,
            unit: null,
            setup: null,
            problem_solving_case: null,
            project: null,
            schedule: null,
            suggestion_review: null,
            recognition: null,
            suggestion_implementation: null,
            suggestion_project: null,
            suggestion_action: null,
            project_benefit: null,
            project_action: null,
            standalone_benefit: null,
            containment: null,
            current_condition_item: null,
            hypothesis: null,
            countermeasure: null,
            case_activation: null,
            stage_move: null,
            problem_solving_action: null,
            hypothesis_test_create: operation === "create" ? payload : null,
            hypothesis_test_complete: operation === "complete" ? payload : null,
            hypothesis_test_cancel: operation === "cancel" ? payload : null,
            why: "Test a hypothesis",
          },
        },
        recordApproval: {
          turnId: "turn",
          proposalKey: "key",
          token: "signed",
          preview: {
            title: "Hypothesis test approval",
            target: "Problem Solving",
            changes: [{ label: "Test", value: "Check seal" }],
          },
        },
      });
      apply.mockResolvedValueOnce({
        ok: true,
        recordType,
        label:
          operation === "complete" ? "Check seal · Supports" : "Check seal",
        href: "/platform/problem-solving/case-id",
      });
      mount();
      await ask("Hypothesis test on PS-0007", "Hypothesis test approval");
      expect(apply).not.toHaveBeenCalled();
      expect(
        screen.getByText(`Nothing is saved until you click ${button}.`),
      ).toBeVisible();
      fireEvent.click(await screen.findByRole("button", { name: button }));
      const created = within(
        await screen.findByRole("region", { name: title }),
      );
      expect(
        created.getByRole("link", { name: "Open Problem Solving case" }),
      ).toHaveAttribute("href", "/platform/problem-solving/case-id");
      if (operation === "complete")
        expect(created.getByText("Check seal · Supports")).toBeVisible();
    },
  );
  it.each([
    [
      "verify_cause_hypothesis",
      "cause_verify",
      "hypothesis",
      "Cause verified",
      "Approve & Verify Cause",
    ],
    [
      "reject_cause_hypothesis",
      "cause_reject",
      "hypothesis",
      "Cause rejected",
      "Approve & Reject Cause",
    ],
    [
      "verify_current_condition_item",
      "current_condition_verify",
      "item",
      "Current condition item verified",
      "Approve & Verify Item",
    ],
    [
      "select_countermeasure",
      "countermeasure_select",
      "countermeasure",
      "Countermeasure selected",
      "Approve & Select Countermeasure",
    ],
    [
      "reject_countermeasure",
      "countermeasure_reject",
      "countermeasure",
      "Countermeasure rejected",
      "Approve & Reject Countermeasure",
    ],
    [
      "link_countermeasure_causes",
      "countermeasure_cause_links",
      "countermeasure",
      "Countermeasure causes linked",
      "Approve & Link Causes",
    ],
  ])(
    "renders decision %s with warning and explicit approval",
    async (op, key, selector, title, button) => {
      const proposal = {
        type: "problem_solving." + op,
        [key]: {
          target: "PS-0007",
          [selector]: "Seal leak",
          ...(key === "countermeasure_cause_links"
            ? { causes: ["Cause"] }
            : { rationale: "Measured evidence" }),
        },
      };
      send.mockResolvedValueOnce({
        ...reply,
        envelope: {
          ...reply.envelope,
          proposal: null,
          record_proposal: proposal,
        },
        recordApproval: {
          turnId: "turn",
          proposalKey: "key",
          token: "signed",
          preview: {
            title: "Review decision",
            target: "Problem Solving",
            changes: [{ label: "Case", value: "PS-0007" }],
            note: "This is a final decision.",
          },
        },
      });
      apply.mockResolvedValueOnce({
        ok: true,
        recordType: "problem_solving_" + key,
        label: "Seal leak",
        href: "/platform/problem-solving/case-id",
      });
      mount();
      await ask("Decision on PS-0007", "Review decision");
      expect(apply).not.toHaveBeenCalled();
      expect(screen.getByText("Review carefully:")).toBeVisible();
      expect(
        screen.getByText("This is a final decision.", { exact: false }),
      ).toBeVisible();
      expect(
        screen.getByText(`Nothing is saved until you click ${button}.`),
      ).toBeVisible();
      fireEvent.click(await screen.findByRole("button", { name: button }));
      const card = within(await screen.findByRole("region", { name: title }));
      expect(
        card.getByRole("link", { name: "Open Problem Solving case" }),
      ).toHaveAttribute("href", "/platform/problem-solving/case-id");
    },
  );

  it.each([
    [
      "update_problem_solving_problem_statement",
      "problem_statement_update",
      "Problem statement updated",
      "Approve & Update Problem Statement",
    ],
    [
      "update_problem_solving_target_condition",
      "target_condition_update",
      "Target condition updated",
      "Approve & Update Target Condition",
    ],
    [
      "upsert_problem_solving_sustain_plan",
      "sustain_plan_upsert",
      "Sustain plan saved",
      "Approve & Save Sustain Plan",
    ],
    [
      "create_problem_solving_lessons_learned",
      "lessons_learned_create",
      "Lessons learned recorded",
      "Approve & Record Lessons Learned",
    ],
    [
      "close_problem_solving_case",
      "case_close",
      "Case closed",
      "Approve & Close Case",
    ],
  ])(
    "renders case change %s with explicit approval",
    async (op, key, title, button) => {
      const proposal = {
        type: "problem_solving." + op,
        [key]: { target: "PS-0007" },
      };
      const note =
        op === "close_problem_solving_case"
          ? "This will close the case. Its problem statement, target condition and sustain plan can no longer be changed, and the case workspace will disable further editing."
          : "Only the approved fields will change.";
      send.mockResolvedValueOnce({
        ...reply,
        envelope: {
          ...reply.envelope,
          proposal: null,
          record_proposal: proposal,
        },
        recordApproval: {
          turnId: "turn",
          proposalKey: "key",
          token: "signed",
          preview: {
            title: "Review case change",
            target: "Problem Solving",
            changes: [
              {
                label: "Case field",
                value: "Updated value",
                before: "Previous value",
                after: "Updated value",
              },
            ],
            note,
          },
        },
      });
      apply.mockResolvedValueOnce({
        ok: true,
        recordType: "problem_solving_" + key,
        label: "PS-0007",
        href: "/platform/problem-solving/case-id",
      });
      mount();
      await ask("Change PS-0007", "Review case change");
      expect(apply).not.toHaveBeenCalled();
      expect(screen.getByText("Before: Previous value")).toBeVisible();
      expect(screen.getByText("After: Updated value")).toBeVisible();
      expect(screen.getByText("Review carefully:")).toBeVisible();
      expect(screen.getByText(note, { exact: false })).toBeVisible();
      expect(
        screen.getByText(`Nothing is saved until you click ${button}.`),
      ).toBeVisible();
      fireEvent.click(await screen.findByRole("button", { name: button }));
      const card = within(await screen.findByRole("region", { name: title }));
      expect(
        card.getByRole("link", { name: "Open Problem Solving case" }),
      ).toHaveAttribute("href", "/platform/problem-solving/case-id");
    },
  );

  it.each([
    [
      "start_five_s_audit",
      "five_s_audit_start",
      "five_s_audit",
      "5S audit started",
      "Approve & Start 5S Audit",
    ],
    [
      "upsert_five_s_audit_answer",
      "five_s_answer_upsert",
      "five_s_audit_answer",
      "5S answer saved",
      "Approve & Save 5S Answer",
    ],
    [
      "create_five_s_finding",
      "five_s_finding_create",
      "five_s_audit_finding",
      "5S finding recorded",
      "Approve & Record 5S Finding",
    ],
    [
      "create_five_s_action",
      "five_s_action_create",
      "five_s_audit_action",
      "5S action created",
      "Approve & Create 5S Action",
    ],
    [
      "complete_five_s_audit",
      "five_s_audit_complete",
      "five_s_audit_completed",
      "5S audit completed",
      "Approve & Complete 5S Audit",
    ],
  ])(
    "renders 5S operation %s with separate approval",
    async (op, key, recordType, title, button) => {
      const proposal = { type: "five_s." + op, [key]: { target: "Packing" } };
      const note =
        op === "complete_five_s_audit"
          ? "This will complete the 5S audit and save its final score. The completed audit's answers, findings, actions and evidence can no longer be changed."
          : "Only approved values will be saved.";
      send.mockResolvedValueOnce({
        ...reply,
        envelope: {
          ...reply.envelope,
          proposal: null,
          record_proposal: proposal,
        },
        recordApproval: {
          turnId: "turn",
          proposalKey: "key",
          token: "signed",
          preview: {
            title: "Review 5S audit",
            target: "5S",
            changes: [
              {
                label: "Question",
                value: "Changed",
                before: "Not answered",
                after: "4",
              },
            ],
            note,
          },
        },
      });
      apply.mockResolvedValueOnce({
        ok: true,
        recordType,
        label:
          recordType === "five_s_audit_completed" ? "Packing · 87%" : "Packing",
        href: "/platform/5s/audits/audit-id",
      });
      mount();
      await ask("5S audit request", "Review 5S audit");
      expect(apply).not.toHaveBeenCalled();
      expect(screen.getByText("Before: Not answered")).toBeVisible();
      expect(screen.getByText("After: 4")).toBeVisible();
      expect(screen.getByText("Review carefully:")).toBeVisible();
      expect(screen.getByText(note, { exact: false })).toBeVisible();
      expect(
        screen.getByText(`Nothing is saved until you click ${button}.`),
      ).toBeVisible();
      fireEvent.click(await screen.findByRole("button", { name: button }));
      const card = within(await screen.findByRole("region", { name: title }));
      if (recordType === "five_s_audit_completed")
        expect(card.getByText("Packing · 87%")).toBeVisible();
      expect(card.getByRole("link", { name: "Open 5S audit" })).toHaveAttribute(
        "href",
        "/platform/5s/audits/audit-id",
      );
    },
  );

  it.each(["cancel", "replay", "no overall score"])(
    "handles Maturity status %s",
    async (scenario) => {
      const proposal = {
        type: "maturity.complete_self_assessment",
        maturity_self_complete: { target: "self" },
      };
      send.mockResolvedValueOnce({
        ...reply,
        envelope: {
          ...reply.envelope,
          proposal: null,
          record_proposal: proposal,
        },
        recordApproval: {
          turnId: "turn",
          proposalKey: "proposal",
          token: "signed",
          preview: {
            title: "Review Maturity completion",
            target: "Maturity",
            changes: [],
          },
        },
      });
      mount();
      await ask("Complete my self-assessment", "Review Maturity completion");
      const name = "Approve & Complete Self-Assessment";
      if (scenario === "cancel") {
        send.mockResolvedValueOnce({
          ...reply,
          envelope: {
            ...reply.envelope,
            proposal: null,
            message: "Maturity request cancelled.",
          },
        });
        await ask("Cancel", "Maturity request cancelled.");
        expect(screen.queryByRole("button", { name })).toBeNull();
        expect(apply).not.toHaveBeenCalled();
        return;
      }
      const completionSummary =
        scenario === "replay"
          ? "Saved self-assessment score: 3.5"
          : "No overall score was saved.";
      apply.mockResolvedValueOnce({
        ok: true,
        recordType: "maturity_self_assessment_completed",
        alreadyCreated: scenario === "replay",
        label: "Self assessment",
        completionSummary,
        warning: "Review the saved result.",
        href: "/platform/maturity/assessments/test",
      });
      fireEvent.click(await screen.findByRole("button", { name }));
      const region = await screen.findByRole("region", {
        name: "Self-assessment completed",
      });
      expect(region).toHaveTextContent(completionSummary);
      expect(region).toHaveTextContent("Review the saved result.");
    },
  );
  it.each([
    [
      "submit_charter",
      "project_lifecycle",
      "project_charter_submitted",
      "Project charter submitted",
      "Approve & Submit Charter",
    ],
    [
      "approve",
      "project_lifecycle",
      "project_approved",
      "Project approved",
      "Approve & Approve Project",
    ],
    [
      "start",
      "project_lifecycle",
      "project_started",
      "Project started",
      "Approve & Start Project",
    ],
    [
      "return_to_draft",
      "project_lifecycle",
      "project_returned_to_draft",
      "Project returned to draft",
      "Approve & Return to Draft",
    ],
    [
      "edit_charter",
      "project_charter",
      "project_charter_updated",
      "Project charter updated",
      "Approve & Update Charter",
    ],
    [
      "add_metric",
      "project_metric",
      "project_metric_added",
      "Success measure added",
      "Approve & Add Measure",
    ],
    [
      "remove_session_participant",
      "training_participant",
      "training_participant_removed",
      "Training participant removed",
      "Approve & Remove Participant",
    ],
    [
      "add_session_participant",
      "training_participant",
      "training_participant_added",
      "Training participant added",
      "Approve & Add Participant",
    ],
    [
      "record_measurement",
      "project_measurement",
      "project_measurement_recorded",
      "Measurement recorded",
      "Approve & Record Measurement",
    ],
    [
      "submit_forecast",
      "benefit_lifecycle",
      "benefit_forecast_submitted",
      "Benefit forecast submitted",
      "Approve & Submit Forecast",
    ],
    [
      "start_realisation",
      "benefit_lifecycle",
      "benefit_realisation_started",
      "Benefit realisation started",
      "Approve & Start Realisation",
    ],
    [
      "mark_realised",
      "benefit_lifecycle",
      "benefit_marked_realised",
      "Benefit marked realised",
      "Approve & Mark Realised",
    ],
    [
      "return_to_draft",
      "benefit_lifecycle",
      "benefit_returned_to_draft",
      "Benefit returned to draft",
      "Approve & Return Benefit to Draft",
    ],
    [
      "withdraw",
      "benefit_lifecycle",
      "benefit_withdrawn",
      "Benefit withdrawn",
      "Approve & Withdraw Benefit",
    ],
    [
      "cancel",
      "benefit_lifecycle",
      "benefit_cancelled",
      "Benefit cancelled",
      "Approve & Cancel Benefit",
    ],
    [
      "hold",
      "project_lifecycle",
      "project_held",
      "Project put on hold",
      "Approve & Put On Hold",
    ],
    [
      "resume",
      "project_lifecycle",
      "project_resumed",
      "Project resumed",
      "Approve & Resume Project",
    ],
    [
      "complete",
      "project_lifecycle",
      "project_completed",
      "Project completed",
      "Approve & Complete Project",
    ],
    [
      "cancel",
      "project_lifecycle",
      "project_cancelled",
      "Project cancelled",
      "Approve & Cancel Project",
    ],
    [
      "assign_team_member",
      "project_team_member_assign",
      "project_team_member_assigned",
      "Project team member added",
      "Approve & Add Team Member",
    ],
    [
      "complete_phase",
      "project_phase_complete",
      "project_phase_completed",
      "Project phase completed",
      "Approve & Complete Phase",
    ],
  ])(
    "renders CI Project operation %s with explicit approval",
    async (op, key, recordType, title, button) => {
      const proposal = {
        type:
          (key === "training_participant"
            ? "training."
            : key === "benefit_lifecycle"
              ? "benefit."
              : "project.") + op,
        [key]:
          key === "training_participant"
            ? { session: "Fire safety", person: "Sam Jones" }
            : {
                target: "Yield improvement",
                ...(key === "project_lifecycle" || key === "benefit_lifecycle"
                  ? { action: op }
                  : key === "project_charter"
                    ? { field: "objective", value: "Cut scrap." }
                    : key === "project_metric"
                      ? {
                          name: "Yield per shift",
                          unit: "kg",
                          baseline: "-4.50",
                          target_value: null,
                        }
                      : key === "project_measurement"
                        ? {
                            measure: "Yield per shift",
                            value: "-4.50",
                            measured_on: null,
                          }
                        : {}),
              },
      };
      const lifecycleNote =
        op === "remove_session_participant"
          ? "The person can be restored with the status dropdown on the training session page."
          : op === "record_measurement"
            ? "A recorded measurement cannot be edited or removed afterwards."
            : key === "benefit_lifecycle" && op === "return_to_draft"
              ? "Active validation assignments are closed, and a submitted forecast returns to draft."
              : key === "benefit_lifecycle" && op === "withdraw"
                ? "Withdrawing a Benefit is final. It cannot be undone from chat or on the Benefit page."
                : key === "benefit_lifecycle" && op === "cancel"
                  ? "Cancelling a Benefit is final. It cannot be undone from chat or on the Benefit page."
                  : undefined;
      send.mockResolvedValueOnce({
        ...reply,
        envelope: {
          ...reply.envelope,
          proposal: null,
          record_proposal: proposal,
        },
        recordApproval: {
          turnId: "turn",
          proposalKey: "key",
          token: "signed",
          preview: {
            title: "Review CI Project",
            target: "CI Projects",
            changes:
              op === "remove_session_participant"
                ? [{ label: "Status after removal", value: "Cancelled" }]
                : [{ label: "Project", value: "Yield improvement" }],
            ...(lifecycleNote ? { note: lifecycleNote } : {}),
          },
        },
      });
      apply.mockResolvedValueOnce({
        ok: true,
        recordType,
        label: "Yield improvement",
        ...(op === "submit_forecast"
          ? { warning: "The receipt cannot prove who submitted it." }
          : {}),
        href:
          key === "training_participant"
            ? "/platform/training/sessions/test"
            : key === "benefit_lifecycle"
              ? "/platform/benefits/test"
              : "/platform/projects/test",
      });
      mount();
      await ask("CI Project request", "Review CI Project");
      expect(apply).not.toHaveBeenCalled();
      expect(
        screen.getByText(`Nothing is saved until you click ${button}.`),
      ).toBeVisible();
      if (lifecycleNote) expect(screen.getByText(lifecycleNote)).toBeVisible();
      if (op === "remove_session_participant") {
        expect(screen.getByText("Status after removal")).toBeVisible();
        expect(screen.getByText("Cancelled")).toBeVisible();
      }
      fireEvent.click(await screen.findByRole("button", { name: button }));
      const region = await screen.findByRole("region", { name: title });
      const card = within(region);
      if (op === "submit_forecast")
        expect(region).toHaveTextContent(
          "The receipt cannot prove who submitted it.",
        );
      expect(
        card.getByRole("link", {
          name:
            key === "training_participant"
              ? "Open training session"
              : key === "benefit_lifecycle"
                ? "Open Benefit"
                : "Open CI Project",
        }),
      ).toHaveAttribute(
        "href",
        key === "training_participant"
          ? "/platform/training/sessions/test"
          : key === "benefit_lifecycle"
            ? "/platform/benefits/test"
            : "/platform/projects/test",
      );
    },
  );
  it("keeps the old measurement card for a note and settles it only when replaced", async () => {
    const proposal = {
      type: "project.record_measurement",
      project_measurement: {
        target: "Guard retrofit",
        measure: "Scrap",
        value: "4.50",
        measured_on: null,
      },
    };
    const approval = (value: string, message: string) => ({
      ...reply,
      envelope: {
        ...reply.envelope,
        message,
        proposal: null,
        record_proposal: {
          ...proposal,
          project_measurement: { ...proposal.project_measurement, value },
        },
      },
      recordApproval: {
        turnId: "turn-" + value,
        proposalKey: "key-" + value,
        token: "signed",
        preview: {
          title: "Review measurement " + value,
          target: "CI Project",
          changes: [{ label: "Measured value", value }],
        },
      },
    });
    send.mockResolvedValueOnce(approval("4.50", "Review measurement"));
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        message:
          "Notes on measurements are added on the CI Project page. The pending measurement has no note.",
      },
    });
    send.mockResolvedValueOnce(
      approval(
        "5.50",
        "The new measurement proposal replaces your previous proposal.",
      ),
    );
    mount();
    await ask("Record a measurement", "Review measurement 4.50");
    const old = await screen.findByRole("region", {
      name: "Review measurement 4.50",
    });
    await ask(
      "Add a note: checked",
      "Notes on measurements are added on the CI Project page. The pending measurement has no note.",
    );
    expect(
      within(old).getByRole("button", { name: "Approve & Record Measurement" }),
    ).toBeEnabled();
    await ask("5.50", "Review measurement 5.50");
    expect(within(old).getByText("Replaced")).toBeVisible();
    expect(
      within(old).queryByRole("button", {
        name: "Approve & Record Measurement",
      }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Approve & Record Measurement" }),
    ).toBeEnabled();
    expect(apply).not.toHaveBeenCalled();
  });
  it.each([
    [
      "start_maturity_assessment",
      "maturity_assessment_start",
      "maturity_assessment_started",
      "Maturity assessment started",
      "Approve & Start Maturity Assessment",
    ],
    [
      "upsert_maturity_assessment_answer",
      "maturity_answer_upsert",
      "maturity_assessment_answer",
      "Maturity answer saved",
      "Approve & Save Maturity Answer",
    ],
    [
      "upsert_maturity_assessment_note",
      "maturity_note_upsert",
      "maturity_assessment_note",
      "Maturity note saved",
      "Approve & Save Maturity Note",
    ],
    [
      "create_maturity_action",
      "maturity_action_create",
      "maturity_assessment_action",
      "Maturity action created",
      "Approve & Create Maturity Action",
    ],
    [
      "complete_self_assessment",
      "maturity_self_complete",
      "maturity_self_assessment_completed",
      "Self-assessment completed",
      "Approve & Complete Self-Assessment",
    ],
    [
      "submit_maturity_assessment",
      "maturity_formal_submit",
      "maturity_assessment_submitted",
      "Maturity assessment submitted",
      "Approve & Submit Maturity Assessment",
    ],
  ])(
    "renders Maturity operation %s with separate approval",
    async (op, key, recordType, title, button) => {
      const proposal = { type: "maturity." + op, [key]: { target: "Packing" } };
      const note =
        op === "complete_self_assessment"
          ? "This will complete the self-assessment and calculate its scores. Completed self-assessments cannot be edited. This does not publish an official result."
          : "Only approved values will be saved.";
      send.mockResolvedValueOnce({
        ...reply,
        envelope: {
          ...reply.envelope,
          proposal: null,
          record_proposal: proposal,
        },
        recordApproval: {
          turnId: "turn",
          proposalKey: "key",
          token: "signed",
          preview: {
            title: "Review Maturity assessment",
            target: "Maturity",
            changes: [
              {
                label: "Question",
                value: "Changed",
                before: "Not answered",
                after: "4",
              },
            ],
            note,
          },
        },
      });
      apply.mockResolvedValueOnce({
        ok: true,
        recordType,
        label: "Self assessment · Packing",
        completionSummary:
          recordType === "maturity_self_assessment_completed"
            ? "Saved score 2c16534f-5ab5-4646-baca-50acf943b48c"
            : null,
        href: "/platform/maturity/assessments/test",
      });
      mount();
      await ask("Maturity assessment request", "Review Maturity assessment");
      expect(apply).not.toHaveBeenCalled();
      expect(screen.getByText("Before: Not answered")).toBeVisible();
      expect(screen.getByText("After: 4")).toBeVisible();
      expect(screen.getByText("Review carefully:")).toBeVisible();
      expect(screen.getByText(note, { exact: false })).toBeVisible();
      expect(
        screen.getByText(`Nothing is saved until you click ${button}.`),
      ).toBeVisible();
      fireEvent.click(await screen.findByRole("button", { name: button }));
      const card = within(await screen.findByRole("region", { name: title }));
      if (recordType === "maturity_self_assessment_completed") {
        expect(
          card.getByText("Self assessment · Packing Saved score [redacted]", {
            exact: false,
          }),
        ).toBeVisible();
      }
      expect(
        card.getByRole("link", { name: "Open Maturity assessment" }),
      ).toHaveAttribute("href", "/platform/maturity/assessments/test");
    },
  );

  it.each([
    [
      "start_gemba_walk",
      "gemba_walk_start",
      "gemba_walk",
      "Gemba walk started",
      "Approve & Start Gemba Walk",
    ],
    [
      "upsert_gemba_walk_answer",
      "gemba_answer_upsert",
      "gemba_walk_answer",
      "Gemba answer saved",
      "Approve & Save Gemba Answer",
    ],
    [
      "create_gemba_observation",
      "gemba_observation_create",
      "gemba_walk_observation",
      "Gemba observation recorded",
      "Approve & Record Gemba Observation",
    ],
    [
      "create_gemba_action",
      "gemba_action_create",
      "gemba_walk_action",
      "Gemba action created",
      "Approve & Create Gemba Action",
    ],
    [
      "complete_gemba_walk",
      "gemba_walk_complete",
      "gemba_walk_completed",
      "Gemba walk completed",
      "Approve & Complete Gemba Walk",
    ],
  ])(
    "renders Gemba operation %s with separate approval",
    async (op, key, recordType, title, button) => {
      const proposal = { type: "gemba." + op, [key]: { target: "Packing" } };
      const note =
        op === "complete_gemba_walk"
          ? "This will complete the Gemba walk. Completed walks cannot be edited."
          : "Only approved values will be saved.";
      send.mockResolvedValueOnce({
        ...reply,
        envelope: {
          ...reply.envelope,
          proposal: null,
          record_proposal: proposal,
        },
        recordApproval: {
          turnId: "turn",
          proposalKey: "key",
          token: "signed",
          preview: {
            title: "Review Gemba walk",
            target: "Gemba",
            changes: [
              {
                label: "Question",
                value: "Changed",
                before: "Not answered",
                after: "4",
              },
            ],
            note,
          },
        },
      });
      apply.mockResolvedValueOnce({
        ok: true,
        recordType,
        label: "Daily Gemba · Packing",
        completionSummary:
          recordType === "gemba_walk_completed"
            ? "Shift notes 2c16534f-5ab5-4646-baca-50acf943b48c"
            : null,
        href: "/platform/gemba/walks/walk-id",
      });
      mount();
      await ask("Gemba walk request", "Review Gemba walk");
      expect(apply).not.toHaveBeenCalled();
      expect(screen.getByText("Before: Not answered")).toBeVisible();
      expect(screen.getByText("After: 4")).toBeVisible();
      expect(screen.getByText("Review carefully:")).toBeVisible();
      expect(screen.getByText(note, { exact: false })).toBeVisible();
      expect(
        screen.getByText(`Nothing is saved until you click ${button}.`),
      ).toBeVisible();
      fireEvent.click(await screen.findByRole("button", { name: button }));
      const card = within(await screen.findByRole("region", { name: title }));
      if (recordType === "gemba_walk_completed") {
        expect(
          card.getByText(
            "Daily Gemba · Packing Summary: Shift notes [redacted]",
            { exact: false },
          ),
        ).toBeVisible();
      }
      expect(
        card.getByRole("link", { name: "Open Gemba walk" }),
      ).toHaveAttribute("href", "/platform/gemba/walks/walk-id");
    },
  );

  it.each([null, "", "   ", "null"])(
    "renders completed Gemba walk without an empty Summary: %s",
    async (completionSummary) => {
      const proposal = {
        type: "gemba.complete_gemba_walk",
        gemba_walk_complete: { target: "Packing", summary: null },
      };
      send.mockResolvedValueOnce({
        ...reply,
        envelope: {
          ...reply.envelope,
          proposal: null,
          record_proposal: proposal,
        },
        recordApproval: {
          turnId: "turn",
          proposalKey: "key",
          token: "signed",
          preview: { title: "Complete walk", target: "Gemba", changes: [] },
        },
      });
      apply.mockResolvedValueOnce({
        ok: true,
        recordType: "gemba_walk_completed",
        label: "Daily Gemba · Packing",
        completionSummary,
        href: "/platform/gemba/walks/walk-id",
      });
      mount();
      await ask("Complete Packing walk", "Complete walk");
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Approve & Complete Gemba Walk",
        }),
      );
      const card = within(
        await screen.findByRole("region", { name: "Gemba walk completed" }),
      );
      expect(card.getByText("Daily Gemba · Packing")).toBeVisible();
      expect(card.queryByText(/Summary:|null/)).not.toBeInTheDocument();
    },
  );

  it("renders linked action approval and status link", async () => {
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        record_proposal: {
          type: "problem_solving.create_action",
          suggestion: null,
          action: null,
          unit: null,
          setup: null,
          problem_solving_case: null,
          project: null,
          schedule: null,
          suggestion_review: null,
          recognition: null,
          suggestion_implementation: null,
          suggestion_project: null,
          suggestion_action: null,
          project_action: null,
          project_benefit: null,
          standalone_benefit: null,
          containment: null,
          current_condition_item: null,
          hypothesis: null,
          countermeasure: null,
          case_activation: null,
          stage_move: null,
          problem_solving_action: {
            target: "PS-0007",
            title: "Replace seal",
            description: null,
            expected_result: null,
            context_role: null,
            linked_item: null,
            priority: null,
            due_date: null,
            assignee: null,
          },
          why: "Create linked action",
        },
      },
      recordApproval: {
        turnId: "turn",
        proposalKey: "key",
        token: "signed",
        preview: {
          title: "Add linked action to PS-0007 for Packing",
          target: "Problem Solving",
          changes: [{ label: "Status", value: "Open" }],
          note: "The action will be linked to the selected item; the case status and stage remain unchanged.",
        },
      },
    });
    apply.mockResolvedValueOnce({
      ok: true,
      recordType: "problem_solving_action",
      label: "Replace seal",
      href: "/platform/actions/action-id",
    });
    mount();
    await ask(
      "Add linked action to PS-0007: Replace seal.",
      "Add linked action to PS-0007 for Packing",
    );
    expect(apply).not.toHaveBeenCalled();
    expect(
      screen.getByText("Nothing is saved until you click Approve & Create."),
    ).toBeVisible();
    expect(
      screen.getByText(
        "The action will be linked to the selected item; the case status and stage remain unchanged.",
      ),
    ).toBeVisible();
    fireEvent.click(
      await screen.findByRole("button", { name: "Approve & Create" }),
    );
    const created = within(
      await screen.findByRole("region", {
        name: "Problem Solving action created",
      }),
    );
    expect(created.getByRole("link", { name: "Open action" })).toHaveAttribute(
      "href",
      "/platform/actions/action-id",
    );
  });
  it("renders countermeasure approval and status link", async () => {
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        record_proposal: {
          type: "problem_solving.create_countermeasure",
          suggestion: null,
          action: null,
          unit: null,
          setup: null,
          problem_solving_case: null,
          project: null,
          schedule: null,
          suggestion_review: null,
          recognition: null,
          suggestion_implementation: null,
          suggestion_project: null,
          suggestion_action: null,
          project_action: null,
          project_benefit: null,
          standalone_benefit: null,
          containment: null,
          current_condition_item: null,
          hypothesis: null,
          countermeasure: {
            target: "PS-0007",
            title: "Replace seal",
            description: null,
            rationale: null,
          },
          why: "Create benefit",
        },
      },
      recordApproval: {
        turnId: "turn",
        proposalKey: "key",
        token: "signed",
        preview: {
          title: "Add countermeasure to PS-0007 for Packing",
          target: "Problem Solving",
          changes: [{ label: "Status", value: "Proposed" }],
          note: "The countermeasure is added as proposed; the case status and stage are unchanged.",
        },
      },
    });
    apply.mockResolvedValueOnce({
      ok: true,
      recordType: "problem_solving_countermeasure",
      label: "Replace seal",
      href: "/platform/problem-solving/case-id",
    });
    mount();
    await ask(
      "Add countermeasure to PS-0007: Replace seal.",
      "Add countermeasure to PS-0007 for Packing",
    );
    expect(apply).not.toHaveBeenCalled();
    expect(
      screen.getByText("Nothing is saved until you click Approve & Create."),
    ).toBeVisible();
    expect(
      screen.getByText(
        "The countermeasure is added as proposed; the case status and stage are unchanged.",
      ),
    ).toBeVisible();
    fireEvent.click(
      await screen.findByRole("button", { name: "Approve & Create" }),
    );
    const created = within(
      await screen.findByRole("region", {
        name: "Countermeasure added",
      }),
    );
    expect(
      created.getByRole("link", { name: "Open Problem Solving case" }),
    ).toHaveAttribute("href", "/platform/problem-solving/case-id");
  });
  it("renders hypothesis approval and status link", async () => {
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        record_proposal: {
          type: "problem_solving.create_hypothesis",
          suggestion: null,
          action: null,
          unit: null,
          setup: null,
          problem_solving_case: null,
          project: null,
          schedule: null,
          suggestion_review: null,
          recognition: null,
          suggestion_implementation: null,
          suggestion_project: null,
          suggestion_action: null,
          project_action: null,
          project_benefit: null,
          standalone_benefit: null,
          containment: null,
          current_condition_item: null,
          hypothesis: {
            target: "PS-0007",
            category: null,
            rationale: null,
            statement: "Seal leaks",
          },
          why: "Create benefit",
        },
      },
      recordApproval: {
        turnId: "turn",
        proposalKey: "key",
        token: "signed",
        preview: {
          title: "Add hypothesis to PS-0007 for Packing",
          target: "Problem Solving",
          changes: [{ label: "Status", value: "Proposed" }],
          note: "The hypothesis is added as proposed, without a parent.",
        },
      },
    });
    apply.mockResolvedValueOnce({
      ok: true,
      recordType: "problem_solving_hypothesis",
      label: "Seal leaks",
      href: "/platform/problem-solving/case-id",
    });
    mount();
    await ask(
      "Add hypothesis to PS-0007: Seal leaks.",
      "Add hypothesis to PS-0007 for Packing",
    );
    expect(apply).not.toHaveBeenCalled();
    expect(
      screen.getByText("Nothing is saved until you click Approve & Create."),
    ).toBeVisible();
    expect(
      screen.getByText(
        "The hypothesis is added as proposed, without a parent.",
      ),
    ).toBeVisible();
    fireEvent.click(
      await screen.findByRole("button", { name: "Approve & Create" }),
    );
    const created = within(
      await screen.findByRole("region", {
        name: "Hypothesis added",
      }),
    );
    expect(
      created.getByRole("link", { name: "Open Problem Solving case" }),
    ).toHaveAttribute("href", "/platform/problem-solving/case-id");
  });
  it("renders Action update approval and direct status link", async () => {
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        record_proposal: {
          type: "action.update",
          suggestion: null,
          unit: null,
          action: {
            updates: [
              {
                action: "ACT-000123",
                status: "completed",
                due_date: null,
                clear_due_date: false,
                priority: null,
                assignee: null,
              },
            ],
          },
          why: "Complete guard inspection",
        },
      },
      recordApproval: {
        turnId: "turn",
        proposalKey: "key",
        token: "signed",
        preview: {
          title: "Review action changes",
          target: "Actions",
          changes: [
            {
              label: "ACT-000123 · Guard inspection",
              value: "Open → Completed",
            },
          ],
        },
      },
    });
    apply.mockResolvedValueOnce({
      ok: true,
      recordType: "action",
      actionUpdated: true,
      label: "ACT-000123",
      href: "/platform/actions/action-id",
    });
    mount();
    await ask("Complete ACT-000123.", "Review action changes");
    const button = await screen.findByRole("button", {
      name: "Approve & Update",
    });
    expect(apply).not.toHaveBeenCalled();
    expect(
      screen.getByText("Nothing is saved until you click Approve & Update."),
    ).toBeVisible();
    fireEvent.click(button);
    const updated = within(
      await screen.findByRole("region", { name: "Action updated" }),
    );
    expect(updated.getByRole("link", { name: "Open action" })).toHaveAttribute(
      "href",
      "/platform/actions/action-id",
    );
  });

  it("shows update-specific approval and success status", async () => {
    send.mockResolvedValueOnce({
      ...reply,
      envelope: {
        ...reply.envelope,
        proposal: null,
        record_proposal: {
          type: "unit.update",
          suggestion: null,
          action: null,
          unit: {
            updates: [
              {
                name: "Packing",
                unit_type: "department",
                new_name: null,
                parent: null,
                current_parent: null,
              },
            ],
          },
          why: "Retype Packing",
        },
      },
      recordApproval: {
        turnId: "turn",
        proposalKey: "key",
        token: "initial",
        preview: {
          title: "Review site structure changes",
          target: "Organisation structure",
          changes: [{ label: "Packing", value: "Area → Department" }],
        },
      },
    });
    apply.mockResolvedValueOnce({
      ok: true,
      recordType: "unit",
      unitUpdated: true,
      label: "Packing",
      href: "/platform/settings/structure",
    });
    mount();
    await ask("Retype Packing.", "Review site structure changes");
    const button = await screen.findByRole("button", {
      name: "Approve & Update",
    });
    expect(apply).not.toHaveBeenCalled();
    expect(
      screen.getByText("Nothing is saved until you click Approve & Update."),
    ).toBeVisible();
    fireEvent.click(button);
    const updated = within(
      await screen.findByRole("region", { name: "Site structure updated" }),
    );
    expect(
      updated.getByRole("link", { name: "Open organisation structure" }),
    ).toHaveAttribute("href", "/platform/settings/structure");
  });

  it.each([
    [
      "suggestion_categories.create",
      "suggestion_categories",
      "Suggestion categories created",
      "Open Suggestion programmes",
      "/platform/suggestions/programmes",
    ],
    [
      "suggestion_programme.publish",
      "suggestion_programme",
      "Suggestion programme published",
      "Open Suggestion programmes",
      "/platform/suggestions/programmes",
    ],
    [
      "five_s_quick_start.publish",
      "five_s_standard",
      "5S standard published",
      "Open 5S standard",
      "/platform/5s/standards/abc",
    ],
    [
      "gemba_quick_start.publish",
      "gemba_definition",
      "Gemba walk definition published",
      "Open Gemba definition",
      "/platform/gemba/definitions/abc",
    ],
    [
      "maturity_quick_start.publish",
      "maturity_framework",
      "Maturity framework published",
      "Open Maturity framework",
      "/platform/maturity/models/abc",
    ],
    [
      "skills_quick_start.draft",
      "skills_bundle",
      "Skills starter draft saved",
      "Open Skills setup draft",
      "/platform/skills/setup/drafts/abc",
    ],
    [
      "five_s_audit.start",
      "five_s_audit",
      "5S audit started",
      "Open 5S audit",
      "/platform/5s/audits/abc",
    ],
    [
      "gemba_walk.start",
      "gemba_walk",
      "Gemba walk started",
      "Open Gemba walk",
      "/platform/gemba/walks/abc",
    ],
    [
      "maturity_assessment.start",
      "maturity_assessment",
      "Maturity assessment started",
      "Open Maturity assessment",
      "/platform/maturity/assessments/abc",
    ],
    [
      "ci_methodology_starter.publish",
      "ci_project_methodology",
      "CI methodology published",
      "Open CI methodology",
      "/platform/projects/methodologies/abc",
    ],
    [
      "training_quick_start.publish",
      "training_bundle",
      "Training starter published",
      "Open Training setup draft",
      "/platform/training/setup/drafts/abc",
    ],
  ])(
    "renders the setup approval result for %s",
    async (type, recordType, title, label, href) => {
      send.mockResolvedValueOnce({
        ...reply,
        envelope: {
          ...reply.envelope,
          proposal: null,
          record_proposal: {
            type,
            suggestion: null,
            action: null,
            unit: null,
            setup: {
              names: null,
              name:
                type === "ci_methodology_starter.publish"
                  ? "dmaic"
                  : type === "maturity_assessment.start"
                    ? "self"
                    : null,
              review_target_days: null,
              threshold_percent: null,
              areas: null,
            },
            why: "Set up the site.",
          },
        },
        recordApproval: {
          turnId: "setup-turn",
          proposalKey: "setup-key",
          token: "setup-plan",
          preview: {
            title: "Review starter",
            target: "Setup",
            changes: [{ label: "Scope", value: "Bodmin Bakery" }],
          },
        },
      });
      const skillsDraft = type === "skills_quick_start.draft";
      if (!skillsDraft) {
        apply.mockResolvedValueOnce({
          ok: false,
          message: "The draft was created but could not be published",
          setupRetryToken: "signed-setup-retry",
        });
      }
      apply.mockResolvedValueOnce({
        ok: true,
        recordType,
        href,
        label: "Starter",
        ...(skillsDraft
          ? { warning: "Publishing requires at least one role requirement." }
          : {}),
      });
      mount();
      await ask("Set up the starter", "Review starter");
      expect(apply).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Approve & Create" }));
      if (!skillsDraft) {
        expect(await screen.findByRole("alert")).toHaveTextContent(
          "The draft was created but could not be published",
        );
        fireEvent.click(
          screen.getByRole("button", { name: "Approve & Create" }),
        );
      }
      const created = within(
        await screen.findByRole("region", { name: title }),
      );
      expect(created.getByRole("link", { name: label })).toHaveAttribute(
        "href",
        href,
      );
      if (skillsDraft) {
        expect(
          created.getByText(
            "Publishing requires at least one role requirement.",
          ),
        ).toBeVisible();
        expect(apply).toHaveBeenCalledTimes(1);
      } else {
        expect(apply).toHaveBeenLastCalledWith(
          expect.objectContaining({
            approvalToken: "setup-plan",
            setupRetryToken: "signed-setup-retry",
          }),
        );
      }
    },
  );

  it.each([false, true])(
    "distinguishes invitation creation from delivery failure: %s",
    async (deliveryFailed) => {
      send.mockResolvedValueOnce({
        ...reply,
        envelope: {
          ...reply.envelope,
          proposal: null,
          record_proposal: {
            type: "people_invitation.send",
            suggestion: null,
            action: null,
            unit: null,
            setup: {
              email: "operator@example.test",
              display_name: null,
              access: "operator",
              pack: null,
              names: null,
              name: null,
              review_target_days: null,
              threshold_percent: null,
              areas: null,
            },
            why: "Invite a colleague.",
          },
        },
        recordApproval: {
          turnId: "invite-turn",
          proposalKey: "invite-key",
          token: "signed-grants",
          preview: {
            title: "Review invitation",
            target: "People",
            changes: [{ label: "Email", value: "operator@example.test" }],
          },
        },
      });
      apply.mockResolvedValueOnce({
        ok: true,
        recordType: "people_invitation",
        href: "/platform/settings/people",
        ...(deliveryFailed
          ? {
              warning:
                "The invitation was created but the email could not be sent. Reissue it from People settings.",
            }
          : {}),
      });
      const { container } = mount();
      await ask("Invite a colleague", "Review invitation");
      expect(apply).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Approve & Create" }));
      const result = within(
        await screen.findByRole("region", {
          name: deliveryFailed ? "Invitation created" : "Invitation sent",
        }),
      );
      expect(
        result.getByRole("link", { name: "Open people settings" }),
      ).toHaveAttribute("href", "/platform/settings/people");
      expect(container.innerHTML).not.toContain("/invitations/");
    },
  );

  it.each([
    [
      "problem_solving_case",
      "Problem Solving case draft created",
      "Open Problem Solving case",
      "/platform/problem-solving/case-1",
    ],
    [
      "project",
      "CI Project draft created",
      "Open CI Project",
      "/platform/projects/project-1",
    ],
  ])(
    "opens the created %s draft after approval",
    async (recordType, status, link, href) => {
      const common = {
        suggestion: null,
        action: null,
        unit: null,
        setup: null,
        why: "Improve flow",
      };
      const proposal =
        recordType === "project"
          ? {
              ...common,
              type: "project.create",
              problem_solving_case: null,
              project: {
                title: "Draft",
                unit_id: null,
                owner_membership_id: null,
                problem_statement: null,
                objective: null,
                expected_impact_summary: null,
                priority: null,
                methodology_version_id: null,
              },
            }
          : {
              ...common,
              type: "problem_solving_case.create",
              project: null,
              problem_solving_case: {
                title: "Draft",
                organisation_unit_id: null,
                owner_membership_id: null,
                problem_statement: null,
                priority: null,
                severity: null,
                method_version_id: null,
              },
            };
      send.mockResolvedValueOnce({
        ...reply,
        envelope: {
          ...reply.envelope,
          proposal: null,
          record_proposal: proposal,
        },
        recordApproval: {
          turnId: "turn",
          proposalKey: "key",
          token: "signed",
          preview: {
            title: "Review draft",
            target: "Draft",
            changes: [{ label: "Title", value: "Draft" }],
          },
        },
      });
      apply.mockResolvedValueOnce({
        ok: true,
        recordType,
        href,
        id: "draft",
        label: "Draft",
        warning: "Draft created; check the fields.",
      });
      mount();
      await ask("Create a draft", "Review draft");
      expect(apply).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Approve & Create" }));
      expect(await screen.findByRole("link", { name: link })).toHaveAttribute(
        "href",
        href,
      );
      expect(screen.getByText(status, { exact: true })).toBeVisible();
      expect(
        screen.getByText("Draft created; check the fields."),
      ).toBeVisible();
    },
  );

  it("uses the existing assistant action with scope and renders inline reply cards", async () => {
    mount();
    await ask("Draft my area description");
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        pathname: "/platform/leanai",
        message: "Draft my area description",
        sessionId: null,
        expectedWorkspaceScope: {
          organisationId: "org-a",
          membershipId: "member-a",
          siteUnitId: "site-a",
          siteMode: "site",
        },
      }),
    );
    expect(screen.getByText("After: Assembly")).toBeVisible();
    expect(
      screen.getByText("Draft only. Approval here does not change a record."),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Open structure" }),
    ).toHaveAttribute("href", "/platform/settings/structure");
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await screen.findByText("Approved");
    expect(send).toHaveBeenCalledTimes(1);
    fireEvent.click(
      screen.getByRole("button", { name: "Show the setup sequence" }),
    );
    await waitFor(() =>
      expect(send).toHaveBeenLastCalledWith(
        expect.objectContaining({
          message: "Show the setup sequence",
          sessionId: "session-1",
        }),
      ),
    );
  });

  it("opens a tweak prompt with draft context and resets to a fresh conversation", async () => {
    mount();
    await ask("Draft a field");
    fireEvent.click(screen.getByRole("button", { name: "Request tweak" }));
    expect(screen.getByText(/Describe what to change/)).toBeVisible();
    fireEvent.change(screen.getByRole("textbox", { name: "Ask LeanAI" }), {
      target: { value: "Use the local name" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(send).toHaveBeenLastCalledWith(
        expect.objectContaining({
          message: expect.stringContaining(
            "Requested change: Use the local name",
          ),
        }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(
      screen.getByRole("region", {
        name: "Site setup readiness · Bodmin Bakery",
      }),
    ).toBeVisible();
    expect(screen.queryByText("Draft area name")).not.toBeInTheDocument();
  });

  it("retries with the same request key and keeps one user message", async () => {
    send.mockRejectedValueOnce(new Error("Connection lost"));
    mount();
    fireEvent.change(screen.getByRole("textbox", { name: "Ask LeanAI" }), {
      target: { value: "Review this plan" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Connection lost",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("Draft area name");
    expect(send.mock.calls[1]?.[0].idempotencyKey).toBe(
      send.mock.calls[0]?.[0].idempotencyKey,
    );
    expect(screen.getAllByText("Review this plan")).toHaveLength(1);
  });

  it("requires organisation policy and per-conversation consent for web search", async () => {
    mount({ capabilities: { webSearchEnabled: true } });
    const toggle = screen.getByRole("button", { name: "Web search" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    send.mockResolvedValueOnce({ ...reply, usedWebSearch: true });
    await ask("Find an industry source");
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ webSearchRequested: true }),
    );
    expect(screen.getByText("Web")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await ask("Draft a field");
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ webSearchRequested: false }),
    );
  });

  it("shows a disabled web toggle and policy explanation", async () => {
    mount();
    expect(screen.getByRole("button", { name: "Web search" })).toBeDisabled();
    expect(screen.getByText(/Public web research is disabled/)).toBeVisible();
    await ask("Draft a field");
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ webSearchRequested: false }),
    );
  });

  it("refreshes the workspace instead of offering a retry on scope mismatch", async () => {
    send.mockResolvedValueOnce({
      ok: false,
      reason: "scope_changed",
      scopeChanged: true,
      message: "Refreshing for the current site…",
    });
    mount();
    fireEvent.click(
      screen.getByRole("button", { name: /Review active CI priorities/ }),
    );
    await waitFor(() => expect(reload).toHaveBeenCalledWith(true));
    expect(screen.getByRole("status")).toHaveTextContent(/Refreshing/);
    expect(
      screen.queryByRole("button", { name: "Retry" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("list", { name: "Messages" }),
    ).not.toBeInTheDocument();
  });

  it("rechecks a restored tab and discards a late reply from the previous site", async () => {
    let deliver!: (value: typeof reply) => void;
    send.mockReturnValueOnce(
      new Promise((resolve) => {
        deliver = resolve;
      }),
    );
    getScope.mockResolvedValue({
      organisationId: "org-a",
      membershipId: "member-a",
      siteUnitId: "site-b",
      siteMode: "site",
    });
    mount();
    fireEvent.click(
      screen.getByRole("button", { name: /Review active CI priorities/ }),
    );
    fireEvent(window, new PageTransitionEvent("pageshow", { persisted: true }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    await act(async () => {
      deliver(reply);
    });
    expect(screen.queryByText("Draft area name")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("list", { name: "Messages" }),
    ).not.toBeInTheDocument();
  });

  it("keeps guidance visible but disables sends when existing eligibility denies chat", () => {
    mount({
      conversationAvailable: false,
      conversationUnavailableReason: "LeanAI is paused.",
    });
    expect(screen.getByText("LeanAI is paused.")).toBeVisible();
    expect(
      screen.getByRole("button", { name: /Check site setup order/ }),
    ).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Ask LeanAI" })).toBeDisabled();
    expect(send).not.toHaveBeenCalled();
  });
});
