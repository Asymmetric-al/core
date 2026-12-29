import { supportAssociationEndReasonSchema } from "@asym/api/field-accounts/answer";
import { z } from "zod";

import { workerSchema } from "@/features/mission-control/workers/workers-api";

const PASSED = "Choose a time that hasn’t passed.";

export function chosenTime(value: string) {
  const at = new Date(value);
  const [year, month, day, hour, minute] = value.split(/[-T:]/u).map(Number);

  return /^\d{4}-/u.test(value) &&
    at.getUTCFullYear() <= 9999 &&
    at.getFullYear() === year &&
    at.getMonth() + 1 === month &&
    at.getDate() === day &&
    at.getHours() === hour &&
    at.getMinutes() === minute
    ? at
    : undefined;
}

function timeProblem(value: string, incomplete: boolean, now: number) {
  if (incomplete) {
    return "Enter a complete date and time or clear the field.";
  }

  if (!value) {
    return null;
  }

  const at = chosenTime(value);

  if (!at) {
    return /^\d{4}-/u.test(value)
      ? "Choose a time that exists in your time zone."
      : "Enter a valid date and time with a four-digit year.";
  }

  return at.getTime() < now ? PASSED : null;
}

const association = z.object({ starts: z.string() });

export const associateSchema = (now: number, incomplete: boolean) =>
  association.superRefine(({ starts }, context) => {
    const message = timeProblem(starts, incomplete, now);

    if (message) {
      context.addIssue({ code: "custom", path: ["starts"], message });
    }
  });

export const addPersonSchema = (now: number, incomplete: boolean) =>
  association
    .extend({
      missionary: workerSchema.nullable(),
      associate: z.boolean(),
      giveAccess: z.boolean(),
    })
    .superRefine(({ missionary, associate, giveAccess, starts }, context) => {
      if (!missionary) {
        context.addIssue({
          code: "custom",
          path: ["missionary"],
          message: "Choose a missionary.",
        });
      }

      if (!associate && !giveAccess) {
        context.addIssue({
          code: "custom",
          path: ["associate"],
          message: "Choose at least one.",
        });
      }

      const message = associate ? timeProblem(starts, incomplete, now) : null;

      if (message) {
        context.addIssue({ code: "custom", path: ["starts"], message });
      }
    });

export const endAssociationSchema = (
  now: number,
  incomplete: boolean,
  start: number,
  presentEnd: string | null,
) =>
  z
    .object({
      reason: supportAssociationEndReasonSchema.nullable(),
      ends: z.string(),
    })
    .superRefine(({ reason, ends }, context) => {
      if (!reason) {
        context.addIssue({
          code: "custom",
          path: ["reason"],
          message: "Choose a reason.",
        });
      }

      const at = chosenTime(ends);
      let message = timeProblem(ends, incomplete, now);

      if (!message && at) {
        if (at.getTime() < start) {
          message = "Choose a time after the association starts.";
        } else if (presentEnd && at.getTime() >= Date.parse(presentEnd)) {
          message = "Choose a time before the end it has now.";
        }
      }

      if (message) {
        context.addIssue({ code: "custom", path: ["ends"], message });
      }
    });
