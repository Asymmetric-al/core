import {
  admitPublicRequest,
  withinPublicReadDeadline,
} from "@asym/auth/release-admission";
import { createAnonymousClient } from "@asym/database/supabase/anonymous";
import { cacheLife, cacheTag } from "next/cache";
import { z } from "zod";

import { publicSiteGenerationTag } from "./cache-tags";

import type { SiteFunctions } from "@asym/database/types";

type ReleaseRead = SiteFunctions["read_public_release"];

export type PublicReleaseFamily =
  | "standard"
  | "article"
  | "missionary"
  | "project";

export interface PublicReleasePage {
  readonly audience: "public";
  articleDate?: string;
  family: PublicReleaseFamily;
  title: string;
  summary: string | null;
  description: string | null;
  blocks: readonly unknown[];
  content: unknown;
}

const UNAVAILABLE = "public_release_unavailable";

const CANONICAL_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const nonBlankStringSchema = z.string().refine((value) => value.trim() !== "");

const optionalNonBlankStringSchema = nonBlankStringSchema
  .nullable()
  .catch(null);

const formPlacement = z.object({ blockType: z.literal("form") });

const commonBody = z.object({
  title: nonBlankStringSchema,
  hasFundReferences: z.boolean().optional(),
  summary: optionalNonBlankStringSchema,
  seoDescription: optionalNonBlankStringSchema,
  blocks: z
    .array(z.unknown())
    .refine(
      (blocks) =>
        !blocks.some((block) => formPlacement.safeParse(block).success),
    ),
  content: z.unknown().optional(),
});

const releasePageBodySchema = z.union([
  commonBody.extend({
    family: z.enum(["standard", "missionary", "project"]).default("standard"),
  }),
  commonBody.extend({
    family: z.literal("article"),
    articleDate: z.iso.date().refine((day) => !day.startsWith("0000")),
  }),
]);

function releasePage(row: ReleaseRead["Returns"][number]) {
  const parsed = releasePageBodySchema.safeParse(row.body);

  if (!parsed.success) {
    throw new Error(UNAVAILABLE);
  }

  return {
    audience: "public" as const,
    hasFundReferences: parsed.data.hasFundReferences,
    family: parsed.data.family,
    title: parsed.data.title,
    ...(parsed.data.family === "article" && {
      articleDate: parsed.data.articleDate,
    }),
    summary: parsed.data.summary,
    description: parsed.data.seoDescription ?? parsed.data.summary,
    blocks: parsed.data.blocks,
    content: parsed.data.content ?? null,
  };
}

async function askForRelease(
  client: NonNullable<ReturnType<typeof createAnonymousClient>>,
  args: ReleaseRead["Args"],
): Promise<readonly ReleaseRead["Returns"][number][]> {
  const answer = await withinPublicReadDeadline((signal) =>
    client.rpc("read_public_release", args).abortSignal(signal),
  );

  if (!answer) {
    throw new Error(UNAVAILABLE);
  }

  const { data, error } = answer;

  if (error || !Array.isArray(data) || data.length > 1) {
    throw new Error(UNAVAILABLE);
  }

  return data;
}

export async function readPublicRelease(
  tenantHost: string,
  path: string,
  releaseId: string,
  siteId: string,
  generation: number,
): Promise<PublicReleasePage | null> {
  "use cache";

  if (
    !CANONICAL_ID.test(siteId) ||
    !Number.isSafeInteger(generation) ||
    generation <= 0
  ) {
    cacheLife({ stale: 0, revalidate: 0, expire: 0 });

    return null;
  }

  const client = createAnonymousClient();

  if (!client) {
    throw new Error(UNAVAILABLE);
  }

  const admitted = await admitPublicRequest(tenantHost, path, client);

  if (admitted.kind === "unavailable") {
    throw new Error(UNAVAILABLE);
  }

  if (
    admitted.kind === "refused" ||
    admitted.releaseId !== releaseId ||
    admitted.siteId !== siteId ||
    admitted.generation !== generation
  ) {
    cacheLife({ stale: 0, revalidate: 0, expire: 0 });

    return null;
  }

  const rows = await askForRelease(client, {
    p_host: tenantHost,
    p_path: path,
    p_release_id: releaseId,
  });

  const row = rows[0];

  if (row === undefined) {
    cacheLife({ stale: 0, revalidate: 0, expire: 0 });

    return null;
  }

  const { hasFundReferences, ...page } = releasePage(row);

  if (hasFundReferences) {
    cacheLife({ stale: 0, revalidate: 0, expire: 0 });

    return page;
  }

  cacheTag(publicSiteGenerationTag(siteId, generation));
  cacheLife("max");

  return page;
}
