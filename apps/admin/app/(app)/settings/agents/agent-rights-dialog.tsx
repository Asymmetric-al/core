"use client";

import type { Agent } from "@asym/api/admin/agents/answers";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { useMutation } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import type { SubmitEvent } from "react";
import { toast } from "sonner";

import { NotDone } from "./agent-parts";
import {
  dateFieldValue,
  endOfDay,
  inDays,
  isPast,
  rightsExpiry,
  rightsSentence,
  rightWords,
} from "./agent-text";
import { makeAgent, setAgentRights } from "./agents-api";
import { useAgentDates } from "./use-agent-dates";

const SUGGESTED_DAYS = 90;

const NAME_PROBLEM = "Give the agent a name.";

const END_PROBLEM =
  "Choose a complete date, today or later, or leave this empty.";

const MAKE_WORDS = {
  title: "New agent",
  save: "Make agent",
  saving: "Making agent…",
  saved: "Agent made",
  failed: "The agent wasn’t made",
} as const;

const changeWords = (name: string) => ({
  title: `Rights of ${name}`,
  save: "Save rights",
  saving: "Saving rights…",
  saved: "Rights saved",
  failed: "The rights weren’t saved",
});

interface Draft {
  readonly agentId: string;
  readonly name: string;
  readonly chosen: readonly string[];
  readonly originalLastDay: string | null;
  readonly lastDay: string;
}

function lastDayOf({ rights, expiresAt }: Agent) {
  if (rights.length === 0 || isPast(expiresAt)) {
    return null;
  }

  return expiresAt === null
    ? ""
    : dateFieldValue(rightsExpiry(expiresAt).lastDay);
}

function draftOf(agent: Agent | null, lendable: readonly string[]): Draft {
  const originalLastDay = agent === null ? null : lastDayOf(agent);

  return {
    agentId: agent?.id ?? crypto.randomUUID(),
    name: agent?.name ?? "",
    chosen: (agent?.rights ?? [])
      .map(({ capability }) => capability)
      .filter((capability) => lendable.includes(capability)),
    originalLastDay,
    lastDay: originalLastDay ?? dateFieldValue(inDays(SUGGESTED_DAYS)),
  };
}

export function AgentRightsDialog({
  agent,
  lendable,
  suspended = false,
  onClose,
  onReadAgain,
  onSaved,
}: {
  agent: Agent | null;
  lendable: readonly string[];
  suspended?: boolean;
  onClose: () => void;
  onReadAgain: () => Promise<void>;
  onSaved?: (agentId: string) => void;
}) {
  const id = useId();
  const dates = useAgentDates();
  const words = agent === null ? MAKE_WORDS : changeWords(agent.name);
  const [draft, setDraft] = useState(() => draftOf(agent, lendable));
  const [submitted, setSubmitted] = useState(false);
  const [endIsPartial, setEndIsPartial] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLInputElement>(null);
  const nameMissing = draft.name.trim() === "";
  const chosen = draft.chosen.filter((right) => lendable.includes(right));

  const expiresAt =
    agent !== null && draft.lastDay === draft.originalLastDay
      ? agent.expiresAt
      : endOfDay(draft.lastDay);

  const endWrong =
    endIsPartial ||
    (draft.lastDay !== "" && (expiresAt === null || isPast(expiresAt)));

  const save = useMutation({
    mutationFn: async () => {
      const given = {
        agentId: draft.agentId,
        capabilities: chosen,
        expiresAt,
      };

      return agent === null
        ? await makeAgent({ ...given, name: draft.name })
        : await setAgentRights({ ...given, updatedAt: agent.updatedAt });
    },
    onSuccess: async ({ agentId }) => {
      toast.success(words.saved);
      onSaved?.(agentId);
      await onReadAgain();
      onClose();
    },
    onError: onReadAgain,
  });

  if (suspended) {
    return null;
  }

  const edit = (change: Partial<Draft>) => {
    setDraft((known) => ({ ...known, ...change }));
    save.reset();
  };

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (save.isPending) {
      return;
    }

    const isPartial = endRef.current?.validity.badInput ?? false;
    setSubmitted(true);
    setEndIsPartial(isPartial);

    if (nameMissing) {
      nameRef.current?.focus();
    } else if (endWrong || isPartial) {
      endRef.current?.focus();
    } else {
      save.mutate();
    }
  };

  const nameProblem = submitted && nameMissing;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) {
          onClose();
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{words.title}</DialogTitle>
          <DialogDescription>
            An agent works for you with rights you give it. It can never do more
            than you can, and it ends when you leave or your role changes.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-6" noValidate>
          <FieldGroup>
            {agent === null ? (
              <Field data-invalid={nameProblem || undefined}>
                <FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
                <Input
                  id={`${id}-name`}
                  ref={nameRef}
                  value={draft.name}
                  maxLength={120}
                  required
                  autoComplete="off"
                  disabled={save.isPending}
                  aria-invalid={nameProblem || undefined}
                  aria-describedby={
                    nameProblem
                      ? `${id}-name-error ${id}-name-hint`
                      : `${id}-name-hint`
                  }
                  onChange={(event) => edit({ name: event.target.value })}
                />
                {nameProblem ? (
                  <FieldError id={`${id}-name-error`}>
                    {NAME_PROBLEM}
                  </FieldError>
                ) : null}
                <FieldDescription id={`${id}-name-hint`}>
                  What it helps with, like “Monthly reports”. Administrators see
                  it here and in the audit log, so don’t use a person’s name.
                  You can’t change it later.
                </FieldDescription>
              </Field>
            ) : null}
            <FieldSet disabled={save.isPending}>
              <FieldLegend variant="label">What it can do</FieldLegend>
              {lendable.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  You don’t have a right that agents can have.
                </p>
              ) : (
                lendable.map((capability) => {
                  const right = rightWords(capability);
                  const field = `${id}-${capability}`;

                  return (
                    <Field key={capability} orientation="horizontal">
                      <Checkbox
                        id={field}
                        checked={chosen.includes(capability)}
                        disabled={save.isPending}
                        aria-describedby={`${field}-hint`}
                        onCheckedChange={(checked) =>
                          edit({
                            chosen: lendable.filter((other) =>
                              other === capability
                                ? checked
                                : chosen.includes(other),
                            ),
                          })
                        }
                      />
                      <FieldContent>
                        <FieldLabel htmlFor={field}>{right.label}</FieldLabel>
                        <FieldDescription id={`${field}-hint`}>
                          {right.detail}
                        </FieldDescription>
                      </FieldContent>
                    </Field>
                  );
                })
              )}
            </FieldSet>
            <Field data-invalid={endWrong || undefined}>
              <FieldLabel htmlFor={`${id}-end`}>Last day (optional)</FieldLabel>
              <Input
                id={`${id}-end`}
                ref={endRef}
                type="date"
                value={draft.lastDay}
                disabled={save.isPending}
                aria-invalid={endWrong || undefined}
                aria-describedby={
                  endWrong ? `${id}-end-error ${id}-end-hint` : `${id}-end-hint`
                }
                onBlur={(event) =>
                  setEndIsPartial(event.target.validity.badInput)
                }
                onChange={(event) => {
                  setEndIsPartial(event.target.validity.badInput);
                  edit({ lastDay: event.target.value });
                }}
              />
              {endWrong ? (
                <FieldError id={`${id}-end-error`}>{END_PROBLEM}</FieldError>
              ) : null}
              <FieldDescription id={`${id}-end-hint`}>
                Choose a new date for access through the end of that day. Leave
                it empty for no end.
              </FieldDescription>
            </Field>
          </FieldGroup>
          {endWrong ? null : (
            <p id={`${id}-result`} className="text-sm font-medium">
              {rightsSentence(
                draft.name,
                chosen,
                expiresAt && dates.rightsEnd(expiresAt),
              )}
            </p>
          )}
          {save.isError ? (
            <NotDone
              title={words.failed}
              error={save.error}
              again={words.save}
            />
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={save.isPending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={save.isPending}
              aria-describedby={endWrong ? undefined : `${id}-result`}
            >
              {save.isPending ? words.saving : words.save}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
