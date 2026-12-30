import { appBasePath } from "@asym/database/app-base-path";
import { z } from "zod";

import { generateProviderToken, loginAwaitsConfirmation } from "./auth-links";
import {
  clearLanding,
  doorwayRedirect,
  doorwayRefused,
  doorwayResponse,
  doorwayUnavailable,
  otherAccountView,
  refusedView,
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
  landingKey,
  linkOf,
  passwordLandingProducer,
  sharedOriginChanged,
} from "./doorway-password";
import type { PasswordLanding, Supabase } from "./doorway-password";
import { openWithLanding } from "./link-seal";
import { signedInPerson } from "./signed-in-person";
import type { SignedInPerson } from "./signed-in-person";
import {
  advanceLoginLinkEpoch,
  confirmProtectedLanding,
  consumeProtectedLanding,
  openProtectedLanding,
} from "../identity/protected-links";
import { acceptMembershipInvitation } from "../invitations/accept";

const KIND = "invitation";

const invitationSchema = z.object({
  selector: z.string().min(1),
  verifier: z.string().min(1),
  email: z.string().min(1),
});

type Invitation = z.infer<typeof invitationSchema>;

function readInvitation(credential: string | null): Invitation | null {
  if (!credential) {
    return null;
  }

  try {
    const read = invitationSchema.safeParse(JSON.parse(credential));

    return read.success ? read.data : null;
  } catch {
    return null;
  }
}

async function accept(
  context: DoorwayContext,
  supabase: Supabase,
  invitation: Invitation | null,
): Promise<Response | null> {
  if (!invitation) {
    return doorwayRefused(context);
  }

  const outcome = await acceptMembershipInvitation(
    supabase,
    invitation.selector,
    invitation.verifier,
    context.tenantId,
  );

  if (outcome.ok) {
    return null;
  }

  if (outcome.code === "INVITATION_INVALID") {
    return doorwayRefused(context);
  }

  if (outcome.status >= 500) {
    return doorwayUnavailable(context.recoveryPath);
  }

  return doorwayResponse(
    { title: "This invitation can’t be accepted", message: outcome.error },
    { status: outcome.status, cookies: [clearLanding(context.path)] },
  );
}

const invitationLanding: PasswordLanding = {
  kind: KIND,
  tokenKind: "signup",
  title: "Accept your invitation",
  message: () =>
    "Choose the password you’ll use to sign in, and you’ll join the organization.",
  button: "Accept invitation",
  passwordLabel: "Password",
  replaceEarlierPassword: true,
  async tokenOf(credential, visitor) {
    const invitation = readInvitation(credential);

    if (!invitation) {
      return null;
    }

    const token = await generateProviderToken(
      "signup",
      invitation.email,
      visitor,
    );

    if (token === "unavailable") {
      return "unavailable";
    }

    return token?.tokenHash ?? null;
  },
  afterSave: async (context, client, _person, credential) =>
    credential === null
      ? null
      : await accept(context, client, readInvitation(credential)),
};

const newPerson = passwordLandingProducer(invitationLanding);

const JOINED_TITLE = "You’ve joined the organization";
const JOINED_MESSAGE = "You’ve already accepted this invitation.";

const joinedPerson = passwordLandingProducer({
  ...invitationLanding,
  title: JOINED_TITLE,
  message: () => `${JOINED_MESSAGE} Enter your password to continue.`,
  button: "Continue",
  missingPassword: "Enter the password you chose for this account.",
  wrongPassword:
    "That password didn’t work. Enter the one you chose for this account.",
});

type Route =
  | { to: "busy" }
  | { to: "refused" }
  | { to: "new" }
  | { to: "accepted"; recipientUserId: string }
  | { to: "existing"; recipientUserId: string; sealed: Buffer };

async function routeOf(context: DoorwayContext): Promise<Route> {
  const opening = await openProtectedLanding(
    landingKey(context),
    KIND,
    context.press,
  );

  if (opening.status === "refused" || opening.status === "busy") {
    return { to: opening.status };
  }

  if (opening.status === "open") {
    return { to: "accepted", recipientUserId: opening.recipientUserId };
  }

  if (opening.status === "sealed" && !opening.awaitsConfirmation) {
    return {
      to: "existing",
      recipientUserId: opening.recipientUserId,
      sealed: opening.sealed,
    };
  }

  return { to: "new" };
}

const acceptView = (context: DoorwayContext, error?: string): DoorwayView => ({
  title: "Accept your invitation",
  message:
    "You’re signed in with the invited account. Accept to join the organization.",
  form: {
    action: context.path,
    csrf: context.csrf,
    step: "accept",
    button: "Accept invitation",
    error,
  },
});

const joinedView = (context: DoorwayContext, error?: string): DoorwayView => ({
  title: JOINED_TITLE,
  message: JOINED_MESSAGE,
  form: {
    action: context.path,
    csrf: context.csrf,
    step: "accept",
    button: "Continue",
    error,
  },
});

const signInView = (): DoorwayView => ({
  title: "Sign in to accept your invitation",
  message:
    "This invitation is for an account that already exists. Sign in with it in this browser, then open the link in your email again.",
  link: { href: `${appBasePath()}/login`, label: "Sign in" },
});

const notInviteeView = (
  person: SignedInPerson | null,
  place: Pick<DoorwayAdmission, "path" | "csrf">,
): DoorwayView =>
  person
    ? otherAccountView(
        place,
        "This invitation is for another account. Sign out, sign in with the invited account, then open the link in your email again.",
      )
    : signInView();

async function admit({
  press,
  recipientUserId,
  path,
  recoveryPath,
  csrf,
}: DoorwayAdmission): Promise<Response | null> {
  if (press === "resumed") {
    return null;
  }

  if (!recipientUserId) {
    return doorwayRefused({ path, recoveryPath });
  }

  const person = await signedInPerson();

  if (person === "unavailable") {
    return doorwayUnavailable(recoveryPath);
  }

  if (person?.id === recipientUserId) {
    return null;
  }

  const newPersonInvited = await loginAwaitsConfirmation(recipientUserId);

  if (newPersonInvited === "unavailable") {
    return doorwayUnavailable(recoveryPath);
  }

  return newPersonInvited
    ? null
    : doorwayResponse(notInviteeView(person, { path, csrf }), { status: 401 });
}

async function askExisting(
  context: DoorwayContext,
  recipientUserId: string,
): Promise<Response> {
  const person = await signedInPerson();

  if (person === "unavailable") {
    return doorwayUnavailable(context.recoveryPath);
  }

  return person?.id === recipientUserId
    ? doorwayResponse(acceptView(context))
    : doorwayResponse(notInviteeView(person, context), { status: 401 });
}

async function landingIsUsed(
  context: DoorwayContext,
  recipientUserId: string,
): Promise<boolean> {
  const key = landingKey(context);

  try {
    if (await consumeProtectedLanding(key, KIND, recipientUserId)) {
      return true;
    }

    const { status } = await openProtectedLanding(key, KIND);

    return status === "refused";
  } catch {
    return false;
  }
}

async function goHome(
  context: DoorwayContext,
  recipientUserId: string,
): Promise<Response> {
  if (!(await landingIsUsed(context, recipientUserId))) {
    console.error("[auth] invitation_landing_not_consumed");

    try {
      await advanceLoginLinkEpoch(recipientUserId);
    } catch {
      console.error("[auth] invitation_epoch_not_advanced");
    }
  }

  return doorwayRedirect(defaultHome(context.surface), [
    clearLanding(context.path),
    sharedOriginChanged(),
  ]);
}

async function resumeAccepted(
  context: DoorwayContext,
  recipientUserId: string,
): Promise<Response> {
  const person = await signedInPerson();

  if (person === "unavailable") {
    return doorwayUnavailable(context.recoveryPath);
  }

  return person?.id === recipientUserId
    ? await goHome(context, recipientUserId)
    : doorwayResponse(notInviteeView(person, context), { status: 401 });
}

async function acceptExisting(
  context: DoorwayContext,
  route: Extract<Route, { to: "existing" }>,
  form: URLSearchParams,
): Promise<Response> {
  if (form.get("step") === "password") {
    return await askExisting(context, route.recipientUserId);
  }

  if (form.get("step") !== "accept") {
    return doorwayRefused(context);
  }

  const invitation = readInvitation(
    openWithLanding(route.sealed, context.landingId, linkOf(context, KIND)),
  );

  if (!invitation) {
    return doorwayRefused(context);
  }

  const person = await signedInPerson();

  if (person === "unavailable") {
    return doorwayUnavailable(context.recoveryPath);
  }

  if (person?.id !== route.recipientUserId) {
    return doorwayResponse(notInviteeView(person, context), { status: 401 });
  }

  const stop = await accept(context, person.supabase, invitation);

  if (stop) {
    return stop;
  }

  let confirmed: boolean;

  try {
    confirmed = await confirmProtectedLanding(
      landingKey(context),
      KIND,
      route.recipientUserId,
    );
  } catch {
    return doorwayUnavailable(context.recoveryPath);
  }

  if (!confirmed) {
    return doorwayRefused(context);
  }

  return await goHome(context, route.recipientUserId);
}

export const invitationProducer: DoorwayProducer = {
  kind: KIND,
  admit,
  stillFinishing: newPerson.stillFinishing,
  async landing(context, error) {
    const route = await routeOf(context);

    if (route.to === "refused") {
      return refusedView(context.recoveryPath);
    }

    if (route.to === "new" || route.to === "busy") {
      return await newPerson.landing(context, error);
    }

    const person = await signedInPerson();

    if (person === "unavailable") {
      return unavailableView(context.recoveryPath);
    }

    const invitee = person?.id === route.recipientUserId;

    if (route.to === "accepted") {
      return invitee
        ? joinedView(context, error)
        : await joinedPerson.landing(context, error);
    }

    return invitee
      ? acceptView(context, error)
      : notInviteeView(person, context);
  },
  async act(context, form) {
    const route = await routeOf(context);

    if (route.to === "busy") {
      return await newPerson.stillFinishing(context);
    }

    if (route.to === "refused") {
      return doorwayRefused(context);
    }

    if (route.to === "accepted") {
      return form.get("step") === "accept"
        ? await resumeAccepted(context, route.recipientUserId)
        : await joinedPerson.act(context, form);
    }

    if (route.to === "new") {
      return await newPerson.act(context, form);
    }

    return await acceptExisting(context, route, form);
  },
};
