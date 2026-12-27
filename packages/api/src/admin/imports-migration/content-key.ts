import { createHash } from "node:crypto";

import { CELL_RULES_VERSION } from "@asym/lib/import/cells";
import type { ImportPlanRow } from "@asym/lib/import/text";

import { hasAddress } from "./column-use";
import type { ColumnUse } from "./column-use";

export const contentKey = (
  { effects }: Pick<ImportPlanRow, "effects">,
  use: ColumnUse,
  rulesVersion = CELL_RULES_VERSION,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        ...effects.map(({ field, value, date, country }) =>
          date === undefined && country === undefined
            ? [field, value]
            : [field, value, date ?? null, country ?? null, rulesVersion],
        ),
        ...(hasAddress(use, effects)
          ? [{ fromAddressService: use.fromAddressService }]
          : []),
      ]),
    )
    .digest("hex");
