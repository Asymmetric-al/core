import { createHash } from "node:crypto";

import {
  eveLaunchManifestDocumentSchema,
  normalizeEveLaunchManifest,
} from "./schema";
import type { EveLaunchManifestDocument } from "./types";

export function hashEveLaunchManifest(
  document: EveLaunchManifestDocument,
): string {
  const parsed = eveLaunchManifestDocumentSchema.parse(document);
  const normalized = normalizeEveLaunchManifest(parsed);

  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}
