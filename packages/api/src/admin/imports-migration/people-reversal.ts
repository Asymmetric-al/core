import { z } from "zod";

import type { AccessSubject } from "./access-subject";

export const PASS_CODES = {
  field: "last_write",
  tags: "last_write",
  contact: "unused",
  address: "unused",
  list: "unused",
  mailbox: "unused",
  link: "unused",
  person: "untouched",
  household: "untouched",
} as const;

export const STAY_CODES = [
  "edited",
  "later_import",
  "tags_changed",
  "detail_changed",
  "sent",
  "confirmed",
  "household_used",
  "member_remains",
  "erased",
  "merged",
  "gift",
  "draft_gift",
  "pledge",
  "recurring_gift",
  "note",
  "task",
  "file",
  "relationship",
  "consent",
  "restriction_event",
  "portal_account",
  "staff_assignment",
  "decided_duplicate",
  "activity",
] as const;

export type StayCode = (typeof STAY_CODES)[number];

const count = z.int().positive();

const writeId = z
  .guid()
  .nullish()
  .transform((id) => id ?? null);

const before = z.object({
  state: z.enum(["absent", "null", "empty", "value"]),
  write_id: writeId,
});

const place = { row_number: count, ordinal: count };

const unit = {
  ...place,
  record_id: z.guid(),
  write_id: writeId,
  covered: count,
};

const field = { ...unit, field_key: z.string().min(1) };
const item = { ...unit, item_id: z.guid() };
const detail = { ...field, item_id: z.guid() };

export const excludedUnit = z.object({
  ...place,
  code: z.enum([
    "never_removed",
    "evidence_kept",
    "member_remains",
    "tags_changed",
  ]),
});

export const reversalUnit = z.discriminatedUnion("target", [
  z.object({ ...field, target: z.literal("field"), before }),
  z.object({ ...unit, target: z.literal("tags"), before }),
  z.object({
    ...detail,
    target: z.literal("contact"),
    main: z.object({ write_id: z.guid(), before }).nullish(),
  }),
  z.object({
    ...detail,
    target: z.literal("address"),
    ended: z
      .array(z.object({ item_id: z.guid(), write_id: z.guid(), before }))
      .nullish(),
  }),
  z.object({ ...detail, target: z.literal("list"), parent_id: z.guid() }),
  z.object({ ...field, target: z.literal("mailbox") }),
  z.object({ ...item, target: z.literal("link"), parent_id: z.guid() }),
  z.object({
    ...unit,
    target: z.literal("person"),
    kind: z.enum(["person_created", "person_unarchived"]),
  }),
  z.object({
    ...item,
    target: z.literal("household"),
    members: z.array(
      z.object({
        record_id: z.guid(),
        link_id: z.guid(),
        created: z.boolean(),
      }),
    ),
  }),
]);

export type ReversalUnit = z.output<typeof reversalUnit>;

export type ReversalCheck =
  | { readonly answer: "passes" | "paused" | "authority_lost" }
  | { readonly answer: "stays"; readonly code: StayCode };

export interface ReversalQuestion {
  readonly actingPerson: AccessSubject;
  readonly importId: string;
  readonly reversalId: string;
}

export interface PeopleCorrection {
  readonly works: (scope: { readonly tenantId: string }) => Promise<boolean>;
  readonly inspect: (
    question: ReversalQuestion,
    units: readonly ReversalUnit[],
  ) => Promise<readonly ReversalCheck[]>;
}

export const LIVE_PEOPLE_CORRECTION: PeopleCorrection | undefined = undefined;
