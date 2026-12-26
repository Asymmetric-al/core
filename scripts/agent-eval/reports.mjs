import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { assess } from "./score.mjs";

export function digest(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export const ranks = ["failed", "tool-failed", "recovered", "clean"];
const text = z.string().regex(/\S/u);

const identity = z.object({
  id: text,
  caseHash: text,
  environmentHash: text,
});

const planSchema = z.object({
  kind: z.literal("plan"),
  profile: text,
  effort: text,
  rounds: z.number().int().min(1).max(20),
  cases: z.array(identity).min(1),
});

const common = identity.extend({
  round: z.number().int().positive(),
  profile: text,
  started: text.optional(),
  durationMs: z.number().nonnegative().optional(),
});

const trial = z.union([
  common.extend({ outcome: z.literal("unavailable") }),
  common.extend({
    model: z.literal("gpt-6.3-astra"),
    version: text,
    effort: text,
    trace: z.array(
      z.object({
        tool: text,
        tag: text,
        args: z.record(z.string(), z.unknown()),
        error: z.boolean(),
      }),
    ),
    usage: z
      .object({
        inputTokens: z.number().int().nonnegative(),
        cachedInputTokens: z.number().int().nonnegative(),
        outputTokens: z.number().int().nonnegative(),
      })
      .optional(),
    answer: text,
    outcome: z.enum(ranks),
  }),
]);

function sameCase(task, hash, prior) {
  return (
    digest(task) === hash ||
    prior.some(
      (entry) =>
        entry.id === task.id &&
        digest({ ...task, check: entry.check }) === hash,
    )
  );
}

export function index(
  rows,
  tasks,
  versions,
  { partial = false, prior = [] } = {},
) {
  const plan = planSchema.safeParse(rows[0]);
  const report = z.array(trial).safeParse(rows.slice(1));

  if (!plan.success || !report.success) {
    throw new Error("A report contains invalid or missing Astra trial data.");
  }

  const { cases, effort, rounds, profile } = plan.data;
  const expected = new Map(cases.map((entry) => [entry.id, entry]));
  const outcomes = new Map();

  if (
    expected.size !== cases.length ||
    (!partial && report.data.length !== rounds * cases.length)
  ) {
    throw new Error("A report has a duplicate case or missing trials.");
  }

  for (const row of report.data) {
    const task = tasks.get(row.id);
    const planned = expected.get(row.id);
    const key = `${row.id} #${row.round}`;

    if (
      !task ||
      !planned ||
      !sameCase(task, row.caseHash, prior) ||
      row.caseHash !== planned.caseHash
    ) {
      throw new Error("A report does not match the planned case definitions.");
    }

    if (
      outcomes.has(key) ||
      row.round > rounds ||
      row.profile !== profile ||
      row.environmentHash !== planned.environmentHash ||
      (row.outcome !== "unavailable" && row.effort !== effort)
    ) {
      throw new Error("A report has duplicate trials or mixed environments.");
    }

    if (row.outcome === "unavailable") {
      outcomes.set(key, row);
    } else {
      versions.add(row.version);
      outcomes.set(key, {
        ...row,
        ...assess(task.check, row.trace, row.answer),
      });
    }
  }

  return outcomes;
}

export function readRows(file) {
  try {
    return readFileSync(file, "utf-8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  } catch {
    throw new Error("Could not read a JSONL report.");
  }
}
