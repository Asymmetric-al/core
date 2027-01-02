import type { Json } from "@asym/database/types";
import {
  GROUP_LIMIT,
  LINK_LIMIT,
  MENU_LIMIT,
  MAX_LABEL,
  MAX_MENU_ITEMS,
  shownText,
} from "@asym/lib/cms/public-menu";
import type {
  MenuPurpose,
  PublicMenuItem,
  PublicMenuLink,
} from "@asym/lib/cms/public-menu";
import {
  normalizeCoreHost,
  readPublicLinkAddress,
} from "@asym/lib/payments/checkout-designations";
import { z } from "zod";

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

export function menuOf(
  navigation: Json,
  host: string,
  purpose: MenuPurpose,
  onShown?: (
    source: z.infer<typeof menuBody>["items"][number],
    place: { group: string | null; label: string },
  ) => void,
): PublicMenuItem[] | null {
  const body = menuBody.safeParse(navigation);

  if (!body.success || (body.data.purpose ?? "primary") !== purpose) {
    return null;
  }

  const ownHost = normalizeCoreHost(host);
  const seen = new Set<string>();
  const menu: PublicMenuItem[] = [];
  let remaining = LINK_LIMIT;
  let button = false;

  function readLink(
    raw: z.infer<typeof menuBody>["items"][number],
    parent: string | null,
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
      (prominent
        ? button || parent !== null || purpose !== "primary"
        : seen.has(href))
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
    onShown?.(raw, { group: parent, label });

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
        .flatMap((child) => readLink(child, label));

      if (items.length > 0) {
        menu.push({ label, items });
      }
    } else {
      menu.push(...readLink(raw, null));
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
