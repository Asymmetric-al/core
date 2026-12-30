import { isDeepStrictEqual } from "node:util";

import { assertPlanCurrent } from "@asym/lib/import/text";

import { chosenModes, clearedFields, columnsToRead } from "./column-modes";
import { reviewOf } from "./import-files";
import type { CleanFile } from "./import-files";
import type { PeopleFieldCatalog } from "./import-owners";
import type { ImportMapping } from "./import-records";
import type { OutcomeCode } from "./outcome-codes";
import { clearsInPlan, currentStoredPlan, modesInPlan } from "./stored-plan";

export function planRefusal(
  content: string,
  file: Pick<CleanFile, "accepted" | "digest" | "stored">,
  catalog: PeopleFieldCatalog,
  mapping: Pick<ImportMapping, "version"> & {
    readonly columns?: ImportMapping["columns"];
    readonly sheet?: ImportMapping["sheet"];
    readonly headerRow?: number;
  },
  sourceDigest?: string,
): OutcomeCode | undefined {
  const plan = currentStoredPlan(content, sourceDigest);

  if (
    plan === undefined ||
    plan.sheet?.ordinal !== file.stored.sheet ||
    (mapping.headerRow !== undefined &&
      (mapping.headerRow !== plan.headerRow ||
        mapping.sheet?.ordinal !== plan.sheet?.ordinal ||
        mapping.sheet?.name !== plan.sheet?.name))
  ) {
    return "check_out_of_date";
  }

  if (
    mapping.columns !== undefined &&
    !isDeepStrictEqual(
      [
        chosenModes(mapping.columns, catalog.fields),
        clearedFields(mapping.columns, catalog.fields),
      ],
      [modesInPlan(content), clearsInPlan(content)],
    )
  ) {
    return "check_out_of_date";
  }

  const { ok } = assertPlanCurrent(plan, {
    ...plan,
    sourceDigest: file.digest,
    target: file.accepted.target,
    ...reviewOf(
      {
        version: mapping.version,
        columns:
          mapping.columns === undefined
            ? plan.mapping.columns
            : columnsToRead(mapping.columns, catalog.fields),
      },
      catalog,
    ),
  });

  return ok ? undefined : "check_out_of_date";
}
