"use client";

import {
  isTooLong,
  tidyName,
} from "@asym/api/admin/imports-migration/import-name";
import {
  COLUMN_WORDS,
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
import { nextTurn } from "./import-turns";
import type { ImportRead } from "./import-turns";
import { mayShow } from "./own-changes";
import { latestShown, Notice, Problem, SubmitButton } from "./parts";
import { isSignedOut, isWithdrawn } from "./polling";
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
  readonly knownFrom?: number;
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
  isHidden,
  name,
  read,
}: {
  importId: string;
  hidden: boolean;
  isHidden: boolean;
  name: string | null;
  read: ImportRead | undefined;
}) {
  const client = useQueryClient();
  const announce = useStatusAnnouncer();
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const isOpening = useRef(false);
  const hasFocus = useRef(false);
  const [draft, setDraft] = useState<Draft>();
  const view = read?.view;
  const version = view?.rename?.version;
  const isOpen = version !== undefined && draft !== undefined;
  const closed = version === undefined ? "title" : "button";
  const focusOn = isOpen ? "form" : closed;
  const shownName = hidden ? null : (view?.name ?? name);

  const isBehind =
    draft?.knownFrom !== undefined && (read?.turn ?? 0) < draft.knownFrom;

  if (isOpen && draft.knownFrom !== undefined && !isBehind) {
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

  const queryKey = importKey(importId, hidden);

  const readAgain = async () => {
    await client.invalidateQueries({ queryKey, exact: true });
  };

  const change = useImportChange({
    importId,
    isThere: !isHidden,
    comesBack: true,
    onLetGo: () => {
      setDraft(undefined);
    },
    onSaved: async () => {
      await readAgain();
      setDraft(undefined);

      if (mayShow(client, importId)) {
        announce("");
        announce(NAME_WORDS.saved);
      }
    },
    onOutOfDate: async (error) => {
      const from = nextTurn();
      await readAgain();
      const isOver = isWithdrawn(error) && !isSignedOut(error);
      const knownFrom = isOutOfDate(error) ? from : undefined;

      setDraft((written) =>
        written === undefined || isOver ? undefined : { ...written, knownFrom },
      );
    },
  });

  const refusal = isSignedOut(change.error) ? (
    <Notice title={COLUMN_WORDS.signedOutBefore} nextStep={undefined} />
  ) : (
    <Problem
      error={change.error}
      otherwise={changeProblem(change.error)}
      nextStep={latestShown(
        change.error,
        !isBehind && draft?.version === version,
      )}
    />
  );

  const problem = view === undefined || isHidden ? null : refusal;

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
            setDraft({ ...draft, knownFrom: undefined });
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
