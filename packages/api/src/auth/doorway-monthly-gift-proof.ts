import {
  createRpcAssignmentReader,
  resolveActiveAssignment,
} from "@asym/auth/principal";
import { ASSIGNMENT_HEADER, TENANT_HEADER } from "@asym/auth/request-headers";
import { appBasePath } from "@asym/database/app-base-path";
import { z } from "zod";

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
import { landingKey, linkOf, sharedOriginChanged } from "./doorway-password";
import { openWithLanding } from "./link-seal";
import { signedInPerson } from "./signed-in-person";
import type { SignedInPerson } from "./signed-in-person";
import { openProtectedLanding } from "../identity/protected-links";

const KIND = "monthly_gift_proof";
const TITLE = "Confirm your monthly gift";

type Route =
  | { to: "refused" }
  | { to: "prove"; recipientUserId: string; sealed: Buffer };

export const pledgesPath = () => `${appBasePath()}/donor-dashboard/pledges`;

export const refusedMonthlyGiftProof = (path: string) =>
  doorwayRefused({ path, recoveryPath: pledgesPath() });

async function routeOf(context: DoorwayContext): Promise<Route> {
  const opening = await openProtectedLanding(landingKey(context), KIND);

  if (opening.status === "sealed" && !opening.awaitsConfirmation) {
    return {
      to: "prove",
      recipientUserId: opening.recipientUserId,
      sealed: opening.sealed,
    };
  }

  return { to: "refused" };
}

const proveView = (context: DoorwayContext, error?: string): DoorwayView => ({
  title: TITLE,
  message:
    "You’re signed in with the account this link was sent to. Confirm that the monthly gift given with this email address is yours.",
  form: {
    action: context.path,
    csrf: context.csrf,
    step: "prove",
    button: TITLE,
    error,
  },
});

const signInView = (): DoorwayView => ({
  title: "Sign in to confirm your monthly gift",
  message:
    "This link is for the account it was sent to. Sign in with that account in this browser, then open the link in your email again.",
  link: { href: `${appBasePath()}/login`, label: "Sign in" },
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
    return refusedMonthlyGiftProof(path);
  }

  const person = await signedInPerson();

  if (person === "unavailable") {
    return doorwayUnavailable(pledgesPath());
  }

  return person?.id === recipientUserId
    ? null
    : doorwayResponse(notRecipientView(person, { path, csrf }), {
        status: 401,
      });
}

const redeemStatusSchema = z.object({ status: z.string() });

async function redeem(
  context: DoorwayContext,
  person: SignedInPerson,
  token: string,
): Promise<"proven" | "refused" | "unavailable"> {
  try {
    const assignment = await resolveActiveAssignment(
      {
        userId: person.id,
        roleClass: "donor",
        expectedTenantId: context.tenantId,
        nameTenantId: context.tenantId,
      },
      createRpcAssignmentReader(person.supabase),
    );

    if (!assignment.ok) {
      return assignment.reason === "reader_error" ? "unavailable" : "refused";
    }

    const { data, error } = await person.supabase
      .rpc("redeem_recurring_proof", {
        p_tenant_id: context.tenantId,
        p_token: token,
        p_selector: context.selector,
        p_landing_digest: `\\x${landingKey(context).landingDigest.toString("hex")}`,
      })
      .setHeader(TENANT_HEADER, context.tenantId)
      .setHeader(ASSIGNMENT_HEADER, assignment.assignment.assignmentId);

    if (error) {
      return error.code === "42501" ? "refused" : "unavailable";
    }

    const parsed = redeemStatusSchema.safeParse(data);

    return parsed.success && parsed.data.status === "proven"
      ? "proven"
      : "refused";
  } catch {
    return "unavailable";
  }
}

async function prove(
  context: DoorwayContext,
  route: Extract<Route, { to: "prove" }>,
  form: URLSearchParams,
): Promise<Response> {
  if (form.get("step") !== "prove") {
    return refusedMonthlyGiftProof(context.path);
  }

  const token = openWithLanding(
    route.sealed,
    context.landingId,
    linkOf(context, KIND),
  );

  if (!token) {
    return refusedMonthlyGiftProof(context.path);
  }

  const person = await signedInPerson();

  if (person === "unavailable") {
    return doorwayUnavailable(pledgesPath());
  }

  if (person?.id !== route.recipientUserId) {
    return doorwayResponse(notRecipientView(person, context), { status: 401 });
  }

  const outcome = await redeem(context, person, token);

  if (outcome === "unavailable") {
    return doorwayUnavailable(pledgesPath());
  }

  if (outcome === "refused") {
    return refusedMonthlyGiftProof(context.path);
  }

  return doorwayRedirect(pledgesPath(), [
    clearLanding(context.path),
    sharedOriginChanged(),
  ]);
}

export const monthlyGiftProofProducer: DoorwayProducer = {
  kind: KIND,
  admit,
  async landing(context, error) {
    const route = await routeOf(context);

    if (route.to === "refused") {
      return refusedView(pledgesPath());
    }

    const person = await signedInPerson();

    if (person === "unavailable") {
      return unavailableView(pledgesPath());
    }

    return person?.id === route.recipientUserId
      ? proveView(context, error)
      : notRecipientView(person, context);
  },
  async act(context, form) {
    const route = await routeOf(context);

    if (route.to === "refused") {
      return refusedMonthlyGiftProof(context.path);
    }

    return await prove(context, route, form);
  },
};
