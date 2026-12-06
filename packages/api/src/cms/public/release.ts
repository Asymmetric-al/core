import { withinPublicReadDeadline } from "@asym/auth/release-admission";
import { createAnonymousClient } from "@asym/database/supabase/server";
import { cacheLife } from "next/cache";

import type { SiteFunctions } from "@asym/database/types";

type ReleaseRead = SiteFunctions["read_public_release"];

export interface PublicReleasePage {
  title: string;
  summary: string | null;
  description: string | null;
  blocks: readonly unknown[];
  content: unknown;
}

const UNAVAILABLE = "public_release_unavailable";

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
    title,
    summary,
    description: optionalText(page.seoDescription) ?? summary,
    blocks: page.blocks,
    content: page.content ?? null,
  };
}

async function askForRelease(
  args: ReleaseRead["Args"],
): Promise<readonly ReleaseRead["Returns"][number][]> {
  const client = createAnonymousClient();
  if (!client) throw new Error(UNAVAILABLE);
  const answer = await withinPublicReadDeadline((signal) =>
    client.rpc("read_public_release", args).abortSignal(signal),
  );
  if (!answer) throw new Error(UNAVAILABLE);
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
): Promise<PublicReleasePage | null> {
  "use cache";
  const rows = await askForRelease({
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
  cacheLife("max");
  return page;
}
