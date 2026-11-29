import {
  keySetWatch,
  readRecoveryWindow,
  type KeySetWatch,
} from "@asym/auth/password-recovery-session";
import { appBasePath } from "@asym/database/app-base-path";
import { createClient } from "@asym/database/supabase/server";
import { cookies } from "next/headers";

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
  advanceLoginLinkEpoch,
  confirmProtectedLanding,
  consumeProtectedLanding,
  openProtectedLanding,
  type LandingKey,
} from "../identity/protected-links";
import { clearSignInAccount } from "../identity/sign-in-limits";

const KIND = "recovery";
const AUTH_COOKIE = /^sb-.+-auth-token(?:\.\d+)?$/;

type Supabase = Awaited<ReturnType<typeof createClient>>;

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

const landingKey = (context: DoorwayContext): LandingKey => ({
  selector: context.selector,
  surface: context.surface,
  landingDigest: landingDigest(context.landingId),
  nameGeneration: context.nameGeneration,
});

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

async function endRecoverySession(supabase: Supabase): Promise<void> {
  try {
    const { error } = await supabase.auth.signOut({ scope: "local" });
    if (!error) return;
  } catch {}
  console.error("[auth] recovery_session_not_ended");
  const jar = await cookies();
  for (const { name } of jar.getAll())
    if (AUTH_COOKIE.test(name))
      jar.set(name, "", { path: "/", maxAge: 0, expires: new Date(0) });
}

async function heldRecoverySession(
  supabase: Supabase,
  keySet: KeySetWatch,
  recipientUserId: string,
): Promise<"held" | "none" | "unavailable"> {
  const { data } = await supabase.auth.getSession();
  if (!data.session) return "none";
  let window;
  try {
    window = await readRecoveryWindow(supabase, undefined, keySet);
  } catch {
    return "unavailable";
  }
  if (!window) return "none";
  const { data: read, error } = await supabase.auth.getUser();
  if (error) return providerUnavailable(error) ? "unavailable" : "none";
  return read.user?.id === recipientUserId ? "held" : "none";
}

async function afterSave(
  context: DoorwayContext,
  supabase: Supabase,
  person: { id: string; email: string },
  password: string,
): Promise<Response> {
  let used = false;
  try {
    used = await consumeProtectedLanding(landingKey(context), KIND, person.id);
  } catch {}
  if (!used) {
    console.error("[auth] recovery_landing_not_consumed");
    try {
      await advanceLoginLinkEpoch(person.id);
    } catch {
      console.error("[auth] recovery_epoch_not_advanced");
    }
  }
  try {
    await clearSignInAccount(signInAccountKey(person.email));
  } catch {
    console.error("[auth] sign_in_clear_failed");
  }
  await endRecoverySession(supabase);
  try {
    const { error } = await supabase.auth.signInWithPassword({
      email: person.email,
      password,
    });
    if (error) console.error("[auth] recovery_session_not_replaced");
  } catch {
    console.error("[auth] recovery_session_not_replaced");
  }
  return doorwayRedirect(homePath(), [clearLanding(context.path)]);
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

  const key = landingKey(context);
  const opening = await openProtectedLanding(key, KIND);
  if (opening.status === "refused") return refused(context);

  const visitor = visitorAddress(context.request);
  const keySet = keySetWatch(visitorForwardingFetch(visitor));
  const supabase = await createClient(null, { fetch: keySet.fetch });
  const endAndRefuse = async () => {
    await endRecoverySession(supabase);
    return refused(context);
  };
  if (opening.status === "sealed") {
    const held = await heldRecoverySession(
      supabase,
      keySet,
      opening.recipientUserId,
    );
    if (held === "unavailable") return doorwayUnavailable(context.recoveryPath);
    if (held === "none") {
      const tokenHash = openWithLanding(opening.sealed, context.landingId, {
        tenantId: context.tenantId,
        nameGeneration: context.nameGeneration,
        surface: context.surface,
        kind: KIND,
        selector: context.selector,
      });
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
      if (error) {
        await endRecoverySession(supabase);
        return doorwayUnavailable(context.recoveryPath);
      }
    }
    let confirmed: boolean;
    try {
      confirmed = await confirmProtectedLanding(
        key,
        KIND,
        opening.recipientUserId,
      );
    } catch {
      return doorwayUnavailable(context.recoveryPath);
    }
    if (!confirmed) return endAndRefuse();
  }

  const { data: read, error: readError } = await supabase.auth.getUser();
  if (readError && providerUnavailable(readError))
    return doorwayUnavailable(context.recoveryPath);
  const person = read.user;
  if (!person || person.id !== opening.recipientUserId || !person.email)
    return endAndRefuse();

  const { data, error } = await supabase.auth.updateUser({ password });
  if (error) {
    const reason = refusalOfSave(error);
    return reason
      ? again(context, reason)
      : doorwayUnavailable(context.recoveryPath);
  }
  if (data.user?.id !== person.id)
    return doorwayUnavailable(context.recoveryPath);

  return afterSave(
    context,
    supabase,
    { id: person.id, email: person.email },
    password,
  );
}

export const recoveryProducer: DoorwayProducer = {
  kind: KIND,
  landing: landingView,
  act,
};
