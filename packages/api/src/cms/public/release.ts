import {
  admitPublicRequest,
  withinPublicReadDeadline,
} from "@asym/auth/release-admission";
import { createAnonymousClient } from "@asym/database/supabase/server";
import { cacheLife, cacheTag } from "next/cache";

import { publicSiteGenerationTag } from "./cache-tags";

import type { SiteFunctions } from "@asym/database/types";

type ReleaseRead = SiteFunctions["read_public_release"];

export type PublicReleaseFamily = "standard" | "missionary" | "project";

export interface PublicReleasePage {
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

function optionalText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function releasePage(body: unknown): PublicReleasePage {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new Error(UNAVAILABLE);
  }

  const page = body as Record<string, unknown>;
  const title = optionalText(page.title);

  if (title === null || !Array.isArray(page.blocks)) {
    throw new Error(UNAVAILABLE);
  }

  const summary = optionalText(page.summary);

  return {
    family:
      page.family === "missionary" || page.family === "project"
        ? page.family
        : "standard",
    title,
    summary,
    description: optionalText(page.seoDescription) ?? summary,
    blocks: page.blocks,
    content: page.content ?? null,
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

  const page = releasePage(row.body);
  cacheTag(publicSiteGenerationTag(siteId, generation));
  cacheLife("max");

  return page;
}
