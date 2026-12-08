"use client";

import { commandTrial } from "@/app/org_admin/(console)/trials/actions";

export function TrialRowActions({
  company,
  page,
  status,
  trialId,
  trialStatus,
}: {
  company: string;
  page: number;
  status: string;
  trialId: string;
  trialStatus: string;
}) {
  const live = trialStatus === "provisioned" || trialStatus === "expired";
  const renewable = live || trialStatus === "converted";
  const rejectable =
    trialStatus === "requested" ||
    trialStatus === "provisioned" ||
    trialStatus === "expired";

  if (!renewable && !rejectable) return "—";

  return (
    <div className="flex flex-col gap-2">
      {live ? (
        <>
          <form action={commandTrial} className="flex gap-2">
            <input name="command" type="hidden" value="extend" />
            <input name="page" type="hidden" value={page} />
            <input name="status" type="hidden" value={status} />
            <input name="trialId" type="hidden" value={trialId} />
            <input
              aria-label={`Extend ${company} by days`}
              className="w-16 rounded-md border border-border bg-elevated px-2 text-sm"
              defaultValue={14}
              max={366}
              min={1}
              name="extendDays"
              type="number"
            />
            <button className="text-sm underline" type="submit">
              Extend
            </button>
          </form>
          <form
            action={commandTrial}
            onSubmit={(event) => {
              if (
                !window.confirm(
                  "Expire this trial now? The organisation becomes read-only.",
                )
              ) {
                event.preventDefault();
              }
            }}
          >
            <input name="command" type="hidden" value="expire" />
            <input name="page" type="hidden" value={page} />
            <input name="status" type="hidden" value={status} />
            <input name="trialId" type="hidden" value={trialId} />
            <button className="text-sm underline" type="submit">
              Expire now
            </button>
          </form>
        </>
      ) : null}
      {renewable ? (
        <form
          action={commandTrial}
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            if (
              !window.confirm(
                trialStatus === "converted"
                  ? "Renew the manual paid period until this date? This does not record a payment."
                  : "Record a manual paid period until this date? This does not record a payment.",
              )
            ) {
              event.preventDefault();
            }
          }}
        >
          <input name="command" type="hidden" value="convert" />
          <input name="page" type="hidden" value={page} />
          <input name="status" type="hidden" value={status} />
          <input name="trialId" type="hidden" value={trialId} />
          <input
            aria-label={`Paid period end for ${company}`}
            className="rounded-md border border-border bg-elevated px-2 text-sm"
            name="manualPeriodEnd"
            required
            type="date"
          />
          <button className="text-left text-sm underline" type="submit">
            {trialStatus === "converted"
              ? "Renew paid period"
              : "Record paid period"}
          </button>
        </form>
      ) : null}
      {rejectable ? (
        <form
          action={commandTrial}
          onSubmit={(event) => {
            if (
              !window.confirm(
                "Reject this request and release the email and domain?",
              )
            ) {
              event.preventDefault();
            }
          }}
        >
          <input name="command" type="hidden" value="reject" />
          <input name="page" type="hidden" value={page} />
          <input name="status" type="hidden" value={status} />
          <input name="trialId" type="hidden" value={trialId} />
          <button className="text-sm underline" type="submit">
            Reject and release
          </button>
        </form>
      ) : null}
    </div>
  );
}
