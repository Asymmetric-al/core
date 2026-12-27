import { isJsonBodyRecord } from "../../../../../../lib/value-guards";

import type { JsonBodyValue } from "../../../../../../lib/value-guards";
import type { WebStudioCollectionSlug } from "../../config";
import type { AuthenticatedUser } from "payload";

export function canPublishDocument(
  slug: WebStudioCollectionSlug,
  headCanPublish: boolean | undefined,
  user: AuthenticatedUser | JsonBodyValue,
): boolean {
  if (slug !== "pages" && slug !== "navigation") {
    return false;
  }

  return headCanPublish ?? (isJsonBodyRecord(user) && user.canPublish === true);
}
