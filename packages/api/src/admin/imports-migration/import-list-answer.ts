import { z } from "zod";

import { STATUS_WORDS } from "./import-words";
import { secondLabelAnswer } from "./reversal-answers";

export const LISTED_KINDS = [
  "people_import",
  "gift_file",
  "switch_run",
] as const;

export type ListedKind = (typeof LISTED_KINDS)[number];

export const PAGE_SIZES = [10, 20, 30, 50, 100] as const;

export const DEFAULT_PAGE_SIZE = 20;

const LAST_PAGE = 1_000_000;

const daySchema = z.iso
  .date()
  .refine((day) => day >= "1900-01-01")
  .nullable()
  .catch(null);

const wantedSchema = z.object({
  attention: z.literal("yes").nullable().catch(null),
  kind: z.enum(LISTED_KINDS).nullable().catch(null),
  status: z
    .string()
    .refine((status) => Object.hasOwn(STATUS_WORDS, status))
    .nullable()
    .catch(null),
  person: z.guid().nullable().catch(null),
  from: daySchema,
  to: daySchema,
  page: z.coerce.number().int().min(1).max(LAST_PAGE).catch(1),
  size: z.coerce
    .number()
    .refine((size) => PAGE_SIZES.some((offered) => offered === size))
    .catch(DEFAULT_PAGE_SIZE),
});

export type ListWanted = z.output<typeof wantedSchema>;

export const LIST_PARAMETERS = wantedSchema.keyof().options;

export const wantedIn = (address: URLSearchParams): ListWanted =>
  wantedSchema.parse(
    Object.fromEntries(
      LIST_PARAMETERS.map((name) => [name, address.get(name)]),
    ),
  );

export const renamedAnswer = z
  .object({ by: z.string(), when: z.string() })
  .nullable()
  .optional();

const count = z.int().nonnegative();
const option = z.object({ value: z.string(), label: z.string() });

export const discardAnswer = z
  .object({
    state: z.enum(["due", "expired", "manual"]),
    when: z.string(),
    relative: z.string().nullable(),
    rows: count.nullable(),
  })
  .nullable();

export type DiscardNotice = z.output<typeof discardAnswer>;

export const listAnswer = z.object({
  any: z.boolean(),
  total: count,
  page: z.int().positive(),
  pageSize: z.int().positive(),
  imports: z.array(
    z.object({
      id: z.guid(),
      name: z.string().nullable(),
      kind: z.object({ code: z.enum(LISTED_KINDS), label: z.string() }),
      status: z.object({ code: z.string(), label: z.string() }),
      waiting: z.string().nullable().optional(),
      startedBy: z.string(),
      discard: discardAnswer.optional(),
      renamed: renamedAnswer,
      when: z.string(),
      rows: count.nullable(),
      outcomes: z.array(
        z.object({ code: z.string(), label: z.string(), count }),
      ),
      finishedAt: z.string().nullable().optional(),
      reversalDeadline: z.string().nullable(),
      reversalHint: z.string().nullable().optional(),
      reversalLabel: secondLabelAnswer.optional(),
    }),
  ),
  filters: z.object({
    kinds: z.array(option),
    statuses: z.array(option),
    people: z.array(option),
  }),
  offered: z.array(z.object({ kind: z.string(), label: z.string() })),
  reversal: z.literal(true).optional(),
});

export type ListAnswer = z.output<typeof listAnswer>;

export type ListedImport = ListAnswer["imports"][number];
