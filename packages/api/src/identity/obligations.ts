import type { Json } from "@asym/database/types";
import { z } from "zod";

const BATCH_SIZE = 8;
const MAX_IMAGES = 100;
const kinds = ["soft_delete_login", "ban_login", "remove_images"] as const;

const common = {
  obligation_id: z.guid(),
  user_id: z.guid(),
  lease: z.guid(),
};

const login = z.object({
  ...common,
  kind: z.enum(["soft_delete_login", "ban_login"]),
  tenant_id: z.null(),
  bucket: z.null(),
  target: z.null(),
});

const images = z
  .object({
    ...common,
    kind: z.literal("remove_images"),
    tenant_id: z.guid().nullable(),
    bucket: z.enum(["profiles", "document-uploads"]),
    target: z.string(),
  })
  .refine(({ target, bucket, tenant_id: tenant, user_id: user }) => {
    const [folder, owner] = target.split("/");

    if (
      !z.guid().safeParse(owner).success ||
      (tenant !== null && owner !== tenant)
    ) {
      return false;
    }

    const allowed =
      bucket === "profiles"
        ? folder === "avatars" || folder === "covers"
        : folder === "editor";

    return allowed && target === `${folder}/${owner}/${user}/`;
  });

const batch = z.array(z.union([login, images])).max(BATCH_SIZE);

const stopResult = z.object({
  stopped: z.int().nonnegative(),
  open: z.int().nonnegative(),
});

const outcomes = z.enum(["done", "open", "lease_lost"]);

type Claim = z.output<typeof batch>[number];

type Reply = Promise<{ error: unknown }>;

export interface IdentityService {
  retryStops: (limit: number) => Promise<Json>;
  claim: (wanted: typeof kinds, limit: number) => Promise<Json>;
  finish: (id: string, lease: string, error: string | null) => Promise<Json>;
  imageKeys: (id: string, lease: string) => Promise<Json>;
  remove: (bucket: "profiles" | "document-uploads", paths: string[]) => Reply;
  deleteUser: (id: string, soft: true) => Reply;
  updateUserById: (id: string, update: { ban_duration: string }) => Reply;
}

function isChild(key: string, folder: string) {
  if (!key.startsWith(folder) || key.includes("\\")) {
    return false;
  }

  return key
    .slice(folder.length)
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== "..");
}

async function removeImages(
  service: IdentityService,
  claim: z.output<typeof images>,
) {
  const keys = z
    .array(z.string())
    .max(MAX_IMAGES)
    .parse(await service.imageKeys(claim.obligation_id, claim.lease));

  if (keys.length === 0) {
    return null;
  }

  if (!keys.every((key) => isChild(key, claim.target))) {
    return "storage_unavailable";
  }

  const answer = await service.remove(claim.bucket, keys);

  return answer.error === null ? null : "storage_unavailable";
}

async function attempt(service: IdentityService, claim: Claim) {
  try {
    if (claim.kind === "remove_images") {
      return await removeImages(service, claim);
    }

    const answer =
      claim.kind === "soft_delete_login"
        ? await service.deleteUser(claim.user_id, true)
        : await service.updateUserById(claim.user_id, {
            ban_duration: "876000h",
          });

    return answer.error === null ? null : "auth_unavailable";
  } catch {
    return claim.kind === "remove_images"
      ? "storage_unavailable"
      : "auth_unavailable";
  }
}

async function followUp(service: IdentityService) {
  let claims: Claim[];

  try {
    claims = batch.parse(await service.claim(kinds, BATCH_SIZE));
  } catch {
    throw new Error("identity_claim_failed");
  }

  const counts = { done: 0, open: 0, lost: 0 };
  let failed = false;

  for (const claim of claims) {
    const error = await attempt(service, claim);

    try {
      const status = outcomes.parse(
        await service.finish(claim.obligation_id, claim.lease, error),
      );

      counts[status === "lease_lost" ? "lost" : status] += 1;
    } catch {
      failed = true;
    }
  }

  if (failed) {
    throw new Error("identity_finish_failed");
  }

  return counts;
}

async function retryStops(service: IdentityService) {
  try {
    return stopResult.parse(await service.retryStops(BATCH_SIZE));
  } catch {
    return null;
  }
}

export async function runIdentityWork(service: IdentityService) {
  const [counts, stops] = await Promise.all([
    followUp(service),
    retryStops(service),
  ]);

  if (!stops) {
    throw new Error("identity_stops_failed");
  }

  return { ...counts, stopped: stops.stopped, stopsOpen: stops.open };
}
