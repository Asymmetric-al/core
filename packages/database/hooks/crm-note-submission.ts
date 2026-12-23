"use client";

import { useMutation } from "@tanstack/react-query";
import * as React from "react";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

import { readErrorText } from "../http/parse-json-response";
import { watchWaitingChange } from "../session-hold";

import type { UseMutationOptions } from "@tanstack/react-query";

const noteReceiptSchema = z.looseObject({
  note: z.looseObject({
    id: z.string(),
    tenantId: z.string().optional(),
    title: z.string().optional(),
    body: z.string().optional(),
    bodyPreview: z.string().optional(),
    authorName: z.string().optional(),
    linkedRecordId: z.string().nullish(),
    linkedRecordLabel: z.string().nullish(),
    linkedRecordType: z.string().nullish(),
    visibility: z.enum(["standard", "restricted"]).optional(),
    source: z.literal("local").optional(),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional(),
  }),
  commandLogId: z.string().optional(),
  duplicate: z.boolean().optional(),
  rollback: z.looseObject({ existingCrmPath: z.literal("/crm") }).optional(),
});

type CrmNoteReceipt = z.output<typeof noteReceiptSchema>;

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
): Promise<CrmNoteReceipt> {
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

  return noteReceiptSchema.parse(await response.json());
}

export function useCrmNoteSubmission<Input extends CrmNoteInput = CrmNoteInput>(
  options: Omit<
    UseMutationOptions<CrmNoteReceipt, Error, ExactCrmNoteInput<Input>>,
    "mutationFn" | "onMutate"
  > = {},
) {
  const pending = React.useRef<Submission | null>(null);
  const waiting = React.useRef(new WeakMap<CrmNoteInput, () => boolean>());

  return useMutation<CrmNoteReceipt, Error, ExactCrmNoteInput<Input>>({
    ...options,
    onMutate: (input) => {
      waiting.current.set(input, watchWaitingChange());
    },
    mutationFn: async (input) => {
      if (waiting.current.get(input)?.()) {
        throw new Error("The session ended before this note was sent.");
      }

      const payload = canonicalPayload(input);

      const submission =
        pending.current?.payload === payload
          ? pending.current
          : { key: crypto.randomUUID(), payload };

      pending.current = submission;

      return await postCrmNote(payload, submission.key);
    },
    onSuccess: (...args) => {
      if (pending.current?.payload === canonicalPayload(args[1])) {
        pending.current = null;
      }

      return options.onSuccess?.(...args);
    },
  });
}
