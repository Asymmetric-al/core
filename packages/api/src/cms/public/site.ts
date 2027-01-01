import { withinPublicReadDeadline } from "@asym/auth/release-admission";
import type {
  MenuPurpose,
  PublicMenuLink,
  PublicMenuItem,
} from "@asym/lib/cms/public-menu";
import { createAnonymousClient } from "@asym/database/supabase/anonymous";
import {
  GROUP_LIMIT,
  LINK_LIMIT,
  MENU_LIMIT,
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

const menuItem = z.object({
  kind: z.literal("link").optional(),
  items: z.never().optional(),
  prominent: z.boolean().optional(),
  label: z.string(),
  href: z.string(),
  openInNewTab: z.boolean().optional(),
});

const menuGroup = z.object({
  kind: z.literal("group").optional(),
  label: z.string(),
  items: z.array(z.unknown()),
  href: z.never().optional(),
  prominent: z.never().optional(),
});

const menuBody = z.object({
  purpose: z.enum(["primary", "footer"]).optional(),
  items: z.array(z.unknown()),
});

const footerBody = z.object({ footer: z.json() });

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

function menuOf(
  navigation: z.infer<typeof siteRow>["navigation"],
  host: string,
  purpose: MenuPurpose,
): PublicMenuItem[] {
  const body = menuBody.safeParse(navigation);

  if (!body.success || (body.data.purpose ?? "primary") !== purpose) {
    return [];
  }

  const ownHost = normalizeCoreHost(host);
  const seen = new Set<string>();
  const menu: PublicMenuItem[] = [];
  let remaining = LINK_LIMIT;
  let button = false;

  function readLink(
    raw: z.infer<typeof menuBody>["items"][number],
    top: boolean,
  ): PublicMenuLink[] {
    const item = menuItem.safeParse(raw);

    if (!item.success || !remaining) {
      return [];
    }

    const label = shownText(item.data.label, MAX_LABEL);
    const href = readPublicLinkAddress(item.data.href);
    const prominent = item.data.prominent === true;

    if (
      !label ||
      !href ||
      (prominent ? button || !top || purpose !== "primary" : seen.has(href))
    ) {
      return [];
    }

    const link: PublicMenuLink = { label, href };

    if (prominent) {
      link.prominent = true;
      button = true;
    } else {
      seen.add(href);
    }

    if (item.data.openInNewTab && opensExternalNewTab(href, ownHost)) {
      link.opensInNewTab = true;
    }

    remaining -= 1;

    return [link];
  }

  for (const raw of body.data.items) {
    const group = menuGroup.safeParse(raw);

    if (group.success) {
      const label = shownText(group.data.label, MAX_LABEL);

      if (!label) {
        continue;
      }

      const items = group.data.items
        .slice(0, GROUP_LIMIT)
        .flatMap((child) => readLink(child, false));

      if (items.length > 0) {
        menu.push({ label, items });
      }
    } else {
      menu.push(...readLink(raw, true));
    }

    if (
      menu.length ===
        (purpose === "footer" ? MENU_LIMIT.footer : MAX_MENU_ITEMS) ||
      !remaining
    ) {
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

    const footer = footerBody.safeParse(row.data.navigation);
    const footerMenu = menuOf(footer.data?.footer ?? null, host, "footer");

    return {
      name: shownText(row.data.name, NAME_MAX_CODE_POINTS),
      menu: menuOf(row.data.navigation, host, "primary"),
      footerMenu: footerMenu.length ? footerMenu : undefined,
      footerCredit: row.data.footer_credit,
      siteId: row.data.site_id,
      generation: row.data.generation,
    };
  } catch {
    return null;
  }
}
