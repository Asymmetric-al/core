import type { recordSupportRequestSchema } from "@asym/api/admin/support-hub/schemas";

import type { RequestChannel } from "./conversation-origin";
import type { z } from "zod";

export interface RequestDraft {
  channel: RequestChannel | null;
  title: string;
  account: string;
  personName: string;
  callback: string;
  day: string;
  time: string;
  inboxId: string | null;
}

export type RequestProblems = Partial<Record<keyof RequestDraft, string>>;

export type SentRequest = z.output<typeof recordSupportRequestSchema>;

type RecordedRequest = Omit<SentRequest, "requestId">;

type RequestCheck =
  | { problems: RequestProblems; request: null }
  | { problems: null; request: RecordedRequest };

const LIMITS = {
  title: 200,
  account: 5000,
  personName: 200,
  callback: 200,
} as const;

export const UNCOVERED = "Nobody covers this inbox.";

const TEXTS = ["title", "account", "personName", "callback"] as const;

export const emptyRequest = (inboxId: string | null): RequestDraft => ({
  channel: null,
  title: "",
  account: "",
  personName: "",
  callback: "",
  day: "",
  time: "",
  inboxId,
});

export const hasTypedRequest = (draft: RequestDraft) =>
  draft.channel !== null ||
  [
    draft.title,
    draft.account,
    draft.personName,
    draft.callback,
    draft.day,
    draft.time,
  ].some((value) => value.trim() !== "");

function tooLong(draft: RequestDraft): RequestProblems {
  return Object.fromEntries(
    TEXTS.flatMap((field) => {
      const over = draft[field].trim().length - LIMITS[field];

      return over > 0
        ? [
            [
              field,
              `This can have ${LIMITS[field].toLocaleString("en-US")} characters. Remove ${over}.`,
            ],
          ]
        : [];
    }),
  );
}

const DAY = 86_400_000;
const MINUTE = 60_000;

function momentsAt(day: string, time: string): number[] {
  const wall = Date.parse(`${day}T${time}Z`);

  const offsetAt = (moment: number) =>
    new Date(moment).getTimezoneOffset() * MINUTE;

  const moments = [wall - DAY, wall + DAY].flatMap((near) => {
    const moment = wall + offsetAt(near);

    return moment - offsetAt(moment) === wall ? moment : [];
  });

  return [...new Set(moments)];
}

export function checkRequest(
  draft: RequestDraft,
  covered: ReadonlySet<string>,
  now: Date,
): RequestCheck {
  const { channel, inboxId, day, time } = draft;
  const problems = tooLong(draft);
  const moments = day && time ? momentsAt(day, time) : [];
  const [moment] = moments;

  if (!channel) {
    problems.channel = "Choose how they asked.";
  }

  if (draft.title.trim() === "") {
    problems.title = "Say what it is about.";
  }

  if (draft.account.trim() === "") {
    problems.account = "Write down what they asked for.";
  }

  if (!inboxId) {
    problems.inboxId = "Choose an inbox.";
  } else if (!covered.has(inboxId)) {
    problems.inboxId = UNCOVERED;
  }

  if (time && !day) {
    problems.day = "Choose the day too.";
  } else if (day && new Date(`${day}T${time || "00:00"}`) > now) {
    problems[time ? "time" : "day"] = "This is in the future.";
  } else if (time && moments.length !== 1) {
    problems.time =
      "The clocks changed at this time. Leave the time empty, or choose another one.";
  }

  if (!channel || !inboxId || Object.keys(problems).length > 0) {
    return { problems, request: null };
  }

  return {
    problems: null,
    request: {
      channel,
      inboxId,
      title: draft.title.trim(),
      account: draft.account.trim(),
      personName: draft.personName.trim() || null,
      callback: draft.callback.trim() || null,
      receivedAt: moment === undefined ? null : new Date(moment).toISOString(),
      receivedOn: time ? null : day || null,
    },
  };
}
