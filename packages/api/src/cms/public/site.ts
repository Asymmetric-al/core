import { withinPublicReadDeadline } from "@asym/auth/release-admission";
import type { Json } from "@asym/database/types";
import { createAnonymousClient } from "@asym/database/supabase/anonymous";
import {
  MAX_LABEL,
  MAX_MENU_ITEMS,
  shownText,
} from "@asym/lib/cms/public-menu";
import {
  normalizeCoreHost,
  readPublicLinkAddress,
} from "@asym/lib/payments/checkout-designations";
import { z } from "zod";

import { NAME_MAX_CODE_POINTS } from "../../admin/sites/contract";

export interface PublicSiteMenuItem {
  label: string;
  href: string;
  opensInNewTab?: true;
}

export interface PublicSite {
  name: string | null;
  menu: readonly PublicSiteMenuItem[];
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

const menuItem = z.object({
  label: z.string(),
  href: z.string(),
  openInNewTab: z.boolean().optional(),
});

const menuBody = z.object({ items: z.array(z.unknown()) });

function opensExternalNewTab(href: string, ownHost: string | null): boolean {
  if (href.startsWith("/")) {
    return false;
  }

  let parsed: URL;

  try {
    parsed = new URL(href);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:") {
    return false;
  }

  const linkHost = normalizeCoreHost(parsed.hostname);

  return linkHost !== null && linkHost !== ownHost;
}

function menuOf(navigation: Json, host: string): PublicSiteMenuItem[] {
  const body = menuBody.safeParse(navigation);

  if (!body.success) {
    return [];
  }

  const ownHost = normalizeCoreHost(host);
  const seen = new Set<string>();
  const menu: PublicSiteMenuItem[] = [];

  for (const raw of body.data.items) {
    const item = menuItem.safeParse(raw);

    if (!item.success) {
      continue;
    }

    const label = shownText(item.data.label, MAX_LABEL);
    const href = readPublicLinkAddress(item.data.href);

    if (label === null || href === null || seen.has(href)) {
      continue;
    }

    seen.add(href);

    const entry: PublicSiteMenuItem =
      item.data.openInNewTab === true && opensExternalNewTab(href, ownHost)
        ? { label, href, opensInNewTab: true }
        : { label, href };

    menu.push(entry);

    if (menu.length === MAX_MENU_ITEMS) {
      break;
    }
  }

  return menu;
}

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

    return {
      name: shownText(row.data.name, NAME_MAX_CODE_POINTS),
      menu: menuOf(row.data.navigation, host),
      footerCredit: row.data.footer_credit,
      siteId: row.data.site_id,
      generation: row.data.generation,
    };
  } catch {
    return null;
  }
}
