"use client";

import {
  adoptBodySchema,
  keepBodySchema,
  policyBodySchema,
} from "@asym/api/admin/worker-country-risk/contract";
import type { CountryRisk } from "@asym/api/admin/worker-country-risk/contract";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useId, useState } from "react";
import type { z } from "zod";

import { ChoiceField, CountryField, countryName } from "./country-field";
import {
  useAdoptList,
  useKeepReview,
  useRequestId,
  useSetLevels,
} from "./country-risk-api";
import type {
  CountryRiskReview,
  CountryRiskSeed,
  PolicySaved,
} from "./country-risk-api";
import {
  ActionDialog,
  ReasonField,
  TextField,
  useLatchedSubmit,
} from "./worker-dialogs";
import { NOT_RECALLED } from "./worker-display";
import { LEVEL_LABELS, SECURITY_LEVELS } from "./workers-api";
import type { SecurityLevel } from "./workers-api";

const NO_LEVEL = "none";
const SOURCE_MAX = 200;
const NOTE_MAX = 1000;
const COUNTRIES_MAX = 300;

const POLICY_EFFECT = `A higher level raises workers in that country whose level nobody decided, and takes their live public pages down at once. ${NOT_RECALLED} A lower level lowers nobody: it opens a review.`;

const LEVEL_ITEMS = SECURITY_LEVELS.map((level) => ({
  value: level,
  label: LEVEL_LABELS[level],
}));

const REMOVE_ITEM = { value: NO_LEVEL, label: "Remove your own level" };

type LevelRow = {
  key: number;
  country: string | null;
  level: SecurityLevel | typeof NO_LEVEL | null;
};

type Errors = Partial<Record<string, string>>;

function useSchemaErrors() {
  const [errors, setErrors] = useState<Errors>({});

  const accept = <T,>(
    parsed: z.ZodSafeParseResult<T>,
    fieldOf: (path: PropertyKey[]) => string,
  ): T | null => {
    const found: Errors = {};

    for (const issue of parsed.error?.issues ?? []) {
      found[fieldOf(issue.path)] ??= issue.message;
    }

    setErrors(found);
    const [first] = Object.keys(found);

    if (first) {
      document.querySelector<HTMLElement>(`[id="${first}"]`)?.focus();
    }

    return parsed.success ? parsed.data : null;
  };

  return {
    errors,
    accept,
    clear: (field: string) =>
      setErrors((current) => ({ ...current, [field]: undefined })),
    reset: () => setErrors({}),
  };
}

export function SetLevelsDialog({
  policy,
  country = null,
  onSaved,
}: {
  policy: CountryRisk;
  country?: string | null;
  onSaved: (saved: PolicySaved) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState(policy);
  const [rows, setRows] = useState<LevelRow[]>([]);
  const [source, setSource] = useState("");
  const [reason, setReason] = useState("");
  const latch = useLatchedSubmit();
  const fields = useSchemaErrors();
  const requestIdFor = useRequestId();
  const save = useSetLevels();

  const openChange = (next: boolean) => {
    if (next) {
      setRead(policy);
      setRows([{ key: 0, country, level: null }]);
      setSource("");
      setReason("");
    }

    latch.setError(null);
    fields.reset();
    setOpen(next);
  };

  const change = (key: number, next: Partial<LevelRow>) =>
    setRows((current) =>
      current.map((row) => (row.key === key ? { ...row, ...next } : row)),
    );

  const fieldOf = ([top, index, part]: PropertyKey[]) => {
    if (top !== "countries") {
      return `${id}-${String(top)}`;
    }

    const row =
      rows.find((_row, position) => position === index) ?? rows.at(-1);

    return `${id}-${part === "level" ? "level" : "country"}-${row?.key ?? 0}`;
  };

  const submit = () => {
    const command = {
      expectedVersion: read.version,
      source,
      reason,
      countries: rows.map((row) => ({
        countryCode: row.country,
        level: row.level === NO_LEVEL ? null : (row.level ?? undefined),
      })),
    };

    const body = fields.accept(
      policyBodySchema.safeParse({
        ...command,
        requestId: requestIdFor(command),
      }),
      fieldOf,
    );

    if (body) {
      latch
        .run(async () => {
          const saved = await save.mutateAsync(body);
          setOpen(false);
          onSaved(saved);
        })
        .catch(globalThis.reportError);
    }
  };

  return (
    <ActionDialog
      trigger={country === null ? "Set country levels" : "Change"}
      triggerLabel={
        country === null
          ? "Set country levels"
          : `Change the level of ${countryName(country)}`
      }
      triggerVariant={country === null ? "default" : "outline"}
      title="Set country levels"
      description={POLICY_EFFECT}
      submitLabel={latch.pending ? "Saving…" : "Save levels"}
      latch={latch}
      open={open}
      onOpenChange={openChange}
      onSubmit={submit}
    >
      {rows.map((row, index) => {
        const now = read.countries.find(
          (entry) => entry.country_code === row.country,
        );

        const countryId = `${id}-country-${row.key}`;
        const levelId = `${id}-level-${row.key}`;
        const nth = rows.length > 1 ? ` ${index + 1}` : "";

        return (
          <div
            key={row.key}
            className="flex flex-col gap-3 rounded-md border p-3"
          >
            <CountryField
              id={countryId}
              label={`Country${nth}`}
              value={row.country}
              onChange={(next) => {
                change(row.key, { country: next, level: null });
                fields.clear(countryId);
              }}
              disabled={latch.pending}
              description={now ? `Now ${LEVEL_LABELS[now.level]}.` : undefined}
              error={fields.errors[countryId]}
            />
            <ChoiceField
              id={levelId}
              label={`Level${nth}`}
              items={
                now?.own_level ? [...LEVEL_ITEMS, REMOVE_ITEM] : LEVEL_ITEMS
              }
              value={row.level}
              onChange={(next) => {
                change(row.key, {
                  level:
                    next === NO_LEVEL
                      ? NO_LEVEL
                      : (SECURITY_LEVELS.find((level) => level === next) ??
                        null),
                });
                fields.clear(levelId);
              }}
              disabled={latch.pending}
              placeholder="Choose a level"
              error={fields.errors[levelId]}
            />
            {rows.length > 1 ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="self-start"
                disabled={latch.pending}
                aria-label={`Leave out country ${index + 1}`}
                onClick={() => {
                  setRows((current) =>
                    current.filter((kept) => kept.key !== row.key),
                  );
                  fields.reset();
                }}
              >
                Leave out
              </Button>
            ) : null}
          </div>
        );
      })}
      {rows.length < COUNTRIES_MAX ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          disabled={latch.pending}
          onClick={() =>
            setRows((current) => [
              ...current,
              {
                key: (current.at(-1)?.key ?? 0) + 1,
                country: null,
                level: null,
              },
            ])
          }
        >
          Add another country
        </Button>
      ) : null}
      <TextField
        id={`${id}-source`}
        label="Source"
        value={source}
        onChange={(next) => {
          setSource(next);
          fields.clear(`${id}-source`);
        }}
        disabled={latch.pending}
        maxLength={SOURCE_MAX}
        description="Where these levels come from, such as a board decision or a published list."
        error={fields.errors[`${id}-source`]}
        required
      />
      <ReasonField
        id={`${id}-reason`}
        value={reason}
        onChange={(next) => {
          setReason(next);
          fields.clear(`${id}-reason`);
        }}
        disabled={latch.pending}
        error={fields.errors[`${id}-reason`]}
      />
    </ActionDialog>
  );
}

export function AdoptListDialog({
  version,
  seed,
  onSaved,
}: {
  version: number;
  seed: CountryRiskSeed;
  onSaved: (saved: PolicySaved) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [readVersion, setReadVersion] = useState(version);
  const [reason, setReason] = useState("");
  const latch = useLatchedSubmit();
  const fields = useSchemaErrors();
  const requestIdFor = useRequestId();
  const adopt = useAdoptList();

  const openChange = (next: boolean) => {
    if (next) {
      setReadVersion(version);
      setReason("");
    }

    latch.setError(null);
    fields.reset();
    setOpen(next);
  };

  return (
    <ActionDialog
      trigger="Adopt"
      triggerLabel={`Adopt ${seed.seed_version}`}
      title={`Adopt ${seed.seed_version}`}
      description={`${POLICY_EFFECT} Levels your organization set itself still count first. A newer list is never adopted by itself.`}
      submitLabel={latch.pending ? "Adopting…" : "Adopt list"}
      latch={latch}
      open={open}
      onOpenChange={openChange}
      onSubmit={() => {
        const command = {
          expectedVersion: readVersion,
          seedVersion: seed.seed_version,
          reason,
        };

        const body = fields.accept(
          adoptBodySchema.safeParse({
            ...command,
            requestId: requestIdFor(command),
          }),
          ([top]) => `${id}-${String(top)}`,
        );

        if (body) {
          latch
            .run(async () => {
              const saved = await adopt.mutateAsync(body);
              setOpen(false);
              onSaved(saved);
            })
            .catch(globalThis.reportError);
        }
      }}
    >
      <ReasonField
        id={`${id}-reason`}
        value={reason}
        onChange={(next) => {
          setReason(next);
          fields.clear(`${id}-reason`);
        }}
        disabled={latch.pending}
        error={fields.errors[`${id}-reason`]}
      />
    </ActionDialog>
  );
}

export function KeepReviewDialog({
  review,
  name,
  onKept,
}: {
  review: CountryRiskReview;
  name: string;
  onKept: () => void;
}) {
  const id = useId();
  const noteId = `${id}-note`;
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const latch = useLatchedSubmit();
  const fields = useSchemaErrors();
  const keep = useKeepReview(review.id);
  const error = fields.errors[noteId];

  return (
    <ActionDialog
      trigger="Keep level"
      triggerLabel={`Keep the level of ${name}`}
      title={`Keep the level of ${name}`}
      description={`The level stays ${LEVEL_LABELS[review.worker_level]}. This closes the review and changes nothing else.`}
      submitLabel={latch.pending ? "Saving…" : "Keep level"}
      latch={latch}
      open={open}
      onOpenChange={(next) => {
        latch.setError(null);
        fields.reset();
        setNote("");
        setOpen(next);
      }}
      onSubmit={() => {
        const body = fields.accept(
          keepBodySchema.safeParse({ note }),
          () => noteId,
        );

        if (body) {
          latch
            .run(async () => {
              await keep.mutateAsync(body);
              setOpen(false);
              onKept();
            })
            .catch(globalThis.reportError);
        }
      }}
    >
      <Field data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor={noteId}>Note</FieldLabel>
        <Textarea
          id={noteId}
          rows={3}
          required
          maxLength={NOTE_MAX}
          value={note}
          disabled={latch.pending}
          aria-invalid={error ? true : undefined}
          aria-describedby={
            error ? `${noteId}-help ${noteId}-error` : `${noteId}-help`
          }
          onChange={(event) => {
            setNote(event.target.value);
            fields.clear(noteId);
          }}
        />
        <FieldDescription id={`${noteId}-help`}>
          Say why the level stays. Do not write a name, a place or contact
          details.
        </FieldDescription>
        {error ? <FieldError id={`${noteId}-error`}>{error}</FieldError> : null}
      </Field>
    </ActionDialog>
  );
}
