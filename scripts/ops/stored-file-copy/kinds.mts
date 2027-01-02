interface LeftOutKind {
  bucket: string;
  action: "leave out";
  reason: string;
}

interface RowKind {
  bucket: string;
  action: "copy";
  basis: "rows";
  reason: string;
  temporaryPrefix?: string;
  rowsSql: string;
}

interface ListingKind {
  bucket: string;
  action: "copy";
  basis: "listing";
  reason: string;
  temporaryPrefix?: string;
  organizationOf: (key: string) => string;
}

export type CopiedKind = RowKind | ListingKind;

export type StoredFileKind = CopiedKind | LeftOutKind;

const CMS_MEDIA_ROWS = `
WITH held AS (
  SELECT a.tenant_id, a.master_key, a.byte_size, a.content_hash, a.variants,
    CASE
      WHEN a.status IN ('ready', 'contained') THEN 'needed'
      WHEN g.state = 'purged' THEN 'purged'
      ELSE 'leaving'
    END AS state
  FROM public.media_assets AS a
  LEFT JOIN public.media_storage_generations AS g
    ON g.tenant_id = a.tenant_id
    AND g.content_hash = a.content_hash
    AND g.generation = COALESCE(a.generation, '')
  WHERE a.status IN ('ready', 'contained', 'deleted')
    AND a.master_key IS NOT NULL
), purged AS (
  SELECT g.tenant_id, g.master_key, g.variants
  FROM public.media_storage_generations AS g
  WHERE g.state = 'purged'
)
SELECT tenant_id, master_key AS key, byte_size AS bytes,
  content_hash AS sha256, state
FROM held
UNION ALL
SELECT held.tenant_id, v.value->>'key', (v.value->>'byte_size')::bigint,
  v.value->>'sha256', held.state
FROM held CROSS JOIN LATERAL jsonb_each(held.variants) AS v
UNION ALL
SELECT tenant_id, master_key, NULL, NULL, 'purged' FROM purged
UNION ALL
SELECT purged.tenant_id, v.value->>'key', NULL, NULL, 'purged'
FROM purged CROSS JOIN LATERAL jsonb_each(purged.variants) AS v`;

const GIFT_FILE_ROWS = `
SELECT tenant_id, storage_key AS key, byte_size AS bytes, sha256,
  'needed' AS state
FROM public.gift_receipt_files
WHERE status = 'ready'`;

const PRIVATE_FILE_ROWS = `
SELECT tenant_id, object_key AS key, byte_size AS bytes, sha256,
  'needed' AS state
FROM private.stored_files
WHERE bucket = 'private-files' AND status = 'ready'`;

export const STORED_FILE_KINDS: readonly StoredFileKind[] = [
  {
    bucket: "cms-media",
    action: "copy",
    basis: "rows",
    reason:
      "Images of pages, updates, profiles and care notes. Unfinished uploads under tmp/ are swept within hours and no restored row needs them.",
    temporaryPrefix: "tmp/",
    rowsSql: CMS_MEDIA_ROWS,
  },
  {
    bucket: "gift-files",
    action: "copy",
    basis: "rows",
    reason: "Issued receipts. Core never changes or removes one.",
    rowsSql: GIFT_FILE_ROWS,
  },
  {
    bucket: "private-files",
    action: "copy",
    basis: "rows",
    reason:
      "Evidence an organization keeps, such as bank statements. Core never changes or removes a kept file. An upload nobody kept is not copied.",
    rowsSql: PRIVATE_FILE_ROWS,
  },
  {
    bucket: "email-assets",
    action: "copy",
    basis: "listing",
    reason:
      "Images inside email templates and sent mail. No row holds their digest, so the bucket's listing is the source.",
    organizationOf: (key) => key.split("/")[1] ?? "unknown",
  },
  {
    bucket: "core-imports",
    action: "leave out",
    reason:
      "People's data with a promised removal after 24 hours, 14 or 30 days. A second copy would outlive that promise, and the file can be uploaded again.",
  },
  {
    bucket: "eve-replay-artifacts",
    action: "leave out",
    reason: "Operators' own debugging files, kept for a limited time.",
  },
  {
    bucket: "tenant-exports",
    action: "leave out",
    reason:
      "Exports of closed organizations. Core keeps every row and file an export was built from, so an operator can build it again.",
  },
  {
    bucket: "profiles",
    action: "leave out",
    reason:
      "Closed. Its pictures moved to cms-media, and no build writes to it.",
  },
  {
    bucket: "document-uploads",
    action: "leave out",
    reason: "Closed. Its images moved to cms-media, and no build writes to it.",
  },
];

export const copiedKinds = (): CopiedKind[] =>
  STORED_FILE_KINDS.filter((kind) => kind.action === "copy");

export function assertSecondStoreBucket(option: string, bucket: string) {
  if (STORED_FILE_KINDS.some((kind) => kind.bucket === bucket)) {
    throw new Error(`${option} must not be Core's own bucket ${bucket}.`);
  }
}

export function unlistedBuckets(buckets: readonly string[]) {
  const listed = new Set(STORED_FILE_KINDS.map((kind) => kind.bucket));

  return buckets.filter((bucket) => !listed.has(bucket));
}

export function assertBucketsListed(
  buckets: readonly string[],
  copyBucket?: string,
) {
  const unlisted = unlistedBuckets(buckets).filter(
    (bucket) => bucket !== copyBucket,
  );

  if (unlisted.length > 0) {
    throw new Error(
      `The list of stored files does not name the bucket ${unlisted.join(", ")}. Add an entry that copies it or leaves it out, with the reason, to scripts/ops/stored-file-copy/kinds.mts.`,
    );
  }
}
