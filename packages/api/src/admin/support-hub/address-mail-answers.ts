import { z } from "zod";

const time = z.iso.datetime({ offset: true });

export const heldSupportMailAnswer = z.discriminatedUnion("allowed", [
  z.object({ allowed: z.literal(false) }),
  z.object({
    allowed: z.literal(true),
    count: z.int().nonnegative(),
    morePlaces: z.int().nonnegative(),
    places: z.array(
      z.object({
        address: z.string().nullable(),
        publicAddress: z.string().nullable(),
        reason: z.string(),
        count: z.int().positive(),
        oldestAt: time,
        expiresAt: time,
      }),
    ),
  }),
]);

export type HeldSupportMail = z.output<typeof heldSupportMailAnswer>;
