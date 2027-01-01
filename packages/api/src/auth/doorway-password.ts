import { CLIPBOARD_RESET_COOKIE } from "@asym/auth/clipboard-reset";
import { loginMailbox, providerAddressOf } from "@asym/auth/login-mailbox";
import type { MailAddress, ProviderAddress } from "@asym/auth/login-mailbox";
import {
  keySetWatch,
  readRecoveryWindow,
} from "@asym/auth/password-recovery-session";
import type { KeySetWatch } from "@asym/auth/password-recovery-session";
import {
  accountTenantIdOf,
  readAccountTenantState,
} from "@asym/auth/request-headers";
import { appBasePath } from "@asym/database/app-base-path";
import { sessionCookieClears } from "@asym/database/session-cookie";
import { createAnonymousClient } from "@asym/database/supabase/anonymous";
import {
  createClient,
  requestSessionCookiePolicy,
} from "@asym/database/supabase/server";
import { cookies } from "next/headers";

import {
  confirmedLoginAddress,
  redeemProviderToken,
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
import {
  prepareSessionStash,
  readStash,
  resumeConfirmation,
} from "./doorway-session";
import type { Tokens } from "./doorway-session";
import { mailboxKey } from "./issuance-keys";
import type { LandingToken } from "./landing-token";
import { landingDigest, openWithLanding } from "./link-seal";
import type { LinkContext } from "./link-seal";
import { reserveLogin, saveLimit } from "./login-reservation";
import type { LoginReservation, SaveLimit } from "./login-reservation";
import { PASSWORD_MIN_LENGTH } from "./password";
import {
  providerUnavailable,
  readPassword,
  visitorAddress,
} from "./sign-in-answers";
import {
  advanceLoginLinkEpoch,
  confirmProtectedLanding,
  consumeProtectedLanding,
  openProtectedLanding,
  resetUnconfirmedLogin,
} from "../identity/protected-links";
import type { LandingKey, LandingOpening } from "../identity/protected-links";
import { clearSignInAccount } from "../identity/sign-in-limits";

export type Supabase = Awaited<ReturnType<typeof createClient>>;

export type VerifiedClient = NonNullable<
  ReturnType<typeof createAnonymousClient>
>;

export interface LandedPerson {
  id: string;
  mailbox: MailAddress;
  loginAddress: ProviderAddress;
}

interface Landed {
  path: string;
  cookies: string[];
}

export interface PasswordLanding<Kind extends string = string> {
  kind: Kind;
  tokenKind: ProviderTokenKind;
  title: string;
  message: (context: DoorwayContext) => string | Promise<string | null>;
  button: string;
  passwordLabel?: string;
  missingPassword?: string;
  wrongPassword?: string;
  checkHeldRecovery?: boolean;
  replaceEarlierPassword?: boolean;
  tokenOf: (
    credential: string,
    visitor: string | null,
    replacedFor: string | null,
  ) => LandingToken | Promise<LandingToken>;
  afterSave?: (
    context: DoorwayContext,
    client: VerifiedClient,
    person: LandedPerson,
    credential: string | null,
  ) => Promise<Response | Landed | "retry-claim" | null>;
  home?: (surface: string) => string;
}

export function landingKey(context: DoorwayContext): LandingKey {
  const key: LandingKey = {
    selector: context.selector,
    surface: context.surface,
    landingDigest: landingDigest(context.landingId),
    nameGeneration: context.nameGeneration,
  };

  if (context.resumingConfirmation) {
    key.resumingConfirmation = true;
  }

  return key;
}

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

type Session = {
  client: VerifiedClient;
  end: () => Promise<void>;
};

const ATTEMPTS = 3;
const SHOW_STEP = "show";

const STILL_FINISHING =
  "We’re still finishing your account. Try again in a moment.";

export function signInPath(): string {
  return `${appBasePath()}/login`;
}

export const signInLink = () => ({ href: signInPath(), label: "Sign in" });

type LandingOpened = Exclude<LandingOpening, { status: "refused" | "busy" }>;

const awaitsConfirmation = (opening: LandingOpened) =>
  opening.status === "sealed" && opening.awaitsConfirmation;

const savedView = (): DoorwayView => ({
  title: "Your password is saved",
  message: "We couldn’t sign you in just now. Sign in with your new password.",
  link: signInLink(),
});

export async function endVerifiedSession(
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

export const visitorClient = (visitor: string | null) =>
  createAnonymousClient({ fetch: visitorForwardingFetch(visitor) });

export async function endOtherSessions(
  client: Supabase,
  kind: string,
): Promise<boolean> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    try {
      const current = await client.auth.getSession();
      const token = current.data.session?.access_token;

      if (current.error || !token) {
        continue;
      }

      const { error } = await client.auth.admin.signOut(token, "others");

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

async function landedPerson(
  client: Pick<Supabase, "rpc">,
  user: { id: string; email?: string } | null,
  recipientUserId: string,
): Promise<LandedPerson | null | "unavailable"> {
  const loginAddress = user ? providerAddressOf(user) : null;

  if (!user || user.id !== recipientUserId || !loginAddress) {
    return null;
  }

  try {
    const mailbox = await loginMailbox(client, user);

    return mailbox === null ? null : { id: user.id, mailbox, loginAddress };
  } catch {
    return "unavailable";
  }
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

async function savePassword(
  client: Supabase,
  password: string,
  userId: string,
  login: LoginReservation | null,
  limit: SaveLimit,
) {
  const write = async () => await client.auth.updateUser({ password });

  if (!login) {
    return await write();
  }

  if (!(await login.keep())) {
    return "lost";
  }

  login.saveStarted();
  const answer = await limit.run(write).catch(() => null);

  if (!answer) {
    return "unavailable";
  }

  const known = answer.error
    ? !providerUnavailable(answer.error)
    : answer.data.user.id === userId;

  if (known) {
    login.saveAnswered();
  }

  return answer;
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

export function passwordLandingProducer<Kind extends string>(
  spec: PasswordLanding<Kind>,
): DoorwayProducer<Kind> & {
  stillFinishing: (context: DoorwayContext) => Promise<Response>;
} {
  const home = spec.home ?? defaultHome;

  async function landingView(
    context: DoorwayContext,
    error?: string,
  ): Promise<DoorwayView> {
    const message = await spec.message(context);

    if (message === null) {
      return {
        title: "We can’t show this page right now",
        message: "Your link still works. Try again in a moment.",
        form: {
          action: context.path,
          csrf: context.csrf,
          step: SHOW_STEP,
          button: "Try again",
          error,
        },
      };
    }

    return {
      title: spec.title,
      message,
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

  const savedRetry = (context: DoorwayContext) =>
    again(
      context,
      "Your password was saved. Try again with the same password in a moment.",
      503,
    );

  const retrySave = (context: DoorwayContext) =>
    again(
      context,
      "We couldn’t finish just now. Try again with the same password in a moment.",
      503,
    );

  const stillFinishing = (context: DoorwayContext) =>
    again(context, STILL_FINISHING, 409);

  async function show(context: DoorwayContext): Promise<Response> {
    const view = await landingView(context);

    return doorwayResponse(view, {
      status: view.form?.step === SHOW_STEP ? 503 : 200,
    });
  }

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
      return await settle(await savedRetry(context));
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

    if (landed === "retry-claim") {
      if (open) {
        await session.end();
      }

      const retry = await savedRetry(context);

      return open ? retry : await settle(retry);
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
      await clearSignInAccount(
        mailboxKey(
          accountTenantIdOf(readAccountTenantState(context.request.headers)),
          person.mailbox,
        ),
      );
    } catch {
      console.error("[auth] sign_in_clear_failed");
    }

    await session.end();
    let signedIn = false;

    try {
      const { error } = await browser.auth.signInWithPassword({
        email: person.loginAddress,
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

    const person = await landedPerson(browser, read.user, recipientUserId);

    if (person === "unavailable") {
      return doorwayUnavailable(context.recoveryPath);
    }

    if (!person) {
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
      person,
      password,
      credential,
      confirmed,
      async (response) => response,
    );
  }

  async function verifyChosen(
    context: DoorwayContext,
    visitor: string | null,
    { id: recipientUserId, email }: { id: string; email: string },
    password: string,
  ): Promise<{ client: VerifiedClient; person: LandedPerson } | Response> {
    const client = visitorClient(visitor);

    if (!client) {
      return await savedRetry(context);
    }

    const { data, error } = await client.auth.signInWithPassword({
      email,
      password,
    });

    if (error) {
      return providerUnavailable(error)
        ? await savedRetry(context)
        : await again(
            context,
            spec.wrongPassword ?? "Enter the password you chose a moment ago.",
          );
    }

    if (data.user.id !== recipientUserId) {
      await endVerifiedSession(client, spec.kind);

      return refused(context);
    }

    const person = await landedPerson(client, data.user, recipientUserId);

    if (person === null || person === "unavailable") {
      await endVerifiedSession(client, spec.kind);

      return doorwayUnavailable(context.recoveryPath);
    }

    return { client, person };
  }

  async function finishOpened(
    context: DoorwayContext,
    browser: Supabase,
    visitor: string | null,
    recipientUserId: string,
    password: string,
  ): Promise<Response> {
    if (!spec.replaceEarlierPassword) {
      return await finishHeld(
        context,
        browser,
        recipientUserId,
        password,
        null,
        true,
      );
    }

    const login = await confirmedLoginAddress(recipientUserId);

    if (login === "unavailable") {
      return await savedRetry(context);
    }

    const { email } = login;

    if (email === null) {
      return refused(context);
    }

    const checked = await verifyChosen(
      context,
      visitor,
      { id: recipientUserId, email },
      password,
    );

    if (checked instanceof Response) {
      return checked;
    }

    const { client, person } = checked;

    return await finish(
      context,
      browser,
      { client, end: () => endVerifiedSession(client, spec.kind) },
      person,
      password,
      null,
      true,
      async (response) => {
        await endVerifiedSession(client, spec.kind);

        return response;
      },
    );
  }

  async function save(
    context: DoorwayContext,
    password: string,
    opening: LandingOpened,
    login: LoginReservation | null,
  ): Promise<Response> {
    const visitor = visitorAddress(context.request);
    const limit = saveLimit(visitorForwardingFetch(visitor));
    const keySet = keySetWatch(limit.fetch);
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
    const link = stashLinkOf(context, spec.kind);

    if (opening.status === "session") {
      const read = readStash(opening.sealed, context.landingId, link);

      if (!read || login?.passwordChosen === null) {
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

      if (opening.status === "retry") {
        if (!spec.replaceEarlierPassword || login?.passwordChosen !== false) {
          return refused(context);
        }

        if (!(await login.keep())) {
          return await stillFinishing(context);
        }

        const resumed = await resumeConfirmation(
          opening.recipientUserId,
          visitor,
        );

        if (resumed === "unavailable" || resumed === "busy") {
          return await retrySave(context);
        }

        if (
          resumed === "refused" ||
          resumed.userId !== opening.recipientUserId
        ) {
          return refused(context);
        }

        tokens = {
          access_token: resumed.accessToken,
          refresh_token: resumed.refreshToken,
        };
      } else {
        let waitingAddress: string | null = null;

        if (login) {
          const reset = await resetUnconfirmedLogin(opening.recipientUserId);

          if (reset.state === "unknown") {
            return refused(context);
          }

          if (!(await login.keep())) {
            return await stillFinishing(context);
          }

          waitingAddress = reset.state === "waiting" ? reset.email : null;
        }

        const token = await spec.tokenOf(credential, visitor, waitingAddress);

        if (token.status === "unavailable") {
          return doorwayUnavailable(context.recoveryPath);
        }

        if (token.status === "refused") {
          return refused(context);
        }

        if (login && !(await login.keep())) {
          return await stillFinishing(context);
        }

        if (login && waitingAddress) {
          try {
            if (!(await login.beginConfirmation(landingKey(context)))) {
              return await stillFinishing(context);
            }
          } catch {
            return await retrySave(context);
          }
        }

        const redeemed = await redeemProviderToken(
          spec.tokenKind,
          token.tokenHash,
          visitor,
        );

        if (redeemed === "refused") {
          return refused(context);
        }

        if (redeemed === "unavailable" || redeemed === "busy") {
          return login && waitingAddress
            ? await retrySave(context)
            : doorwayUnavailable(context.recoveryPath);
        }

        if (redeemed.userId !== opening.recipientUserId) {
          return refused(context);
        }

        tokens = {
          access_token: redeemed.accessToken,
          refresh_token: redeemed.refreshToken,
        };
      }
    }

    const stash =
      opening.status === "session"
        ? null
        : prepareSessionStash({
            key: landingKey(context),
            landingId: context.landingId,
            link,
            kind: spec.kind,
            recipientUserId: opening.recipientUserId,
            tokens,
            credential,
          });

    let stashed = stash ? await stash() : true;

    if (login && stash && stashed === "unavailable") {
      stashed = await stash();

      if (stashed === "unavailable") {
        return await retrySave(context);
      }
    }

    if (stashed === false) {
      return refused(context);
    }

    const retryable = async (response: Response) => {
      if (stashed === "unavailable") {
        await stash?.();
      }

      return response;
    };

    const verified = createAnonymousClient({ fetch: limit.fetch });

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

    const person = await landedPerson(
      verified,
      read.user,
      opening.recipientUserId,
    );

    if (person === "unavailable") {
      return await retryable(doorwayUnavailable(context.recoveryPath));
    }

    if (!person) {
      await session.end();

      return refused(context);
    }

    if (opening.status === "session" && login?.passwordChosen) {
      const chosen = await verifyChosen(
        context,
        visitor,
        { id: person.id, email: person.loginAddress },
        password,
      );

      if (chosen instanceof Response) {
        return chosen;
      }

      await endVerifiedSession(chosen.client, spec.kind);

      return await finish(
        context,
        browser,
        session,
        person,
        password,
        credential,
        false,
        retryable,
      );
    }

    const saved = await savePassword(
      verified,
      password,
      person.id,
      login,
      limit,
    );

    if (saved === "unavailable") {
      return await retrySave(context);
    }

    if (saved === "lost") {
      return await retryable(await stillFinishing(context));
    }

    const { data, error } = saved;
    const alreadySaved = login !== null && error?.code === "same_password";

    if (error && !alreadySaved) {
      const reason = refusalOfSave(error);

      if (reason) {
        return await retryable(await again(context, reason));
      }
    }

    if (!alreadySaved && (error || data.user?.id !== person.id)) {
      return await retryable(
        login
          ? await retrySave(context)
          : doorwayUnavailable(context.recoveryPath),
      );
    }

    return await finish(
      context,
      browser,
      session,
      person,
      password,
      credential,
      false,
      retryable,
    );
  }

  async function saveReserved(
    context: DoorwayContext,
    password: string,
    seen: LandingOpened,
  ): Promise<Response> {
    const login = await reserveLogin(seen.recipientUserId);

    if (!login) {
      return await stillFinishing(context);
    }

    try {
      const opening = await openProtectedLanding(
        landingKey(context),
        spec.kind,
      );

      if (opening.status === "busy") {
        return await stillFinishing(context);
      }

      if (opening.status === "refused") {
        return refused(context);
      }

      if (
        awaitsConfirmation(seen) &&
        opening.status === "sealed" &&
        !opening.awaitsConfirmation
      ) {
        return await stillFinishing(context);
      }

      return await save(context, password, opening, login);
    } finally {
      await login.release();
    }
  }

  async function act(context: DoorwayContext, form: URLSearchParams) {
    if (form.get("step") === SHOW_STEP) {
      return await show(context);
    }

    if (form.get("step") !== "password") {
      return refused(context);
    }

    const password = readPassword(form.get("password"));

    if (!password) {
      return await again(
        context,
        spec.missingPassword ?? "Enter a new password.",
        400,
      );
    }

    if (password.length < PASSWORD_MIN_LENGTH) {
      return await again(
        context,
        `Use at least ${PASSWORD_MIN_LENGTH} characters.`,
        400,
      );
    }

    const opening = await openProtectedLanding(landingKey(context), spec.kind);

    if (opening.status === "busy") {
      return await stillFinishing(context);
    }

    if (opening.status === "refused") {
      return refused(context);
    }

    return spec.replaceEarlierPassword
      ? await saveReserved(context, password, opening)
      : await save(context, password, opening, null);
  }

  return { kind: spec.kind, landing: landingView, stillFinishing, act };
}
