import { appBasePath } from "@asym/database/app-base-path";
import { createClient } from "@asym/database/supabase/server";

import { redeemProviderToken, visitorForwardingFetch } from "./auth-links";
import {
  clearLanding,
  doorwayRedirect,
  doorwayRefused,
  doorwayResponse,
  doorwayUnavailable,
  type DoorwayContext,
  type DoorwayProducer,
  type DoorwayView,
} from "./doorway-page";
import { landingDigest, openWithLanding } from "./link-seal";
import { PASSWORD_MIN_LENGTH } from "./password";
import {
  providerUnavailable,
  readPassword,
  signInAccountKey,
  visitorAddress,
} from "./sign-in-answers";
import {
  consumeProtectedLanding,
  openProtectedLanding,
} from "../identity/protected-links";
import { clearSignInAccount } from "../identity/sign-in-limits";

const KIND = "recovery";

function landingView(context: DoorwayContext, error?: string): DoorwayView {
  return {
    title: "Choose a new password",
    message: "Enter the new password for your account.",
    form: {
      action: context.path,
      csrf: context.csrf,
      step: "password",
      button: "Save new password",
      password: {
        label: "New password",
        hint: `Use at least ${PASSWORD_MIN_LENGTH} characters.`,
      },
      error,
    },
  };
}

function homePath(): string {
  const base = appBasePath();
  return base === "" ? "/donor-dashboard" : base;
}

const refused = (context: DoorwayContext) => doorwayRefused(context);

const again = (context: DoorwayContext, error: string, status = 422) =>
  doorwayResponse(landingView(context, error), { status });

function refusalOfSave(error: {
  code?: string;
  status?: number;
  name?: string;
}) {
  if (providerUnavailable(error)) return null;
  if (error.code === "same_password")
    return "Choose a password you haven’t used here.";
  return "That password can’t be used. Choose a longer or less common one.";
}

async function act(context: DoorwayContext, form: URLSearchParams) {
  if (form.get("step") !== "password") return refused(context);
  const password = readPassword(form.get("password"));
  if (!password) return again(context, "Enter a new password.", 400);
  if (password.length < PASSWORD_MIN_LENGTH)
    return again(
      context,
      `Use at least ${PASSWORD_MIN_LENGTH} characters.`,
      400,
    );

  const landing = landingDigest(context.landingId);
  const opening = await openProtectedLanding(
    landing,
    context.nameGeneration,
    KIND,
  );
  if (opening.status === "refused") return refused(context);

  const visitor = visitorAddress(context.request);
  const supabase = await createClient(null, {
    fetch: visitorForwardingFetch(visitor),
  });
  if (opening.status === "opened") {
    const tokenHash = openWithLanding(opening.sealed, context.landingId);
    if (!tokenHash) return refused(context);
    const session = await redeemProviderToken(KIND, tokenHash, visitor);
    if (session === "refused") return refused(context);
    if (session === "unavailable")
      return doorwayUnavailable(context.recoveryPath);
    if (session.userId !== opening.recipientUserId) return refused(context);
    const { error } = await supabase.auth.setSession({
      access_token: session.accessToken,
      refresh_token: session.refreshToken,
    });
    if (error) return doorwayUnavailable(context.recoveryPath);
  }

  const { data: read } = await supabase.auth.getUser();
  const person = read.user;
  if (!person || person.id !== opening.recipientUserId || !person.email)
    return refused(context);

  const { data, error } = await supabase.auth.updateUser({ password });
  if (error) {
    const reason = refusalOfSave(error);
    return reason
      ? again(context, reason)
      : doorwayUnavailable(context.recoveryPath);
  }
  if (data.user?.id !== person.id)
    return doorwayUnavailable(context.recoveryPath);

  if (
    !(await consumeProtectedLanding(
      landing,
      context.nameGeneration,
      KIND,
      person.id,
    ))
  )
    console.error("[auth] recovery_landing_not_consumed");
  try {
    await clearSignInAccount(signInAccountKey(person.email));
  } catch {
    console.error("[auth] sign_in_clear_failed");
  }
  await supabase.auth.signOut({ scope: "local" });
  const { error: signedIn } = await supabase.auth.signInWithPassword({
    email: person.email,
    password,
  });
  if (signedIn) console.error("[auth] recovery_session_not_replaced");
  return doorwayRedirect(homePath(), [clearLanding(context.path)]);
}

export const recoveryProducer: DoorwayProducer = {
  kind: KIND,
  landing: landingView,
  act,
};
