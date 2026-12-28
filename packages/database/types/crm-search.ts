import { z } from "zod";
import { partyLifecycleSchema } from "./crm-parties";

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
  const folded = term
    .replaceAll(/[\u200C\u200D]/gu, "")
    .trim()
    .normalize();

  return term.length <= 200 && !term.includes("\0") && /^.{2}/su.test(folded);
}
