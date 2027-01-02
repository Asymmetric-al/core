import { insertFolderAudit, insertFolderReceipt } from "../ports/service-port";

import type { JsonBodyObject } from "../../../lib/value-guards";
import type {
  FolderActionLog,
  FolderCommandOutcome,
  FolderCommandScope,
} from "./command-outcome";
import type { PayloadRequest } from "payload";

export async function recordContentsChange(
  req: PayloadRequest,
  scope: FolderCommandScope,
  change: {
    collection: "library-folders" | "library-placements";
    documentId: string;
    consequenceDigest: string | null;
    log: Omit<FolderActionLog, "siteId">;
    body: JsonBodyObject;
  },
): Promise<FolderCommandOutcome> {
  const { tenant, siteId, actorId, requestKey, digest, savedAt } = scope;
  const { collection, documentId, consequenceDigest, log, body } = change;

  await insertFolderAudit(req, {
    ...log,
    tenant,
    site: siteId,
    actor: actorId,
    commandKey: requestKey,
    consequenceDigest,
  });

  await insertFolderReceipt(req, {
    tenant,
    key: requestKey,
    actor: actorId,
    operation: "update",
    collection,
    documentId,
    digest,
    savedAt,
    result: body,
  });

  return {
    commit: true,
    response: { status: 200, body },
    log: { ...log, siteId },
  };
}
