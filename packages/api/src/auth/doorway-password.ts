import { CLIPBOARD_RESET_COOKIE } from "@asym/auth/clipboard-reset";
import {
  keySetWatch,
  readRecoveryWindow,
} from "@asym/auth/password-recovery-session";
import type { KeySetWatch } from "@asym/auth/password-recovery-session";
import { appBasePath } from "@asym/database/app-base-path";
import { sessionCookieClears } from "@asym/database/session-cookie";
import {
  createAnonymousClient,
  createClient,
  requestSessionCookiePolicy,
} from "@asym/database/supabase/server";
import { cookies } from "next/headers";
import { z } from "zod";

import {
  confirmedLoginAddress,
  redeemProviderToken,
  replaceUnconfirmedPassword,
  visitorForwardingFetch,
} from "./auth-links";
import type { ProviderTokenKind } from "./auth-links";
import {
  clearLanding,
  doorwayRedirect,
  doorwayRefused,
  doorwayResponse,
  doorwayUnavailable,
} from "./doorway-page";
import type {
  DoorwayContext,
  DoorwayProducer,
  DoorwayView,
} from "./doorway-page";
import { landingDigest, openWithLanding, sealWithLanding } from "./link-seal";
import type { LinkContext } from "./link-seal";
import { PASSWORD_MIN_LENGTH } from "./password";
import {
  providerUnavailable,
  readPassword,
  signInAccountKey,
  visitorAddress,
} from "./sign-in-answers";
import { unkeptPassword } from "./unkept-password";
import {
  advanceLoginLinkEpoch,
  confirmProtectedLanding,
  consumeProtectedLanding,
  openProtectedLanding,
  stashProtectedLandingSession,
} from "../identity/protected-links";
import type { LandingKey } from "../identity/protected-links";
import { clearSignInAccount } from "../identity/sign-in-limits";

export type Supabase = Awaited<ReturnType<typeof createClient>>;

export type VerifiedClient = NonNullable<
  ReturnType<typeof createAnonymousClient>
>;

export interface LandedPerson {
  id: string;
  email: string;
}

interface Landed {
  path: string;
  cookies: string[];
}

export interface PasswordLanding {
  kind: string;
  tokenKind: ProviderTokenKind;
  title: string;
  message: (context: DoorwayContext) => string | Promise<string>;
  button: string;
  passwordLabel?: string;
  checkHeldRecovery?: boolean;
  replaceEarlierPassword?: boolean;
  resumesOpened?: boolean;
  tokenOf: (
    credential: string,
    visitor: string | null,
    replacedFor: string | null,
  ) => string | null | Promise<string | null>;
  afterSave?: (
    context: DoorwayContext,
    client: VerifiedClient,
    person: LandedPerson,
    credential: string | null,
  ) => Promise<Response | Landed | null>;
  home?: (surface: string) => string;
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

export function defaultHome(surface: string): string {
  const base = appBasePath();

  if (base !== "") {
    return base;
  }

  return surface === "donor_account" ? "/donor-dashboard" : "/";
}

type Tokens = { access_token: string; refresh_token: string };

type Session = {
  client: VerifiedClient;
  end: () => Promise<void>;
};

function parseStash(text: string): z.infer<typeof stashSchema> | null {
  try {
    const parsed = stashSchema.safeParse(JSON.parse(text));

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const ATTEMPTS = 3;

export function signInPath(): string {
  return `${appBasePath()}/login`;
}

const savedView = (): DoorwayView => ({
  title: "Your password is saved",
  message: "We couldn’t sign you in just now. Sign in with your new password.",
  link: { href: signInPath(), label: "Sign in" },
});

async function stashSession(
  context: DoorwayContext,
  kind: string,
  recipientUserId: string,
  tokens: Tokens,
  credential: string,
): Promise<boolean | "unavailable"> {
  const sealed = sealWithLanding(
    JSON.stringify({ ...tokens, credential }),
    context.landingId,
    stashLinkOf(context, kind),
  );

  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    try {
      return await stashProtectedLandingSession(
        landingKey(context),
        kind,
        recipientUserId,
        sealed,
      );
    } catch {
      continue;
    }
  }

  console.error(`[auth] ${kind}_session_not_stashed`);

  return "unavailable";
}

async function endVerifiedSession(
  client: VerifiedClient,
  kind: string,
): Promise<void> {
  let ended = false;

  try {
    const { error } = await client.auth.signOut({ scope: "local" });
    ended = !error;
  } catch {
    ended = false;
  }

  if (!ended) {
    console.error(`[auth] ${kind}_session_not_ended`);
  }
}

const visitorClient = (visitor: string | null) =>
  createAnonymousClient({ fetch: visitorForwardingFetch(visitor) });

export async function endOtherSessions(
  client: Supabase,
  kind: string,
): Promise<boolean> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    try {
      const { error } = await client.auth.signOut({ scope: "others" });

      if (!error) {
        return true;
      }
    } catch {
      continue;
    }
  }

  console.error(`[auth] ${kind}_other_sessions_not_ended`);

  return false;
}

function refusalOfSave(error: {
  code?: string;
  status?: number;
  name?: string;
}) {
  if (providerUnavailable(error)) {
    return null;
  }

  if (error.code === "same_password") {
    return "Choose a password you haven’t used here.";
  }

  return "That password can’t be used. Choose a longer or less common one.";
}

export async function endLandingSession(
  supabase: Supabase,
  kind: string,
): Promise<void> {
  let ended = false;

  try {
    const { error } = await supabase.auth.signOut({ scope: "local" });
    ended = !error;
  } catch {
    ended = false;
  }

  if (ended) {
    return;
  }

  console.error(`[auth] ${kind}_session_not_ended`);
  const jar = await cookies();
  const policy = await requestSessionCookiePolicy();

  if (!policy) {
    return;
  }

  for (const clear of sessionCookieClears(policy, jar.getAll())) {
    jar.set(clear.name, "", { ...clear.options, expires: new Date(0) });
  }
}

async function heldRecoverySession(
  supabase: Supabase,
  keySet: KeySetWatch,
  recipientUserId: string,
): Promise<"held" | "none" | "unavailable"> {
  const { data } = await supabase.auth.getSession();

  if (!data.session) {
    return "none";
  }

  let window;

  try {
    window = await readRecoveryWindow(supabase, undefined, keySet);
  } catch {
    return "unavailable";
  }

  if (!window) {
    return "none";
  }

  const { data: read, error } = await supabase.auth.getUser();

  if (error) {
    return providerUnavailable(error) ? "unavailable" : "none";
  }

  return read.user?.id === recipientUserId ? "held" : "none";
}

export function passwordLandingProducer(
  spec: PasswordLanding,
): DoorwayProducer {
  const home = spec.home ?? defaultHome;

  async function landingView(
    context: DoorwayContext,
    error?: string,
  ): Promise<DoorwayView> {
    return {
      title: spec.title,
      message: await spec.message(context),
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

  const again = async (context: DoorwayContext, error: string, status = 422) =>
    doorwayResponse(await landingView(context, error), { status });

  async function finish(
    context: DoorwayContext,
    browser: Supabase,
    session: Session,
    person: LandedPerson,
    password: string,
    credential: string | null,
    confirmed: boolean,
    settle: (response: Response) => Promise<Response>,
  ): Promise<Response> {
    const endEarlierLinks = async () => {
      for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
        try {
          await advanceLoginLinkEpoch(person.id);

          return true;
        } catch {
          continue;
        }
      }

      console.error(`[auth] ${spec.kind}_epoch_not_advanced`);

      return false;
    };

    const unfinished = () => settle(doorwayUnavailable(context.recoveryPath));

    if (
      spec.replaceEarlierPassword &&
      !(await endOtherSessions(session.client, spec.kind))
    ) {
      return await unfinished();
    }

    const landed =
      (await spec.afterSave?.(context, session.client, person, credential)) ??
      null;

    if (landed instanceof Response) {
      if (landed.status === 503) {
        return await settle(landed);
      }

      if (!(await endEarlierLinks())) {
        return await unfinished();
      }

      await session.end();

      return landed;
    }

    const key = landingKey(context);
    let open = confirmed;

    if (!confirmed) {
      let answer: boolean | "unavailable";

      try {
        answer = await confirmProtectedLanding(key, spec.kind, person.id);
      } catch {
        answer = "unavailable";
      }

      if (answer === false) {
        if (!(await endEarlierLinks())) {
          return await unfinished();
        }

        await session.end();

        return refused(context);
      }

      open = answer === true;
    }

    let used = false;

    if (open) {
      try {
        used = await consumeProtectedLanding(key, spec.kind, person.id);
      } catch {
        used = false;
      }
    }

    if (!used) {
      console.error(`[auth] ${spec.kind}_landing_not_consumed`);

      if (!(await endEarlierLinks())) {
        return await unfinished();
      }
    }

    try {
      await clearSignInAccount(signInAccountKey(person.email));
    } catch {
      console.error("[auth] sign_in_clear_failed");
    }

    await session.end();
    let signedIn = false;

    try {
      const { error } = await browser.auth.signInWithPassword({
        email: person.email,
        password,
      });

      signedIn = !error;
    } catch {
      signedIn = false;
    }

    if (!signedIn) {
      console.error(`[auth] ${spec.kind}_session_not_replaced`);

      return doorwayResponse(savedView(), {
        cookies: [clearLanding(context.path)],
      });
    }

    return doorwayRedirect(landed?.path ?? home(context.surface), [
      clearLanding(context.path),
      sharedOriginChanged(),
      ...(landed?.cookies ?? []),
    ]);
  }

  async function finishHeld(
    context: DoorwayContext,
    browser: Supabase,
    recipientUserId: string,
    password: string,
    credential: string | null,
    confirmed: boolean,
  ): Promise<Response> {
    const held: Session = {
      client: browser,
      end: () => endLandingSession(browser, spec.kind),
    };

    const { data: read, error: readError } = await browser.auth.getUser();

    if (readError && providerUnavailable(readError)) {
      return doorwayUnavailable(context.recoveryPath);
    }

    const person = read.user;

    if (!person || person.id !== recipientUserId || !person.email) {
      await held.end();

      return refused(context);
    }

    const { data, error } = await browser.auth.updateUser({ password });

    if (error) {
      const reason = refusalOfSave(error);

      return reason
        ? await again(context, reason)
        : doorwayUnavailable(context.recoveryPath);
    }

    if (data.user?.id !== person.id) {
      return doorwayUnavailable(context.recoveryPath);
    }

    return await finish(
      context,
      browser,
      held,
      { id: person.id, email: person.email },
      password,
      credential,
      confirmed,
      async (response) => response,
    );
  }

  async function finishOpened(
    context: DoorwayContext,
    browser: Supabase,
    visitor: string | null,
    recipientUserId: string,
    password: string,
  ): Promise<Response> {
    const held = () =>
      finishHeld(context, browser, recipientUserId, password, null, true);

    if (!spec.resumesOpened) {
      return await held();
    }

    const { data: read, error: readError } = await browser.auth.getUser();

    if (readError && providerUnavailable(readError)) {
      return doorwayUnavailable(context.recoveryPath);
    }

    if (read.user?.id === recipientUserId) {
      return await held();
    }

    const login = await confirmedLoginAddress(recipientUserId);

    const client = visitorClient(visitor);

    if (login === "unavailable" || !client) {
      return doorwayUnavailable(context.recoveryPath);
    }

    const { email } = login;

    if (email === null) {
      return refused(context);
    }

    const { data, error } = await client.auth.signInWithPassword({
      email,
      password,
    });

    if (error) {
      return providerUnavailable(error)
        ? doorwayUnavailable(context.recoveryPath)
        : await again(context, "Enter the password you chose a moment ago.");
    }

    if (data.user.id !== recipientUserId) {
      await endVerifiedSession(client, spec.kind);

      return refused(context);
    }

    return await finish(
      context,
      browser,
      { client, end: () => endVerifiedSession(client, spec.kind) },
      { id: recipientUserId, email },
      password,
      null,
      true,
      async (response) => response,
    );
  }

  async function act(context: DoorwayContext, form: URLSearchParams) {
    if (form.get("step") !== "password") {
      return refused(context);
    }

    const password = readPassword(form.get("password"));

    if (!password) {
      return await again(context, "Enter a new password.", 400);
    }

    if (password.length < PASSWORD_MIN_LENGTH) {
      return await again(
        context,
        `Use at least ${PASSWORD_MIN_LENGTH} characters.`,
        400,
      );
    }

    const key = landingKey(context);
    const opening = await openProtectedLanding(key, spec.kind);

    if (opening.status === "refused") {
      return refused(context);
    }

    const visitor = visitorAddress(context.request);
    const keySet = keySetWatch(visitorForwardingFetch(visitor));
    const browser = await createClient(null, { fetch: keySet.fetch });

    if (opening.status === "open") {
      return await finishOpened(
        context,
        browser,
        visitor,
        opening.recipientUserId,
        password,
      );
    }

    let credential: string;
    let tokens: Tokens;
    let restash: (() => Promise<boolean>) | null = null;

    if (opening.status === "session") {
      const stashed = openWithLanding(
        opening.sealed,
        context.landingId,
        stashLinkOf(context, spec.kind),
      );

      const read = stashed ? parseStash(stashed) : null;

      if (!read) {
        return refused(context);
      }

      credential = read.credential;
      tokens = read;
    } else {
      const opened = openWithLanding(
        opening.sealed,
        context.landingId,
        linkOf(context, spec.kind),
      );

      if (!opened) {
        return refused(context);
      }

      credential = opened;

      if (spec.checkHeldRecovery) {
        const held = await heldRecoverySession(
          browser,
          keySet,
          opening.recipientUserId,
        );

        if (held === "unavailable") {
          return doorwayUnavailable(context.recoveryPath);
        }

        if (held === "held") {
          return await finishHeld(
            context,
            browser,
            opening.recipientUserId,
            password,
            credential,
            false,
          );
        }
      }

      const earlier = spec.replaceEarlierPassword
        ? await replaceUnconfirmedPassword(opening.recipientUserId)
        : "confirmed";

      if (earlier === "unavailable") {
        return doorwayUnavailable(context.recoveryPath);
      }

      const tokenHash = await spec.tokenOf(
        credential,
        visitor,
        earlier === "confirmed" ? null : earlier.email,
      );

      if (tokenHash === "unavailable") {
        return doorwayUnavailable(context.recoveryPath);
      }

      if (!tokenHash) {
        return refused(context);
      }

      const redeemed = await redeemProviderToken(
        spec.tokenKind,
        tokenHash,
        visitor,
      );

      if (redeemed === "refused") {
        return refused(context);
      }

      if (redeemed === "unavailable") {
        return doorwayUnavailable(context.recoveryPath);
      }

      if (redeemed.userId !== opening.recipientUserId) {
        return refused(context);
      }

      const verifiedTokens = {
        access_token: redeemed.accessToken,
        refresh_token: redeemed.refreshToken,
      };

      tokens = verifiedTokens;
      const recipientUserId = opening.recipientUserId;

      const stash = () =>
        stashSession(
          context,
          spec.kind,
          recipientUserId,
          verifiedTokens,
          credential,
        );

      const stashed = await stash();

      if (stashed === false) {
        return refused(context);
      }

      if (stashed === "unavailable") {
        restash = async () => {
          const retried = await stash();

          if (retried !== "unavailable") {
            restash = null;
          }

          return retried === true;
        };
      }
    }

    const retryable = async (response: Response) => {
      if (restash) {
        await restash();
      }

      return response;
    };

    const verified = visitorClient(visitor);

    if (!verified) {
      return doorwayUnavailable(context.recoveryPath);
    }

    const session: Session = {
      client: verified,
      end: () => endVerifiedSession(verified, spec.kind),
    };

    const { error: setError } = await verified.auth.setSession(tokens);

    if (setError) {
      return await retryable(doorwayUnavailable(context.recoveryPath));
    }

    const { data: read, error: readError } = await verified.auth.getUser();

    if (readError && providerUnavailable(readError)) {
      return await retryable(doorwayUnavailable(context.recoveryPath));
    }

    const person = read.user;

    if (!person || person.id !== opening.recipientUserId || !person.email) {
      await session.end();

      return refused(context);
    }

    if (spec.replaceEarlierPassword) {
      const { error } = await verified.auth.updateUser({
        password: unkeptPassword(),
      });

      if (error) {
        return await retryable(doorwayUnavailable(context.recoveryPath));
      }
    }

    const { data, error } = await verified.auth.updateUser({ password });

    if (error) {
      const reason = refusalOfSave(error);

      return await retryable(
        reason
          ? await again(context, reason)
          : doorwayUnavailable(context.recoveryPath),
      );
    }

    if (data.user?.id !== person.id) {
      return await retryable(doorwayUnavailable(context.recoveryPath));
    }

    return await finish(
      context,
      browser,
      session,
      { id: person.id, email: person.email },
      password,
      credential,
      false,
      retryable,
    );
  }

  return { kind: spec.kind, landing: landingView, act };
}
