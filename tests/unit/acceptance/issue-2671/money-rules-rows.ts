import { z } from "zod";

const cents = z
  .union([z.string().regex(/^[0-9]+$/), z.bigint(), z.number()])
  .transform(Number)
  .pipe(z.int().positive());

export const createdGift = z.object({
  outcome: z.literal("created"),
  donation_id: z.guid(),
  operation_id: z.guid(),
  amount: z.int().positive(),
});

export const storedDonation = z.object({
  amount: cents,
  legal_entity_id: z.guid(),
});

export const stagedGift = storedDonation.extend({
  id: z.guid(),
  revision: z.string().min(1),
});

export const reviewState = z.object({
  amount: cents,
  revision: z.string().min(1),
  allocation_status: z.string().min(1),
  reviewed_at: z.string().min(1).nullable(),
});

const storedLine = storedDonation.extend({
  line_number: z.int().positive(),
  fund_id: z.guid().nullable(),
  missionary_id: z.guid().nullable(),
  is_fee_cover: z.boolean(),
});

const lines = z.array(storedLine);
export const storedLines = (rows: unknown) => lines.parse(rows);

const count = z.int().nonnegative();
export const reviewCounts = z.object({ audit: count, commands: count });

export const footprintRow = z.record(
  z.enum([
    "intakes",
    "lines",
    "contacts",
    "keys",
    "requests",
    "audit",
    "commands",
    "donors",
    "parties",
    "staged",
    "allocations",
    "holds",
  ]),
  count,
);

export type Footprint = z.infer<typeof footprintRow>;

export type StoredLine = z.infer<typeof storedLine>;

export type StoredDonation = z.infer<typeof storedDonation>;

export type ReviewState = z.infer<typeof reviewState>;
