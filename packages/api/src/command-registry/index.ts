import "server-only";

import { z } from "zod";

import {
  ACCOUNTING_MONTH_CHANGE,
  ACCOUNTING_REPORT_GAPS_READ,
  ACCOUNTING_REPORT_READ,
} from "./accounting";

import type { Entry } from "./entry";

export const COMMAND_REGISTRY: readonly Entry[] = Object.freeze([
  ACCOUNTING_REPORT_READ,
  ACCOUNTING_REPORT_GAPS_READ,
  ACCOUNTING_MONTH_CHANGE,
]);

export function publishedSchemas({
  input,
  answer,
  serverFills,
  agents,
}: Entry) {
  const filled: Record<string, true> = Object.fromEntries(
    serverFills.map((field) => [field, true]),
  );

  return {
    input: z.toJSONSchema(input.omit(filled), {
      target: "draft-2020-12",
      io: "input",
    }),
    answer: z.toJSONSchema(agents.open ? agents.answer : answer, {
      target: "draft-2020-12",
      io: "output",
    }),
  };
}
