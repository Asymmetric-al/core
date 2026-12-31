import { z } from "zod";
import { partyLifecycleSchema } from "./crm-parties";

export const CRM_SEARCH_MAX_LENGTH = 100;
const searchPrefix = new RegExp(`^.{0,${CRM_SEARCH_MAX_LENGTH}}`, "su");

export function crmSearchPrefix(value: string) {
  return searchPrefix.exec(value)?.[0] ?? "";
}

export const crmSearchMatch = z.enum(["name", "email", "phone", "recent"]);

export const crmSearchResponse = z.object({
  groups: z.array(
    z.object({
      kind: z.enum([
        "people",
        "churches",
        "organizations",
        "households",
        "unknown",
      ]),
      records: z.array(
        z.object({
          id: z.guid(),
          donorId: z.guid().nullable(),
          workerId: z.guid().nullable(),
          canOpenList: z.boolean(),
          displayName: z.string(),
          matchedBy: crmSearchMatch,
          lifecycleStatus: partyLifecycleSchema,
          isRecent: z.boolean(),
        }),
      ),
    }),
  ),
});

export type CrmSearchGroup = z.infer<
  typeof crmSearchResponse
>["groups"][number];

export type CrmSearchRecord = CrmSearchGroup["records"][number];

export function isCrmSearchTerm(term: string) {
  const trimmed = term.trim();

  const folded = trimmed
    .replaceAll(/[\u200C\u200D]/gu, "")
    .trim()
    .normalize();

  return (
    crmSearchPrefix(trimmed) === trimmed &&
    !term.includes("\0") &&
    /^.{2}/su.test(folded)
  );
}
