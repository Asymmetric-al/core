import { z } from "zod";

import { shownGiftPurposes } from "../../donor-portal/model";

import type { Json, JsonObject } from "@asym/database/types";

const cents = z.number().int().nonnegative();

const donorLines = z.array(
  z.object({
    fund_id: z.string().nullable(),
    fund_name: z.string().nullable(),
    missionary_id: z.string().nullable(),
    worker_public_name: z.string().nullable(),
    given_amount_cents: cents,
  }),
);

const purposeChange = z.object({
  amount: z.object({ from: cents, to: cents }),
  lines: z.object({ from: donorLines, to: donorLines }),
  feeCoverCents: cents,
});

const effectObject = z.custom<JsonObject>(
  (value) => z.record(z.string(), z.unknown()).safeParse(value).success,
);

export function donorChangeEffect(data: Json): Json {
  const effect = effectObject.parse(data);

  if (!("lines" in effect)) {
    return effect;
  }

  const { lines: _lines, feeCoverCents: _feeCoverCents, ...rest } = effect;
  const { amount, lines, feeCoverCents } = purposeChange.parse(effect);

  return {
    ...rest,
    shown: {
      from: shownGiftPurposes({
        lines: lines.from,
        feeCoverCents,
        amountCents: amount.from,
      }),
      to: shownGiftPurposes({
        lines: lines.to,
        feeCoverCents,
        amountCents: amount.to,
      }),
    },
  };
}
