"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { useId, useState } from "react";

import { CountryField, ExposureNotice, countryName } from "./country-field";
import { readWorkerCountry, useSetWorkerCountry } from "./country-risk-api";
import type { WorkerCountrySaved } from "./country-risk-api";
import {
  ActionDialog,
  ReasonField,
  reasonProblem,
  useFieldErrors,
  useLatchedSubmit,
} from "./worker-dialogs";
import { NOT_RECALLED } from "./worker-display";
import { LEVEL_LABELS } from "./workers-api";
import type { Worker } from "./workers-api";

function savedText(saved: WorkerCountrySaved) {
  const level = LEVEL_LABELS[saved.security_level];

  if (saved.raised) {
    return `The policy raised this worker to ${level}.`;
  }

  return saved.needs_alias
    ? "The policy asks for a level that needs a public alias, and this worker has none. Until they have one, they are marked Do not publish. Add an alias with Restrict."
    : `The policy did not raise this worker. Their level is ${level}.`;
}

function RecordCountryDialog({ worker }: { worker: Worker }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [country, setCountry] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [saved, setSaved] = useState<WorkerCountrySaved | null>(null);
  const latch = useLatchedSubmit();
  const fields = useFieldErrors();
  const record = useSetWorkerCountry(worker.partyId);

  const close = () => {
    setOpen(false);
    setCountry(null);
    setReason("");
    setSaved(null);
    latch.setError(null);
    fields.reset();
  };

  return (
    <ActionDialog
      trigger="Record country"
      triggerLabel={`Record country for ${worker.displayName}`}
      title={
        saved
          ? "Country recorded"
          : `Record the country ${worker.displayName} is assessed by`
      }
      description={
        saved
          ? undefined
          : `Your country-risk policy applies at once. It can raise this worker and take their live public pages down. ${NOT_RECALLED} It never lowers them. The country recorded before, if any, is replaced.`
      }
      submitLabel={latch.pending ? "Saving…" : "Record country"}
      latch={latch}
      open={open}
      onOpenChange={(next) => (next ? setOpen(true) : close())}
      footer={
        saved ? (
          <Button type="button" onClick={close}>
            Done
          </Button>
        ) : undefined
      }
      onSubmit={() => {
        const problems = [
          ...(country === null
            ? [
                {
                  field: "country" as const,
                  message: "Choose a country.",
                  focus: `${id}-country`,
                },
              ]
            : []),
          ...reasonProblem(reason, `${id}-reason`),
        ];

        if (saved || !fields.check(problems) || country === null) {
          return;
        }

        latch
          .run(async () => {
            setSaved(
              await record.mutateAsync({ countryCode: country, reason }),
            );
          })
          .catch(globalThis.reportError);
      }}
    >
      <div role="status" className="flex flex-col gap-2 text-sm empty:hidden">
        {saved ? <p>{savedText(saved)}</p> : null}
        {saved?.notice ? <ExposureNotice text={saved.notice} /> : null}
      </div>
      {saved ? null : (
        <>
          <div data-sentry-block>
            <CountryField
              id={`${id}-country`}
              label="Country"
              value={country}
              onChange={(next) => {
                setCountry(next);
                fields.clear("country");
              }}
              disabled={latch.pending}
              error={fields.errors.country}
            />
          </div>
          <ReasonField
            id={`${id}-reason`}
            value={reason}
            onChange={(next) => {
              setReason(next);
              fields.clear("reason");
            }}
            disabled={latch.pending}
            error={fields.errors.reason}
          />
        </>
      )}
    </ActionDialog>
  );
}

function ShowCountryDialog({ worker }: { worker: Worker }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [country, setCountry] = useState<string | null>(null);
  const latch = useLatchedSubmit();
  const fields = useFieldErrors();

  const close = () => {
    setOpen(false);
    setReason("");
    setCountry(null);
    latch.setError(null);
    fields.reset();
  };

  return (
    <ActionDialog
      trigger="Show recorded country"
      triggerLabel={`Show recorded country for ${worker.displayName}`}
      title={`Show the country ${worker.displayName} is assessed by`}
      description="This needs Security Clearance. Each view is recorded."
      submitLabel={latch.pending ? "Showing…" : "Show country"}
      latch={latch}
      open={open}
      onOpenChange={(next) => (next ? setOpen(true) : close())}
      footer={
        country ? (
          <Button type="button" onClick={close}>
            Hide
          </Button>
        ) : undefined
      }
      onSubmit={() => {
        if (
          country !== null ||
          !fields.check(reasonProblem(reason, `${id}-reason`))
        ) {
          return;
        }

        latch
          .run(async () => {
            setCountry(await readWorkerCountry(worker.partyId, reason));
          })
          .catch(globalThis.reportError);
      }}
    >
      {country ? (
        <dl data-sentry-block className="rounded-md border p-3 text-sm">
          <dt className="text-muted-foreground">Country</dt>
          <dd>{countryName(country)}</dd>
        </dl>
      ) : (
        <ReasonField
          id={`${id}-reason`}
          value={reason}
          onChange={(next) => {
            setReason(next);
            fields.clear("reason");
          }}
          disabled={latch.pending}
          error={fields.errors.reason}
        />
      )}
    </ActionDialog>
  );
}

export function WorkerCountry({
  worker,
  canChange,
}: {
  worker: Worker;
  canChange: boolean;
}) {
  const heading = useId();

  return (
    <section aria-labelledby={heading} className="flex flex-col gap-3 text-sm">
      <h2 id={heading} className="text-lg font-semibold">
        Country risk
      </h2>
      <p className="max-w-prose text-muted-foreground">
        The recorded country decides which level your country-risk policy asks
        for. It is private and is not shown here.
      </p>
      <div className="flex flex-wrap gap-2">
        {canChange ? <RecordCountryDialog worker={worker} /> : null}
        <ShowCountryDialog worker={worker} />
      </div>
    </section>
  );
}
