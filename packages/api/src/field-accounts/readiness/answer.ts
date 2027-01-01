import { z } from "zod";

import { profileSchema } from "../publication/answer";

const proofClass = z.enum([
  "synthetic",
  "shared_unverified",
  "production_unverified",
]);

const checkedAt = z.iso.datetime({ offset: true });

const reference = {
  readinessId: z.guid(),
  readinessSha256: z.string().regex(/^[0-9a-f]{64}$/u),
};

export const objections = z.array(z.string().regex(/^[a-z_]+$/u));

export const readinessSchema = z.strictObject({
  outcome: z.literal("found"),
  checkedAt,
  version: z.int().nonnegative(),
  proofClass: proofClass.nullable(),
  manifestId: z.guid().nullable(),
  shadowId: z.guid().nullable(),
  throughDate: z.iso.date().nullable(),
  timeZone: z.string().nullable(),
  boundaryAt: checkedAt.nullable(),
  accounts: z.int().positive(),
  readers: z.strictObject({
    takingPart: z.int().nonnegative(),
    withAccess: z.int().nonnegative(),
    nobodyCanOpen: z.int().nonnegative(),
  }),
  firstCycle: z.enum(["monthly", "biweekly"]),
  publication: z.union([
    z.strictObject({
      version: z.literal(0),
      profile: z.null(),
      effectiveAt: z.null(),
    }),
    z.strictObject({
      version: z.int().positive(),
      profile: profileSchema,
      effectiveAt: checkedAt,
    }),
  ]),
  optional: z.union([z.tuple([]), z.tuple([z.literal("support_publication")])]),
  faults: objections,
  productionFaults: objections,
  changes: objections,
  review: z
    .strictObject({
      ...reference,
      recordedAt: checkedAt,
      proofClass,
    })
    .nullable(),
});

export const preparedReadinessSchema = z.strictObject({
  ...reference,
  outcome: z.enum(["applied", "exact_replay"]),
  version: z.int().positive(),
  superseded: z.boolean(),
});

export type Readiness = z.infer<typeof readinessSchema>;
