import { MAPPING_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";
import { tidyName } from "@asym/api/admin/imports-migration/import-name";
import { exceedsMappingLimit } from "@asym/api/admin/imports-migration/mapping-answers";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldLabel,
  FieldError,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import { latestShown, Problem } from "../import-page/parts";
import { SAVE_ERROR, UNKNOWN, writeMapping } from "./mapping-api";
import type { Edit } from "./mapping-rows";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

function invalid(name: string, expected: string | null) {
  if (expected !== null && name !== expected) {
    return MAPPING_WORDS.mustMatch;
  }

  if (!name) {
    return MAPPING_WORDS.needed;
  }

  return exceedsMappingLimit(name) ? MAPPING_WORDS.tooLong : undefined;
}

export function EditMapping({
  edit,
  isRefreshed,
  close,
  onRefused,
}: {
  edit: Edit;
  isRefreshed: boolean;
  close: (saved: boolean) => void;
  onRefused: (error: Error) => void;
}) {
  const remove = edit.activity === "deleted";
  const [text, setText] = useState(remove ? "" : edit.name);
  const [problem, setProblem] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const name = remove ? text : tidyName(text);
  const sent = useRef<{ name: string; operationId: string } | null>(null);

  const save = useMutation({
    gcTime: 0,
    retry: false,
    mutationFn: async () => {
      if (sent.current?.name !== name) {
        sent.current = { name, operationId: crypto.randomUUID() };
      }

      return await writeMapping({
        ...edit.target,
        activity: edit.activity,
        name,
        operationId: sent.current.operationId,
      });
    },
    onSuccess: () => close(true),
    onError: (error) => {
      input.current?.focus();
      onRefused(error);
    },
  });

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  return (
    <form
      aria-labelledby={`${id}-title`}
      noValidate
      className="flex max-w-xl flex-col gap-4 rounded-lg border p-4"
      onSubmit={(event) => {
        event.preventDefault();

        if (save.isPending) {
          return;
        }

        const issue = invalid(name, remove ? edit.name : null);
        setProblem(issue);

        if (issue) {
          input.current?.focus();

          return;
        }

        save.mutate();
      }}
    >
      <h3 id={`${id}-title`} className="font-semibold wrap-anywhere">
        {remove ? `Delete “${edit.name}”?` : `Rename “${edit.name}”`}
      </h3>
      <p className="text-sm text-muted-foreground" id={`${id}-help`}>
        {remove ? MAPPING_WORDS.removeHelp : MAPPING_WORDS.renameHelp}
      </p>
      <Field data-invalid={problem ? true : undefined}>
        <FieldLabel htmlFor={id}>
          {remove ? MAPPING_WORDS.confirmName : MAPPING_WORDS.newName}
        </FieldLabel>
        <Input
          id={id}
          ref={input}
          value={text}
          readOnly={save.isPending}
          autoComplete="off"
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? `${id}-problem ${id}-help` : `${id}-help`}
          onChange={(event) => {
            setText(event.target.value);
            setProblem(undefined);
            save.reset();
          }}
        />
        {problem ? (
          <FieldError id={`${id}-problem`}>{problem}</FieldError>
        ) : null}
      </Field>
      <Problem
        error={save.error}
        otherwise={isUnknownOutcome(save.error) ? UNKNOWN : SAVE_ERROR}
        nextStep={latestShown(save.error, isRefreshed)}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          disabled={save.isPending}
          variant={remove ? "destructive" : "default"}
        >
          {remove ? MAPPING_WORDS.removeAction : MAPPING_WORDS.save}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={save.isPending}
          onClick={() => close(false)}
        >
          {MAPPING_WORDS.cancel}
        </Button>
      </div>
    </form>
  );
}
