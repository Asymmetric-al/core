"use client";

import { useMutation } from "@tanstack/react-query";
import * as React from "react";

import { ownApiFetch } from "@asym/database/own-api";

import { readErrorText } from "../http/parse-json-response";

import type { AdminCrmNoteCreateResponse } from "@asym/database/types";
import type { UseMutationOptions } from "@tanstack/react-query";

type Submission = { key: string; payload: string };

export type CrmNoteInput = {
  body: string;
  title: string;
  linkedRecordId?: string | null;
  linkedRecordLabel?: string | null;
  linkedRecordType?:
    | "donor_profile"
    | "missionary_profile"
    | "organization"
    | null;
  visibility?: "standard" | "restricted";
};

type ExactCrmNoteInput<Input extends CrmNoteInput> = Input & {
  [Key in Exclude<keyof Input, keyof CrmNoteInput>]: never;
};

function canonicalPayload(input: CrmNoteInput): string {
  return JSON.stringify({
    body: input.body,
    linkedRecordId: input.linkedRecordId,
    linkedRecordLabel: input.linkedRecordLabel,
    linkedRecordType: input.linkedRecordType,
    title: input.title,
    visibility: input.visibility,
  });
}

async function postCrmNote(
  payload: string,
  idempotencyKey: string,
): Promise<AdminCrmNoteCreateResponse> {
  const response = await ownApiFetch("/api/admin/crm/notes", {
    body: payload,
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    method: "POST",
  });

  if (!response.ok) {
    throw new Error(
      await readErrorText(
        response,
        `Failed to save CRM note (${response.status})`,
      ),
    );
  }

  return (await response.json()) as AdminCrmNoteCreateResponse;
}

export function useCrmNoteSubmission<Input extends CrmNoteInput = CrmNoteInput>(
  options: Omit<
    UseMutationOptions<
      AdminCrmNoteCreateResponse,
      Error,
      ExactCrmNoteInput<Input>
    >,
    "mutationFn"
  > = {},
) {
  const pending = React.useRef<Submission | null>(null);

  return useMutation<
    AdminCrmNoteCreateResponse,
    Error,
    ExactCrmNoteInput<Input>
  >({
    ...options,
    mutationFn: (input) => {
      const payload = canonicalPayload(input);

      const submission =
        pending.current?.payload === payload
          ? pending.current
          : { key: crypto.randomUUID(), payload };

      pending.current = submission;

      return postCrmNote(payload, submission.key);
    },
    onSuccess: (...args) => {
      if (pending.current?.payload === canonicalPayload(args[1])) {
        pending.current = null;
      }

      return options.onSuccess?.(...args);
    },
  });
}
