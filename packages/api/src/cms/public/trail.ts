import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { withinPublicReadDeadline } from "@asym/auth/release-admission";
import { createAnonymousClient } from "@asym/database/supabase/anonymous";
import { publicPageAncestorPaths } from "@asym/lib/cms/public-page";
import { z } from "zod";

import type { SiteFunctions } from "@asym/database/types";

type TrailRead = SiteFunctions["read_public_page_trail"];

export interface PublicPageTrailItem {
  readonly path: string;
  readonly title: string;
}

const trailRowSchema = z.strictObject({
  path: z.string().min(1),
  title: z.string().min(1),
});

const trailResultSchema = z
  .array(trailRowSchema)
  .max(budgetLimit("page.addressParts") - 1);

export async function readPublicPageTrail(
  host: string,
  path: string,
): Promise<readonly PublicPageTrailItem[]> {
  const expectedAncestors = publicPageAncestorPaths(path);

  if (expectedAncestors.length === 0) {
    return [];
  }

  try {
    const client = createAnonymousClient();

    if (!client) {
      return [];
    }

    const args: TrailRead["Args"] = { p_host: host, p_path: path };

    const answer = await withinPublicReadDeadline((signal) =>
      client.rpc("read_public_page_trail", args).abortSignal(signal),
    );

    if (!answer || answer.error) {
      return [];
    }

    const parsed = trailResultSchema.safeParse(answer.data);

    if (!parsed.success) {
      return [];
    }

    const allowed = new Set(expectedAncestors);
    const items: PublicPageTrailItem[] = [];

    for (const row of parsed.data) {
      const title = row.title.trim();

      if (title && allowed.has(row.path)) {
        items.push({ path: row.path, title });
      }
    }

    return items;
  } catch {
    return [];
  }
}
