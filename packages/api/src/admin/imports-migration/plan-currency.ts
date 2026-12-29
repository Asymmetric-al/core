import { assertPlanCurrent } from "@asym/lib/import/text";

import { reviewOf } from "./import-files";
import type { CleanFile } from "./import-files";
import type { PeopleFieldCatalog } from "./import-owners";
import type { ImportMapping } from "./import-records";
import type { OutcomeCode } from "./outcome-codes";
import { currentStoredPlan } from "./stored-plan";

export function planRefusal(
  content: string,
  file: Pick<CleanFile, "accepted" | "digest">,
  catalog: PeopleFieldCatalog,
  mapping: Pick<ImportMapping, "version"> & {
    readonly columns?: ImportMapping["columns"];
  },
): OutcomeCode | undefined {
  const plan = currentStoredPlan(content);

  if (plan === undefined) {
    return "check_out_of_date";
  }

  const { ok } = assertPlanCurrent(plan, {
    ...plan,
    sourceDigest: file.digest,
    target: file.accepted.target,
    ...reviewOf(
      {
        version: mapping.version,
        columns: mapping.columns ?? plan.mapping.columns,
      },
      catalog,
    ),
  });

  return ok ? undefined : "check_out_of_date";
}
