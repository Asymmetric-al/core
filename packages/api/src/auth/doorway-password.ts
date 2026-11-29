import { CLIPBOARD_RESET_COOKIE } from "@asym/auth/clipboard-reset";
import {
  keySetWatch,
  readRecoveryWindow,
  type KeySetWatch,
} from "@asym/auth/password-recovery-session";
import { appBasePath } from "@asym/database/app-base-path";
import { createClient } from "@asym/database/supabase/server";
import { cookies } from "next/headers";
import { z } from "zod";

import {
  redeemProviderToken,
  visitorForwardingFetch,
  type ProviderTokenKind,
} from "./auth-links";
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
import {
  landingDigest,
  openWithLanding,
  sealWithLanding,
  type LinkContext,
} from "./link-seal";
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
  stashProtectedLandingSession,
  type LandingKey,
} from "../identity/protected-links";
import { clearSignInAccount } from "../identity/sign-in-limits";

const AUTH_COOKIE = /^sb-.+-auth-token(?:\.\d+)?$/;

export type Supabase = Awaited<ReturnType<typeof createClient>>;

export interface LandedPerson {
  id: string;
  email: string;
}

export interface PasswordLanding {
  kind: string;
  tokenKind: ProviderTokenKind;
  title: string;
  message: string;
  button: string;
  passwordLabel?: string;
  checkHeldRecovery?: boolean;
  tokenOf(
    credential: string,
    visitor: string | null,
  ): string | null | Promise<string | null | "unavailable">;
  beforeConfirm?(
    context: DoorwayContext,
    supabase: Supabase,
    credential: string,
  ): Promise<Response | null>;
  home?(): string;
}

const stashSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  credential: z.string().min(1),
});

export const landingKey = (context: DoorwayContext): LandingKey => ({
  selector: context.selector,
  surface: context.surface,
  landingDigest: landingDigest(context.landingId),
  nameGeneration: context.nameGeneration,
});

export const linkOf = (context: DoorwayContext, kind: string): LinkContext => ({
  tenantId: context.tenantId,
  nameGeneration: context.nameGeneration,
  surface: context.surface,
  kind,
  selector: context.selector,
});

const stashLinkOf = (context: DoorwayContext, kind: string): LinkContext =>
  linkOf(context, `${kind}#session`);

export const sharedOriginChanged = () =>
  `${CLIPBOARD_RESET_COOKIE}=1; Path=/; SameSite=Lax${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;

export function defaultHome(): string {
  const base = appBasePath();
  return base === "" ? "/donor-dashboard" : base;
}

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

export async function endLandingSession(
  supabase: Supabase,
  kind: string,
): Promise<void> {
  try {
    const { error } = await supabase.auth.signOut({ scope: "local" });
    if (!error) return;
  } catch {}
  console.error(`[auth] ${kind}_session_not_ended`);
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

export function passwordLandingProducer(
  spec: PasswordLanding,
): DoorwayProducer {
  const home = spec.home ?? defaultHome;

  function landingView(context: DoorwayContext, error?: string): DoorwayView {
    return {
      title: spec.title,
      message: spec.message,
      form: {
        action: context.path,
        csrf: context.csrf,
        step: "password",
        button: spec.button,
        password: {
          label: spec.passwordLabel ?? "New password",
          hint: `Use at least ${PASSWORD_MIN_LENGTH} characters.`,
        },
        error,
      },
    };
  }

  const refused = (context: DoorwayContext) => doorwayRefused(context);
  const again = (context: DoorwayContext, error: string, status = 422) =>
    doorwayResponse(landingView(context, error), { status });

  async function afterSave(
    context: DoorwayContext,
    supabase: Supabase,
    person: LandedPerson,
    password: string,
  ): Promise<Response> {
    let used = false;
    try {
      used = await consumeProtectedLanding(
        landingKey(context),
        spec.kind,
        person.id,
      );
    } catch {}
    if (!used) {
      console.error(`[auth] ${spec.kind}_landing_not_consumed`);
      try {
        await advanceLoginLinkEpoch(person.id);
      } catch {
        console.error(`[auth] ${spec.kind}_epoch_not_advanced`);
      }
    }
    try {
      await clearSignInAccount(signInAccountKey(person.email));
    } catch {
      console.error("[auth] sign_in_clear_failed");
    }
    await endLandingSession(supabase, spec.kind);
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: person.email,
        password,
      });
      if (error) console.error(`[auth] ${spec.kind}_session_not_replaced`);
    } catch {
      console.error(`[auth] ${spec.kind}_session_not_replaced`);
    }
    return doorwayRedirect(home(), [
      clearLanding(context.path),
      sharedOriginChanged(),
    ]);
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
    const opening = await openProtectedLanding(key, spec.kind);
    if (opening.status === "refused") return refused(context);

    const visitor = visitorAddress(context.request);
    const keySet = keySetWatch(visitorForwardingFetch(visitor));
    const supabase = await createClient(null, { fetch: keySet.fetch });
    const endAndRefuse = async () => {
      await endLandingSession(supabase, spec.kind);
      return refused(context);
    };

    if (opening.status === "sealed" || opening.status === "session") {
      let credential: string | null = null;
      let tokens: { access_token: string; refresh_token: string } | null = null;
      if (opening.status === "session") {
        const stashed = openWithLanding(
          opening.sealed,
          context.landingId,
          stashLinkOf(context, spec.kind),
        );
        const parsed = stashed ? safeJson(stashed) : null;
        const read = stashSchema.safeParse(parsed);
        if (!read.success) return refused(context);
        credential = read.data.credential;
        tokens = read.data;
      } else {
        credential = openWithLanding(
          opening.sealed,
          context.landingId,
          linkOf(context, spec.kind),
        );
        if (!credential) return refused(context);
        const held = spec.checkHeldRecovery
          ? await heldRecoverySession(supabase, keySet, opening.recipientUserId)
          : "none";
        if (held === "unavailable")
          return doorwayUnavailable(context.recoveryPath);
        if (held === "none") {
          const tokenHash = await spec.tokenOf(credential, visitor);
          if (tokenHash === "unavailable")
            return doorwayUnavailable(context.recoveryPath);
          if (!tokenHash) return refused(context);
          const session = await redeemProviderToken(
            spec.tokenKind,
            tokenHash,
            visitor,
          );
          if (session === "refused") return refused(context);
          if (session === "unavailable")
            return doorwayUnavailable(context.recoveryPath);
          if (session.userId !== opening.recipientUserId)
            return refused(context);
          tokens = {
            access_token: session.accessToken,
            refresh_token: session.refreshToken,
          };
          try {
            await stashProtectedLandingSession(
              key,
              spec.kind,
              opening.recipientUserId,
              sealWithLanding(
                JSON.stringify({ ...tokens, credential }),
                context.landingId,
                stashLinkOf(context, spec.kind),
              ),
            );
          } catch {
            console.error(`[auth] ${spec.kind}_session_not_stashed`);
          }
        }
      }
      if (tokens) {
        const { error } = await supabase.auth.setSession(tokens);
        if (error) return doorwayUnavailable(context.recoveryPath);
      }
      if (spec.beforeConfirm) {
        const stop = await spec.beforeConfirm(context, supabase, credential);
        if (stop) return stop;
      }
      let confirmed: boolean;
      try {
        confirmed = await confirmProtectedLanding(
          key,
          spec.kind,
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

  return { kind: spec.kind, landing: landingView, act };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
