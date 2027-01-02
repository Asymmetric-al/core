import { withinPublicReadDeadline } from "@asym/auth/release-admission";
import type { PublicMenuItem } from "@asym/lib/cms/public-menu";
import { createAnonymousClient } from "@asym/database/supabase/anonymous";
import { shownText } from "@asym/lib/cms/public-menu";
import { z } from "zod";

import { NAME_MAX_CODE_POINTS } from "../../admin/sites/contract";
import { menuOf } from "./menu";

export type PublicSiteMenuItem = PublicMenuItem;

export interface PublicSite {
  name: string | null;
  menu: readonly PublicSiteMenuItem[];
  footerMenu?: readonly PublicSiteMenuItem[];
  footerCredit: boolean;
  siteId: string;
  generation: number;
}

const CANONICAL_SITE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const siteRow = z.object({
  name: z.string().nullable(),
  navigation: z.json(),
  footer_credit: z.boolean(),
  site_id: z.string().regex(CANONICAL_SITE_ID),
  generation: z.number().int().positive().refine(Number.isSafeInteger),
});

const footerBody = z.object({ footer: z.json() });

export async function readPublicSite(host: string): Promise<PublicSite | null> {
  const client = createAnonymousClient();

  if (!client) {
    return null;
  }

  try {
    const answer = await withinPublicReadDeadline((signal) =>
      client.rpc("read_public_site", { p_host: host }).abortSignal(signal),
    );

    if (!answer) {
      return null;
    }

    const { data, error } = answer;

    if (error || !Array.isArray(data) || data.length !== 1) {
      return null;
    }

    const row = siteRow.safeParse(data[0]);

    if (!row.success) {
      return null;
    }

    const footer = footerBody.safeParse(row.data.navigation);

    const footerMenu =
      menuOf(footer.data?.footer ?? null, host, "footer") ?? [];

    return {
      name: shownText(row.data.name, NAME_MAX_CODE_POINTS),
      menu: menuOf(row.data.navigation, host, "primary") ?? [],
      footerMenu: footerMenu.length ? footerMenu : undefined,
      footerCredit: row.data.footer_credit,
      siteId: row.data.site_id,
      generation: row.data.generation,
    };
  } catch {
    return null;
  }
}
