import { requestScopeOf } from "@asym/auth/context";
import type { AuthenticatedContext } from "@asym/auth/context";
import {
  admitPublicRequest,
  isPublicReleaseAdmissionOn,
  withinPublicReadDeadline,
} from "@asym/auth/release-admission";
import type { Json } from "@asym/database/types";
import { createAnonymousClient } from "@asym/database/supabase/server";
import { readPublicLinkAddress } from "@asym/lib/payments/checkout-designations";
import { z } from "zod";

import { NAME_MAX_CODE_POINTS } from "../../admin/sites/contract";
import { givableOrganizationFunds } from "../../donate/guest/giving-accepted";
import type { PublicOrganizationFund } from "../../donate/public-organization-funds";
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
  footerCredit: boolean;
  siteId: string;
  generation: number;
}

const MAX_LABEL = 60;
const MAX_MENU_ITEMS = 12;
const UNSHOWABLE = /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u;

const CANONICAL_SITE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const siteRow = z.object({
  name: z.string().nullable(),
  navigation: z.json(),
  footer_credit: z.boolean(),
  site_id: z.string().regex(CANONICAL_SITE_ID),
  generation: z.number().int().positive().refine(Number.isSafeInteger),
});

const organizationWebsiteHostRowSchema = z.object({
  host: z.string(),
});

const menuItem = z.object({ label: z.string(), href: z.unknown() });

const menuBody = z.object({ items: z.array(z.unknown()) });

function codePointCount(value: string): number {
  let count = 0;

  for (
    let index = 0;
    index < value.length;
    index += (value.codePointAt(index) ?? 0) > 65_535 ? 2 : 1
  ) {
    count += 1;
  }

  return count;
}

function shownText(value: string | null, maxLength: number): string | null {
  const trimmed = value?.trim() ?? "";

  if (trimmed === "") {
    return null;
  }

  if (codePointCount(trimmed) > maxLength || UNSHOWABLE.test(trimmed)) {
    return null;
  }

  return trimmed;
}

function menuOf(navigation: Json): PublicSiteMenuItem[] {
  const body = menuBody.safeParse(navigation);

  if (!body.success) {
    return [];
  }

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
    menu.push({ label, href });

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
      menu: menuOf(row.data.navigation),
      footerCredit: row.data.footer_credit,
      siteId: row.data.site_id,
      generation: row.data.generation,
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
  if (!requestCarriesSupabaseSession(request)) {
    return null;
  }

  const scope = requestScopeOf(auth);

  if (!scope) {
    return null;
  }

  try {
    const client = await createRequestSessionClient(request, scope);
    const { data, error } = await client.rpc("organization_website_host");

    if (error || !Array.isArray(data) || data.length !== 1) {
      return null;
    }

    const parsedHost = organizationWebsiteHostRowSchema.safeParse(data[0]);

    if (!parsedHost.success) {
      return null;
    }

    const host = parsedHost.data.host.trim().toLowerCase();

    return host.length <= 253 && CANONICAL_WEBSITE_HOST.test(host)
      ? host
      : null;
  } catch {
    return null;
  }
}

export async function readOrganizationGivingHost(
  request: Request,
  auth: AuthenticatedContext,
  deps: {
    readHost?: typeof readOrganizationWebsiteHost;
    isPublicReleasesOn?: () => boolean;
    admitHome?: (
      host: string,
    ) => Promise<
      | { readonly kind: "admitted"; readonly releaseId: string | null }
      | { readonly kind: "refused" }
      | { readonly kind: "unavailable" }
    >;
    readFunds?: (host: string) => Promise<readonly PublicOrganizationFund[]>;
  } = {},
): Promise<string | null> {
  if (!(deps.isPublicReleasesOn ?? isPublicReleaseAdmissionOn)()) {
    return null;
  }

  const host = await (deps.readHost ?? readOrganizationWebsiteHost)(
    request,
    auth,
  );

  if (!host) {
    return null;
  }

  try {
    const admission = await (
      deps.admitHome ?? ((asked: string) => admitPublicRequest(asked, "/"))
    )(host);

    if (admission.kind !== "admitted" || !admission.releaseId) {
      return null;
    }

    const funds = await (deps.readFunds ?? givableOrganizationFunds)(host);

    return funds.length > 0 ? host : null;
  } catch {
    return null;
  }
}
