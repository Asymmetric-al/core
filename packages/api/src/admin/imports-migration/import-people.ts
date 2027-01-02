import { z } from "zod";

import { openImportReview } from "../../identity/tenant-guard";
import { createDataToolsAccess } from "./data-tools-access";
import { refusedBy } from "./import-commands";
import type { ImportCommandPorts, ReviewCaller } from "./import-commands";
import { createReviewRecords } from "./review-records";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";

export interface ImportPeoplePage {
  readonly outcome: "found";
  readonly people: readonly string[];
  readonly nextAfter: string | undefined;
}

const LIKE_UNKNOWN: ReadonlySet<Refused["code"]> = new Set([
  "access_refused",
  "import_not_found",
]);

const asUnknown = (refused: Refused): Refused =>
  LIKE_UNKNOWN.has(refused.code) ? refuse("import_not_found") : refused;

export function createImportPeople({
  access,
  openReview = openImportReview,
}: Pick<ImportCommandPorts, "access" | "openReview"> = {}) {
  const { decide } = createDataToolsAccess(access);

  const denies = async (subject: ReviewCaller["subject"]) => {
    const denied = refusedBy(await decide(subject, { key: "imports.prepare" }));

    return denied?.code === "access_refused"
      ? refusedBy(await decide(subject, { key: "imports.view" }))
      : denied;
  };

  return {
    async read(
      { subject, assignment }: Pick<ReviewCaller, "assignment" | "subject">,
      importId: string,
      after?: string,
    ): Promise<ImportPeoplePage | Refused> {
      const denied = await denies(subject);

      if (denied !== undefined) {
        return asUnknown(denied);
      }

      if (!z.guid().safeParse(importId).success) {
        return refuse("import_not_found");
      }

      const page = await createReviewRecords(
        openReview(assignment),
        subject.tenantId,
      ).readPeople(importId, after);

      return page.outcome === "refused"
        ? asUnknown(page)
        : {
            outcome: "found",
            people: page.people,
            nextAfter: page.next_after ?? undefined,
          };
    },
  };
}
