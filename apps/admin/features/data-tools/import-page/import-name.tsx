"use client";

import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  isTooLong,
  tidyName,
} from "@asym/api/admin/imports-migration/import-name";
import {
  NAME_WORDS,
  PAGE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { RenamedBy } from "../components/renamed-by";
import { importKey, isOutOfDate, renameImport } from "./import-api";
import type { readInTurn } from "./import-turns";
import { mayShow } from "./own-changes";
import { latestShown, Problem, SubmitButton } from "./parts";
import { isWithdrawn } from "./polling";
import { changeProblem, Content, useImportChange } from "./use-import-change";

const problemOf = (name: string): string | undefined => {
  if (name === "") {
    return NAME_WORDS.needed;
  }

  return isTooLong(name) ? NAME_WORDS.tooLong : undefined;
};

interface Draft {
  readonly text: string;
  readonly version: number;
  readonly isBehind?: boolean;
}

function NameForm({
  input,
  text,
  busy,
  onWrite,
  onSave,
  onClose,
  children,
}: {
  input: RefObject<HTMLInputElement | null>;
  text: string;
  busy: boolean;
  onWrite: (text: string) => void;
  onSave: (name: string) => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const [problem, setProblem] = useState<string>();
  const isWrong = problem !== undefined;

  return (
    <form
      noValidate
      className="flex w-full max-w-xl flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();

        if (busy) {
          return;
        }

        const name = tidyName(text);
        const wrong = problemOf(name);
        setProblem(wrong);

        if (wrong === undefined) {
          onSave(name);
        } else {
          input.current?.focus();
        }
      }}
    >
      <Field data-invalid={isWrong ? true : undefined}>
        <FieldLabel htmlFor={`${id}-name`}>{NAME_WORDS.name}</FieldLabel>
        <Input
          ref={input}
          id={`${id}-name`}
          autoComplete="off"
          value={text}
          readOnly={busy}
          aria-invalid={isWrong ? true : undefined}
          aria-describedby={isWrong ? `${id}-problem` : undefined}
          onChange={(event) => {
            onWrite(event.target.value);
            setProblem(undefined);
          }}
        />
        {isWrong ? (
          <FieldError id={`${id}-problem`}>{problem}</FieldError>
        ) : null}
      </Field>
      {children}
      <div className="flex flex-wrap gap-2">
        <SubmitButton busy={busy} busyText={NAME_WORDS.saving}>
          {NAME_WORDS.save}
        </SubmitButton>
        <Button
          type="button"
          variant="outline"
          size="multiline"
          aria-disabled={busy ? true : undefined}
          onClick={() => {
            if (!busy) {
              onClose();
            }
          }}
        >
          {NAME_WORDS.cancel}
        </Button>
      </div>
    </form>
  );
}

export function ImportName({
  importId,
  hidden,
  name,
  view,
}: {
  importId: string;
  hidden: boolean;
  name: string | null;
  view: ImportAnswer | undefined;
}) {
  const client = useQueryClient();
  const announce = useStatusAnnouncer();
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const isOpening = useRef(false);
  const hasFocus = useRef(false);
  const [draft, setDraft] = useState<Draft>();
  const version = view?.rename?.version;
  const isOpen = version !== undefined && draft !== undefined;
  const closed = version === undefined ? "title" : "button";
  const focusOn = isOpen ? "form" : closed;
  const shownName = hidden ? null : (view?.name ?? name);

  if (isOpen && draft.isBehind === true && draft.version !== version) {
    setDraft({ text: draft.text, version });
  }

  useEffect(() => {
    if (isOpening.current) {
      isOpening.current = false;
      input.current?.focus();
      input.current?.select();
    }

    if (hasFocus.current && document.activeElement === document.body) {
      (focusOn === "button" ? opener : heading).current?.focus();
    }
  }, [focusOn]);

  const readLatest = async () => {
    const queryKey = importKey(importId, hidden);

    const stateNow = () =>
      client.getQueryState<Awaited<ReturnType<typeof readInTurn>>>(queryKey);

    const before = stateNow()?.dataUpdateCount;
    await client.invalidateQueries({ queryKey, exact: true });
    const state = stateNow();

    return state?.error === null && state.dataUpdateCount !== before
      ? state.data?.view
      : undefined;
  };

  const change = useImportChange({
    importId,
    comesBack: true,
    onSaved: async () => {
      await readLatest();
      setDraft(undefined);

      if (mayShow(client, importId)) {
        announce("");
        announce(NAME_WORDS.saved);
      }
    },
    onOutOfDate: async (error) => {
      const latest = await readLatest();
      const isOver = latest === undefined ? isWithdrawn(error) : !latest.rename;
      const isLate = latest === undefined && isOutOfDate(error);
      const shownNow = isLate ? version : undefined;

      setDraft((written) =>
        written === undefined || isOver
          ? undefined
          : {
              text: written.text,
              version: latest?.rename?.version ?? shownNow ?? written.version,
              isBehind: isLate,
            },
      );
    },
  });

  const problem =
    view === undefined ? null : (
      <Problem
        error={change.error}
        otherwise={changeProblem(change.error)}
        nextStep={latestShown(
          change.error,
          draft?.isBehind !== true && draft?.version === version,
        )}
      />
    );

  return (
    <div
      className="flex flex-col items-start gap-2"
      onFocusCapture={() => {
        hasFocus.current = true;
      }}
      onBlurCapture={() => {
        hasFocus.current = false;
      }}
    >
      <div className="flex max-w-full flex-wrap items-center gap-x-3 gap-y-2">
        <h2
          ref={heading}
          tabIndex={-1}
          className="min-w-0 rounded-sm text-xl font-semibold wrap-anywhere outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {shownName ?? PAGE_WORDS.hiddenName}
        </h2>
        {focusOn === "button" ? (
          <Button
            ref={opener}
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              if (version !== undefined) {
                change.reset();
                isOpening.current = true;
                setDraft({ text: view?.name ?? "", version });
              }
            }}
          >
            {NAME_WORDS.rename}
          </Button>
        ) : null}
      </div>
      <RenamedBy renamed={view?.renamed} />
      {isOpen ? (
        <NameForm
          input={input}
          text={draft.text}
          busy={change.isPending}
          onWrite={(text) => {
            setDraft({ ...draft, text });
          }}
          onSave={(given) => {
            change.mutate({
              same: `name/${draft.version}`,
              content: new Content(given),
              carryOut: async (operationId) =>
                await renameImport(importId, {
                  operationId: operationId(0),
                  expectedVersion: draft.version,
                  name: given,
                }),
            });
          }}
          onClose={() => {
            change.reset();
            setDraft(undefined);
          }}
        >
          {problem}
        </NameForm>
      ) : (
        problem
      )}
    </div>
  );
}
