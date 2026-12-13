import { createHash } from "node:crypto";

import {
  eveLaunchManifestDocumentSchema,
  normalizeEveLaunchManifest,
} from "./schema";

export function hashEveLaunchManifest(document: unknown): string {
  const parsed = eveLaunchManifestDocumentSchema.parse(document);
  const normalized = normalizeEveLaunchManifest(parsed);

  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}
