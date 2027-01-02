import { createHash } from "node:crypto";

import { z } from "zod";

import { storedMetadata } from "./metadata.mts";
import type { FileStore } from "./store.mts";

export const FILES_PREFIX = "files/";
export const LATEST_KEY = "manifests/latest.json";

const JSON_TYPE = "application/json";

const digest = z.string().regex(/^[0-9a-f]{64}$/);

const instant = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/);

const manifestFile = z.strictObject({
  bucket: z.string(),
  key: z.string(),
  tenantId: z.string(),
  bytes: z.number().int().nonnegative(),
  sha256: digest,
  contentType: z.string(),
  metadata: storedMetadata,
  proof: z.enum(["row", "row without digest", "listing"]),
  onlyInCopy: z.literal(true).optional(),
});

const manifestSchema = z.strictObject({
  version: z.literal(1),
  completeTo: instant,
  previous: z.string().nullable(),
  copied: z.array(
    z.strictObject({ bucket: z.string(), basis: z.enum(["rows", "listing"]) }),
  ),
  leftOut: z.array(z.strictObject({ bucket: z.string(), reason: z.string() })),
  files: z.array(manifestFile),
});

const pointerSchema = z.strictObject({
  version: z.literal(1),
  manifest: z.string().startsWith("manifests/"),
  sha256: digest,
  completeTo: instant,
});

export type ManifestFile = z.infer<typeof manifestFile>;

export type Manifest = z.infer<typeof manifestSchema>;

export const sha256Of = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

export const idOf = (file: { bucket: string; key: string }) =>
  `${file.bucket}/${file.key}`;

export const copyKeyOf = (file: { bucket: string; key: string }) =>
  `${FILES_PREFIX}${idOf(file)}`;

export const nameOf = (file: {
  bucket: string;
  key: string;
  tenantId: string;
}) => `organization ${file.tenantId}, bucket ${file.bucket}, key ${file.key}`;

const encode = (value: Manifest | z.infer<typeof pointerSchema>) =>
  new TextEncoder().encode(JSON.stringify(value));

const decode = <T,>(schema: z.ZodType<T>, bytes: Uint8Array): T =>
  schema.parse(JSON.parse(new TextDecoder().decode(bytes)));

export async function readLatestManifest(copy: Pick<FileStore, "read">) {
  const pointerFile = await copy.read(LATEST_KEY);

  if (pointerFile === null) {
    return null;
  }

  if (pointerFile === "unreadable") {
    throw new Error(`The second store cannot read ${LATEST_KEY}.`);
  }

  const pointer = decode(pointerSchema, pointerFile.bytes);
  const file = await copy.read(pointer.manifest);

  if (file === null || file === "unreadable") {
    throw new Error(
      `The newest manifest, ${pointer.manifest}, is missing or cannot be read.`,
    );
  }

  if (sha256Of(file.bytes) !== pointer.sha256) {
    throw new Error(
      `The newest manifest, ${pointer.manifest}, does not match its digest.`,
    );
  }

  return {
    key: pointer.manifest,
    manifest: decode(manifestSchema, file.bytes),
  };
}

export async function requireLatestManifest(copy: Pick<FileStore, "read">) {
  const latest = await readLatestManifest(copy);

  if (latest === null) {
    throw new Error("The second store holds no manifest.");
  }

  return latest;
}

export async function writeManifest(
  copy: FileStore,
  manifest: Manifest,
  confirm: () => Promise<void>,
) {
  const bytes = encode(manifest);
  const sha256 = sha256Of(bytes);
  const stamp = manifest.completeTo.replaceAll(/[:.]/g, "-");
  const key = `manifests/${stamp}-${sha256.slice(0, 16)}.json`;
  await copy.write(key, bytes, JSON_TYPE);
  const stored = await copy.read(key);

  if (
    stored === null ||
    stored === "unreadable" ||
    sha256Of(stored.bytes) !== sha256
  ) {
    throw new Error("The second store did not keep the manifest as written.");
  }

  await confirm();
  await copy.write(
    LATEST_KEY,
    encode({
      version: 1,
      manifest: key,
      sha256,
      completeTo: manifest.completeTo,
    }),
    JSON_TYPE,
  );

  return key;
}
