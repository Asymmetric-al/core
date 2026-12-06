import { requestScopeOf, type AuthenticatedContext } from "@asym/auth/context";
import { withinPublicReadDeadline } from "@asym/auth/release-admission";
import { createAnonymousClient } from "@asym/database/supabase/server";
import { readPublicLinkAddress } from "@asym/lib/payments/checkout-designations";
import { z } from "zod";

import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
} from "../../shared/request-session-client";

export interface PublicSiteMenuItem {
  label: string;
  href: string;
}

export interface PublicSite {
  name: string | null;
  menu: readonly PublicSiteMenuItem[];
}

const MAX_NAME = 120;
const MAX_LABEL = 60;
const MAX_MENU_ITEMS = 12;
const UNSHOWABLE = /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u;

const siteRow = z.object({
  name: z.string().nullable(),
  navigation: z.unknown(),
});

const menuItem = z.object({ label: z.string(), href: z.unknown() });

const menuBody = z.object({ items: z.array(z.unknown()) });

function shownText(value: string | null, maxLength: number): string | null {
  const trimmed = value?.trim() ?? "";
  if (trimmed === "") return null;
  if ([...trimmed].length > maxLength || UNSHOWABLE.test(trimmed)) return null;
  return trimmed;
}

function menuOf(navigation: unknown): PublicSiteMenuItem[] {
  const body = menuBody.safeParse(navigation);
  if (!body.success) return [];
  const seen = new Set<string>();
  const menu: PublicSiteMenuItem[] = [];
  for (const raw of body.data.items) {
    const item = menuItem.safeParse(raw);
    if (!item.success) continue;
    const label = shownText(item.data.label, MAX_LABEL);
    const href = readPublicLinkAddress(item.data.href);
    if (label === null || href === null || seen.has(href)) continue;
    seen.add(href);
    menu.push({ label, href });
    if (menu.length === MAX_MENU_ITEMS) break;
  }
  return menu;
}

export async function readPublicSite(host: string): Promise<PublicSite | null> {
  const client = createAnonymousClient();
  if (!client) return null;
  try {
    const answer = await withinPublicReadDeadline((signal) =>
      client.rpc("read_public_site", { p_host: host }).abortSignal(signal),
    );
    if (!answer) return null;
    const { data, error } = answer;
    if (error || !Array.isArray(data) || data.length !== 1) return null;
    const row = siteRow.safeParse(data[0]);
    if (!row.success) return null;
    return {
      name: shownText(row.data.name, MAX_NAME),
      menu: menuOf(row.data.navigation),
    };
  } catch {
    return null;
  }
}

const CANONICAL_WEBSITE_HOST =
  /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

export async function readOrganizationWebsiteHost(
  request: Request,
  auth: AuthenticatedContext,
): Promise<string | null> {
  if (!requestCarriesSupabaseSession(request)) return null;
  const scope = requestScopeOf(auth);
  if (!scope) return null;
  try {
    const client = await createRequestSessionClient(request, scope);
    const { data, error } = await client.rpc("organization_website_host");
    if (error || !Array.isArray(data) || data.length !== 1) return null;
    const rawHost = (data[0] as { host?: unknown } | undefined)?.host;
    if (typeof rawHost !== "string") return null;
    const host = rawHost.trim().toLowerCase();
    return host.length <= 253 && CANONICAL_WEBSITE_HOST.test(host)
      ? host
      : null;
  } catch {
    return null;
  }
}
