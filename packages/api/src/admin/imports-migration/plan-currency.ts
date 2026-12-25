import { assertPlanCurrent } from "@asym/lib/import/text";

import type { AccessSubject } from "./data-tools-access";
import { openCleanFile, requiredKeys } from "./import-files";
import type { ImportOwners } from "./import-owners";
import type { ImportRecord } from "./import-records";
import type { OutcomeCode } from "./outcome-codes";
import { parseStoredPlan } from "./stored-plan";

type StoredFile = Pick<NonNullable<ImportRecord["file"]>, "id" | "type">;

export interface ConfirmedPlan {
  readonly tenantId: string;
  readonly file: StoredFile | undefined;
  readonly mappingVersion: number;
  readonly content: string;
}

export async function checkPlanCurrent(
  owners: Pick<ImportOwners, "custody" | "peopleFields">,
  subject: AccessSubject,
  { tenantId, file, mappingVersion, content }: ConfirmedPlan,
): Promise<OutcomeCode | undefined> {
  const catalog = await owners.peopleFields(subject);

  const clean = await openCleanFile(owners, { tenantId, file }, catalog.fields);

  if ("outcome" in clean) {
    return clean.code;
  }

  const plan = parseStoredPlan(content);

  if (plan === undefined) {
    return "check_out_of_date";
  }

  const { ok } = assertPlanCurrent(plan, {
    ...plan,
    sourceDigest: clean.digest,
    target: clean.accepted.target,
    mapping: { ...plan.mapping, version: `${mappingVersion}` },
    requiredFields: requiredKeys(catalog),
    revisions: {
      catalog: catalog.catalogRevision,
      policy: catalog.policyRevision,
    },
  });

  return ok ? undefined : "check_out_of_date";
}
