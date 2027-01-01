import "server-only";

import { createHash } from "node:crypto";

import { toJson } from "@asym/database/types";
import type { Json } from "@asym/database/types";
import { z } from "zod";

import {
  REPORT_REFUSED,
  refusalInWords,
} from "../admin/accounting/reports-answer";
import { readReportForAgent, readReportGapsForAgent } from "../agents/database";
import type { AgentRead, AgentRequest } from "../agents/database";
import { publishedSchemas } from "../command-registry";
import {
  ACCOUNTING_REPORT_GAPS_READ,
  ACCOUNTING_REPORT_READ,
} from "../command-registry/accounting";
import type { OpenRead } from "../command-registry/entry";
import {
  fieldPaths,
  holdsLists,
  keepFields,
  longestList,
  rowsFrom,
  withOptionalFields,
} from "./shape";

const USUAL_ROWS = 100;

const MOST_ROWS = 500;

const MOST_PROBLEMS = 5;

const CURSOR = /^(?<from>[1-9]\d{0,6})\.(?<mark>[A-Za-z0-9_-]{22})$/;

export interface Refusal {
  readonly code: string;
  readonly message: string;
  readonly retryAfterSeconds?: number;
}

export type ToolAnswer =
  | {
      readonly outcome: "answered";
      readonly content: { readonly answer: Json; readonly nextCursor?: string };
    }
  | { readonly outcome: "refused"; readonly refusal: Refusal }
  | { readonly outcome: "credential" }
  | { readonly outcome: "right" };

type Read = (request: AgentRequest, asked: Json) => Promise<AgentRead<Json>>;

const rowsSchema = z
  .int()
  .min(1)
  .max(MOST_ROWS)
  .optional()
  .describe(
    `How many rows of each list to answer with. ${USUAL_ROWS} when you leave it out.`,
  );

const cursorSchema = z
  .string()
  .regex(CURSOR)
  .optional()
  .describe(
    "nextCursor of the answer before. You then get the next rows of every list. Leave every other argument except limit as it was.",
  );

const refused = (
  code: string,
  message: string,
  more: Pick<Refusal, "retryAfterSeconds"> = {},
): ToolAnswer => ({ outcome: "refused", refusal: { code, message, ...more } });

function refusalOf(
  read: Exclude<AgentRead<Json>, { outcome: "answered" }>,
): ToolAnswer {
  switch (read.outcome) {
    case "credential":
    case "right": {
      return { outcome: read.outcome };
    }

    case "busy": {
      return refused(
        "busy",
        "Asym is busy with other requests of this agent or organization. Ask again in a few seconds.",
        { retryAfterSeconds: 2 },
      );
    }

    case "wait": {
      return refused(
        "wait",
        `This agent has used its 60 requests for this minute. Ask again in ${read.retryAfterSeconds} seconds.`,
        { retryAfterSeconds: read.retryAfterSeconds },
      );
    }

    case "too_long": {
      return refused("too_long", read.message);
    }

    case "refused": {
      return refused(read.reason, refusalInWords(read));
    }

    case "not_permitted_or_not_found": {
      return refused("not_found", "Accounting wasn’t found.");
    }

    case "invalid_input": {
      return refused("invalid_input", "Check the arguments and ask again.");
    }

    default: {
      return read satisfies never;
    }
  }
}

const problemsOf = ({ issues }: z.ZodError) =>
  issues
    .slice(0, MOST_PROBLEMS)
    .map(({ path, message }) =>
      path.length > 0 ? `${path.join(".")}: ${message}` : message,
    )
    .join("; ")
    .slice(0, 500);

const markOf = (values: readonly Json[]) =>
  createHash("sha256")
    .update(JSON.stringify(values), "utf-8")
    .digest("base64url")
    .slice(0, 22);

function schemaOf({
  $schema: _dialect,
  ...schema
}: z.core.JSONSchema.BaseSchema) {
  return toJson(schema);
}

function toolOf(entry: OpenRead, read: Read) {
  const { label, meaning, notSameAs, capability, agents } = entry;
  const answer = schemaOf(publishedSchemas(entry).answer);
  const paths = fieldPaths(answer);
  const [first = "", ...others] = paths;

  const filled: Record<string, true> = Object.fromEntries(
    entry.serverFills.map((field) => [field, true]),
  );

  const pages = holdsLists(answer)
    ? { limit: rowsSchema, cursor: cursorSchema }
    : {};

  const asks = entry.input.omit(filled).extend({
    ...pages,
    fields: z
      .array(z.enum([first, ...others]))
      .min(1)
      .optional()
      .describe(
        "Only these fields of the answer. You get all of them when you leave it out.",
      ),
  });

  const extras = z.object({
    fields: z.array(z.string()).optional(),
    limit: z.number().default(USUAL_ROWS),
    cursor: z.string().optional(),
  });

  const name = entry.name.replaceAll(".", "_");

  return {
    name,
    entry,
    capability,
    described: {
      name,
      title: label,
      description: [
        meaning,
        notSameAs.length > 0 ? `It isn’t: ${notSameAs.join("; ")}.` : "",
        agents.leftOut ?? "",
      ]
        .filter((part) => part !== "")
        .join(" "),
      inputSchema: schemaOf(
        z.toJSONSchema(asks, { target: "draft-2020-12", io: "input" }),
      ),
      outputSchema: {
        type: "object",
        properties: {
          answer: withOptionalFields(answer),
          nextCursor: { type: "string" },
        },
        required: ["answer"],
        additionalProperties: false,
      },
      annotations: {
        title: label,
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    prepare(args: Json) {
      const parsed = asks.strict().safeParse(args);

      if (!parsed.success) {
        return { ready: false, problem: problemsOf(parsed.error) } as const;
      }

      const { fields, limit, cursor } = extras.parse(parsed.data);

      const asked = toJson(
        Object.fromEntries(
          Object.entries(parsed.data).filter(
            ([field]) => !Object.hasOwn(extras.shape, field),
          ),
        ),
      );

      return {
        ready: true,
        run: async (request: AgentRequest): Promise<ToolAnswer> => {
          const result = await read(request, asked);

          if (result.outcome !== "answered") {
            return refusalOf(result);
          }

          const mark = markOf([
            name,
            asked,
            paths.filter((field) => fields?.includes(field)),
            result.answer,
          ]);

          const place = cursor ? CURSOR.exec(cursor)?.groups : null;

          if (place && place.mark !== mark) {
            return refused("report_changed", REPORT_REFUSED.report_changed);
          }

          const from = Number(place?.from ?? 0);
          const to = from + limit;

          const kept = fields
            ? keepFields(result.answer, fields)
            : result.answer;

          const answered = { answer: rowsFrom(kept, from, to) };

          return {
            outcome: "answered",
            content:
              longestList(kept) > to
                ? { ...answered, nextCursor: `${to}.${mark}` }
                : answered,
          };
        },
      } as const;
    },
  };
}

async function readReportInOneOrder(request: AgentRequest, asked: Json) {
  const read = await readReportForAgent(request, asked);

  if (read.outcome !== "answered" || read.answer.state !== "found") {
    return read;
  }

  const { report } = read.answer;

  const figures = report.figures
    .map((figure) => ({ figure, text: JSON.stringify(figure) }))
    .sort((one, other) => (one.text < other.text ? -1 : 1))
    .map(({ figure }) => figure);

  return {
    ...read,
    answer: { ...read.answer, report: { ...report, figures } },
  };
}

export const AGENT_TOOLS = [
  toolOf(ACCOUNTING_REPORT_READ, readReportInOneOrder),
  toolOf(ACCOUNTING_REPORT_GAPS_READ, readReportGapsForAgent),
] as const;

export const AGENT_SCOPES = [
  ...new Set(AGENT_TOOLS.map(({ capability }) => capability)),
];
