import { TENANT_HEADER } from "@asym/auth/request-headers";
import { appBasePath } from "@asym/database/app-base-path";
import { z } from "zod";

import {
  clearLanding,
  doorwayRedirect,
  doorwayResponse,
  doorwayUnavailable,
  otherAccountView,
  unavailableView,
} from "./doorway-page";
import type {
  DoorwayAdmission,
  DoorwayContext,
  DoorwayProducer,
  DoorwayView,
} from "./doorway-page";
import {
  defaultHome,
  endOtherSessions,
  landingKey,
  signInLink,
  linkOf,
  sharedOriginChanged,
} from "./doorway-password";
import type { Supabase } from "./doorway-password";
import { openWithLanding } from "./link-seal";
import { signedInPerson } from "./signed-in-person";
import type { SignedInPerson } from "./signed-in-person";
import { endEntryGift, entryGiftCheckout } from "./website-hand-off";
import {
  advanceLoginLinkEpoch,
  confirmProtectedLanding,
  consumeProtectedLanding,
  openProtectedLanding,
} from "../identity/protected-links";

const KIND = "account_claim";
const TITLE = "Add your giving history";

type Route =
  | { to: "refused" }
  | { to: "claim"; recipientUserId: string; sealed: Buffer };

const claimPath = () => `${appBasePath()}/auth/claim`;

const refusedClaimView = (): DoorwayView => ({
  title: "This link can’t be used",
  message:
    "It may have expired, been used already or been replaced by a newer one, or the organization’s record may have changed. Check whether your giving history is on your account. If it isn’t, ask for another link or contact the organization.",
  link: { href: claimPath(), label: "Check your request" },
});

const connectedView = (surface: string): DoorwayView => ({
  title: "A record of your giving is already on your account",
  message:
    "You don’t need this link any more. If a gift is missing, contact the organization.",
  link: { href: defaultHome(surface), label: "Go to your giving" },
});

export async function historyIsConnected(
  tenantId: string,
  supabase: Pick<Supabase, "rpc">,
): Promise<boolean> {
  const { data, error } = await supabase
    .rpc("account_claim_status", { p_tenant_id: tenantId })
    .setHeader(TENANT_HEADER, tenantId);

  return !error && data.some(({ status }) => status === "verified");
}

export const refusedClaim = (path: string) =>
  doorwayResponse(refusedClaimView(), {
    status: 410,
    cookies: [clearLanding(path)],
  });

async function routeOf(context: DoorwayContext): Promise<Route> {
  const opening = await openProtectedLanding(landingKey(context), KIND);

  if (opening.status === "sealed" && !opening.awaitsConfirmation) {
    return {
      to: "claim",
      recipientUserId: opening.recipientUserId,
      sealed: opening.sealed,
    };
  }

  return { to: "refused" };
}

const claimView = (context: DoorwayContext, error?: string): DoorwayView => ({
  title: TITLE,
  message:
    "You’re signed in with the account this link was sent to. Add the organization’s record of your giving to it.",
  form: {
    action: context.path,
    csrf: context.csrf,
    step: "claim",
    button: TITLE,
    error,
  },
});

const signInView = (): DoorwayView => ({
  title: "Sign in to add your giving history",
  message:
    "This link is for the account it was sent to. Sign in with that account in this browser, then open the link in your email again.",
  link: signInLink(),
});

const notRecipientView = (
  person: SignedInPerson | null,
  place: Pick<DoorwayAdmission, "path" | "csrf">,
): DoorwayView =>
  person
    ? otherAccountView(
        place,
        "This link is for another account. Sign out, sign in with the account it was sent to, then open the link in your email again.",
      )
    : signInView();

async function admit({
  press,
  recipientUserId,
  path,
  csrf,
}: DoorwayAdmission): Promise<Response | null> {
  if (press === "resumed") {
    return null;
  }

  if (!recipientUserId) {
    return refusedClaim(path);
  }

  const person = await signedInPerson();

  if (person === "unavailable") {
    return doorwayUnavailable(claimPath());
  }

  return person?.id === recipientUserId
    ? null
    : doorwayResponse(notRecipientView(person, { path, csrf }), {
        status: 401,
      });
}

const redeemStatusSchema = z.object({ status: z.string() });

export async function redeemAccountClaim(
  tenantId: string,
  supabase: Supabase,
  token: string,
): Promise<"linked" | "refused" | "unavailable"> {
  try {
    const { data, error } = await supabase
      .rpc("redeem_account_claim", {
        p_tenant_id: tenantId,
        p_token: token,
      })
      .setHeader(TENANT_HEADER, tenantId);

    if (error) {
      return "unavailable";
    }

    const parsed = redeemStatusSchema.safeParse(data);

    return parsed.success && parsed.data.status === "linked"
      ? "linked"
      : "refused";
  } catch {
    return "unavailable";
  }
}

async function spendLanding(
  context: DoorwayContext,
  recipientUserId: string,
): Promise<void> {
  const key = landingKey(context);
  let confirmed: boolean | undefined;

  try {
    confirmed = await confirmProtectedLanding(key, KIND, recipientUserId);
  } catch {
    console.error(`[auth] ${KIND}_landing_not_confirmed`);
  }

  let used = false;

  try {
    used = await consumeProtectedLanding(key, KIND, recipientUserId);
  } catch {
    used = false;
  }

  if (confirmed !== false && !used) {
    console.error(`[auth] ${KIND}_landing_not_consumed`);

    try {
      await advanceLoginLinkEpoch(recipientUserId);
    } catch {
      console.error(`[auth] ${KIND}_epoch_not_advanced`);
    }
  }
}

async function claim(
  context: DoorwayContext,
  route: Extract<Route, { to: "claim" }>,
  form: URLSearchParams,
): Promise<Response> {
  if (form.get("step") !== "claim") {
    return refusedClaim(context.path);
  }

  const token = openWithLanding(
    route.sealed,
    context.landingId,
    linkOf(context, KIND),
  );

  if (!token) {
    return refusedClaim(context.path);
  }

  const person = await signedInPerson();

  if (person === "unavailable") {
    return doorwayUnavailable(claimPath());
  }

  if (person?.id !== route.recipientUserId) {
    return doorwayResponse(notRecipientView(person, context), { status: 401 });
  }

  if (!(await endOtherSessions(person.supabase, KIND))) {
    return doorwayUnavailable(claimPath());
  }

  const outcome = await redeemAccountClaim(
    context.tenantId,
    person.supabase,
    token,
  );

  if (outcome === "unavailable") {
    return doorwayUnavailable(claimPath());
  }

  if (outcome === "refused") {
    return (await historyIsConnected(context.tenantId, person.supabase))
      ? doorwayResponse(connectedView(context.surface), {
          cookies: [clearLanding(context.path)],
        })
      : refusedClaim(context.path);
  }

  await spendLanding(context, route.recipientUserId);

  const gift = entryGiftCheckout(context.request);

  return doorwayRedirect(
    gift ? `${appBasePath()}${gift}` : defaultHome(context.surface),
    [
      clearLanding(context.path),
      sharedOriginChanged(),
      ...(gift ? [endEntryGift()] : []),
    ],
  );
}

export const accountClaimProducer: DoorwayProducer<typeof KIND> = {
  kind: KIND,
  admit,
  async landing(context, error) {
    const route = await routeOf(context);

    if (route.to === "refused") {
      return refusedClaimView();
    }

    const person = await signedInPerson();

    if (person === "unavailable") {
      return unavailableView(claimPath());
    }

    if (person?.id !== route.recipientUserId) {
      return notRecipientView(person, context);
    }

    return (await historyIsConnected(context.tenantId, person.supabase))
      ? connectedView(context.surface)
      : claimView(context, error);
  },
  async act(context, form) {
    const route = await routeOf(context);

    if (route.to === "refused") {
      return refusedClaim(context.path);
    }

    return await claim(context, route, form);
  },
};
