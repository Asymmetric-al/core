import { z } from "zod";

import { LEFT_OUT_REASONS } from "../../../../packages/api/src/admin/imports-migration/column-labels";
import { givenRulesSchema } from "../../../../packages/api/src/admin/imports-migration/column-schemas";
import type {
  ImportAnswer,
  ImportColumnAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { separatorSchema } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";

const NEW_SOURCE = "0a3c6f5e-4d61-4a0b-8b1c-5e2f7d9c1a09";

const pickSchema = z.object({
  headerRow: z.number().optional(),
  separator: separatorSchema.optional(),
});

const choicesSchema = z.object({
  columns: z
    .array(
      z.object({
        column: z.number(),
        field: z.string().nullable(),
        chosen: z.boolean().optional(),
        reason: z.enum(LEFT_OUT_REASONS).optional(),
        rules: givenRulesSchema.optional(),
      }),
    )
    .min(1),
  addressService: z.boolean().optional(),
  source: z
    .union([z.object({ id: z.string() }), z.object({ name: z.string() })])
    .optional(),
});

export type SavedChoices = z.output<typeof choicesSchema>;

export interface DraftSave {
  readonly expectedRevision: number;
  readonly operationId: string;
  readonly picked?: z.output<typeof pickSchema> | undefined;
  readonly choices?: SavedChoices | undefined;
}

const editSchema = z.object({
  expectedRevision: z.number(),
  operationId: z.guid(),
});

function savedRules(
  before: ImportColumnAnswer["rules"],
  given: SavedChoices["columns"][number]["rules"],
): ImportColumnAnswer["rules"] {
  if (given === undefined) {
    return undefined;
  }

  const { override, blankTokens, ...rules } = given;

  return {
    ...rules,
    ...(blankTokens !== undefined && { blankTokens: [...blankTokens] }),
    ...(override !== undefined && {
      override:
        "reason" in override
          ? {
              reason: override.reason,
              yours: true,
              at: "2027-05-01T12:00:00Z",
              day: "May 1, 2027",
            }
          : before?.override,
    }),
  };
}

function withChoices(
  view: ImportAnswer,
  { columns, addressService, source }: SavedChoices,
): ImportAnswer {
  const { prepared } = view;

  if (!prepared?.mapping) {
    throw new Error("No columns to save.");
  }

  const { mapping, sources, fields } = prepared;
  const given = new Map(columns.map((choice) => [choice.column, choice]));

  const isAddress = (field: string | null) =>
    fields.some(({ key, address }) => key === field && address);

  const known =
    source === undefined || "id" in source || sources === undefined
      ? sources?.known
      : [...sources.known, { id: NEW_SOURCE, label: source.name }];

  const chosen =
    source !== undefined && "id" in source ? source.id : NEW_SOURCE;

  return {
    ...view,
    revision: view.revision + 1,
    plan: null,
    check: null,
    prepared: {
      ...prepared,
      ...(sources !== undefined && {
        sources: {
          ...sources,
          known: known ?? [],
          chosen: source === undefined ? sources.chosen : chosen,
        },
      }),
      mapping: {
        ...mapping,
        confirmed: false,
        ...(mapping.version !== undefined && { version: mapping.version + 1 }),
        columns: mapping.columns.map((each) => {
          const choice = given.get(each.column);

          return choice === undefined
            ? each
            : {
                ...each,
                field: choice.field,
                chosen: choice.chosen,
                reason: choice.reason,
                rules: savedRules(each.rules, choice.rules),
                ...(addressService !== undefined &&
                  isAddress(choice.field) && {
                    fromAddressService: addressService,
                  }),
              };
        }),
      },
    },
  };
}

function withPick(
  view: ImportAnswer,
  { headerRow, separator }: z.output<typeof pickSchema>,
): ImportAnswer {
  const { prepared } = view;

  if (prepared === null) {
    throw new Error("No file to save a pick for.");
  }

  return {
    ...view,
    revision: view.revision + 1,
    prepared: {
      ...prepared,
      picked: { headerRow: headerRow ?? null, separator: separator ?? null },
    },
  };
}

export function readSave(address: string, body: string): DraftSave {
  const given = z.json().parse(JSON.parse(body));
  const edit = editSchema.parse(given);

  return address.endsWith("/header-row") || address === "header-row"
    ? { ...edit, picked: pickSchema.parse(given) }
    : { ...edit, choices: choicesSchema.parse(given) };
}

export function saved(view: ImportAnswer, save: DraftSave): ImportAnswer {
  if (save.picked !== undefined) {
    return withPick(view, save.picked);
  }

  return save.choices === undefined ? view : withChoices(view, save.choices);
}

export const changedBy = (happened: string) => {
  const nextStep = "Reload to see their changes.";

  return Response.json(
    {
      error: happened,
      code: "changed_elsewhere",
      nextStep,
      present: { changedAt: "2027-05-01T10:42:00Z", happened, nextStep },
    },
    { status: OUTCOMES.changed_elsewhere.status },
  );
};

export const TOO_LATE = "Maria changed this at 10:42.";

interface AnsweredSave {
  readonly view: ImportAnswer;
  readonly response: Response;
}

export function answerSave(
  view: ImportAnswer,
  address: string,
  body: string,
): AnsweredSave {
  const save = readSave(address, body);

  if (save.expectedRevision !== view.revision) {
    return { view, response: changedBy(TOO_LATE) };
  }

  const next = saved(view, save);

  return {
    view: next,
    response: Response.json({ importId: view.id, revision: next.revision }),
  };
}
