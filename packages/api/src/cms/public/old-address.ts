import "server-only";

import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { withinPublicReadDeadline } from "@asym/auth/release-admission";
import type { PublicSiteStanding } from "@asym/auth/release-admission";
import { createAnonymousClient } from "@asym/database/supabase/anonymous";
import { rpcArgs } from "@asym/database/types";
import { isReservedPublicPageSlug } from "@asym/lib/cms/public-page";
import { z } from "zod";

const destination = z.strictObject({
  site_id: z.guid(),
  generation: z.int().positive(),
  path: z
    .string()
    .max(budgetLimit("page.addressCharacters") + 1)
    .regex(/^\/[a-z0-9]+(?:[-/][a-z0-9]+)*$/)
    .refine((path) => {
      const parts = path.slice(1).split("/");

      return (
        parts.length <= budgetLimit("page.addressParts") &&
        parts.every(
          (part) => part.length <= budgetLimit("page.addressPartCharacters"),
        ) &&
        !isReservedPublicPageSlug(path)
      );
    }),
});

const result = z.array(destination).max(1);

type OldAddress =
  | { kind: "redirect"; path: string }
  | { kind: "missing" }
  | { kind: "unavailable" };

export async function readPublicOldAddress(
  host: string,
  path: string,
  site: PublicSiteStanding,
): Promise<OldAddress> {
  try {
    const client = createAnonymousClient();

    if (!client) {
      return { kind: "unavailable" };
    }

    const answer = await withinPublicReadDeadline((signal) =>
      client
        .rpc(
          "read_public_old_address",
          rpcArgs("read_public_old_address", {
            p_host: host,
            p_path: path,
          }),
        )
        .setHeader("x-asym-live-fund-links", "1")
        .abortSignal(signal),
    );

    if (!answer || answer.error) {
      return { kind: "unavailable" };
    }

    const [row] = result.parse(answer.data);

    if (!row) {
      return { kind: "missing" };
    }

    if (
      row.site_id !== site.siteId ||
      row.generation !== site.generation ||
      row.path === path
    ) {
      return { kind: "unavailable" };
    }

    return { kind: "redirect", path: row.path };
  } catch {
    return { kind: "unavailable" };
  }
}
