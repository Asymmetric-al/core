import { getSupabasePublicConfig } from "@asym/database/supabase/config";
import { z } from "zod";

import { unkeptPassword } from "./unkept-password";

export type ProviderTokenKind = "recovery" | "signup";

const TIMEOUT_MS = 8000;

function secretKey(): string | null {
  return process.env.SUPABASE_SECRET_KEY?.trim() || null;
}

function authBase(): string | null {
  const url = getSupabasePublicConfig().url;

  return url ? `${url.replace(/\/+$/, "")}/auth/v1` : null;
}

export function isAuthLinkKeyConfigured(): boolean {
  return secretKey() !== null && authBase() !== null;
}

const jsonValueSchema = z.json();

type JsonValue = z.output<typeof jsonValueSchema>;

async function callProvider(
  path: string,
  body: Record<string, JsonValue> | null,
  visitor: string | null,
  method: "GET" | "POST" | "PUT" = "POST",
): Promise<{ status: number; json: JsonValue } | null> {
  const key = secretKey();
  const base = authBase();

  if (!key || !base) {
    return null;
  }

  const headers = new Headers({
    apikey: key,
    authorization: `Bearer ${key}`,
  });

  if (visitor) {
    headers.set("sb-forwarded-for", visitor);
  }

  const init: RequestInit = { method, headers, cache: "no-store" };

  if (body) {
    headers.set("content-type", "application/json");
    init.body = JSON.stringify(body);
  }

  try {
    const response = await fetch(`${base}${path}`, {
      ...init,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    let json: JsonValue = null;

    try {
      const parsed = jsonValueSchema.safeParse(await response.json());
      json = parsed.success ? parsed.data : null;
    } catch {
      json = null;
    }

    return { status: response.status, json };
  } catch {
    return null;
  }
}

const refusedByProvider = (status: number) =>
  status >= 400 && status < 500 && status !== 401 && status !== 429;

const generatedLinkSchema = z.object({
  id: z.string().min(1),
  email: z.string().min(1),
  hashed_token: z.string().min(1).optional(),
  properties: z
    .object({ hashed_token: z.string().min(1).optional() })
    .optional(),
});

const verifiedSessionSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  user: z.object({ id: z.string().min(1) }),
});

export async function generateProviderToken(
  kind: ProviderTokenKind,
  email: string,
  visitor: string | null,
): Promise<
  { userId: string; email: string; tokenHash: string } | null | "unavailable"
> {
  const answer = await callProvider(
    "/admin/generate_link",
    kind === "signup"
      ? { type: kind, email, password: unkeptPassword() }
      : { type: kind, email },
    visitor,
  );

  if (!answer) {
    return "unavailable";
  }

  if (refusedByProvider(answer.status)) {
    return null;
  }

  if (answer.status !== 200) {
    return "unavailable";
  }

  const link = generatedLinkSchema.safeParse(answer.json);

  if (!link.success) {
    return "unavailable";
  }

  const tokenHash =
    link.data.hashed_token ?? link.data.properties?.hashed_token ?? null;

  if (!tokenHash) {
    return "unavailable";
  }

  return { userId: link.data.id, email: link.data.email, tokenHash };
}

export async function redeemProviderToken(
  kind: ProviderTokenKind,
  tokenHash: string,
  visitor: string | null,
): Promise<
  | { accessToken: string; refreshToken: string; userId: string }
  | "refused"
  | "unavailable"
> {
  const answer = await callProvider(
    "/verify",
    { type: kind, token_hash: tokenHash },
    visitor,
  );

  if (!answer) {
    return "unavailable";
  }

  if (refusedByProvider(answer.status)) {
    return "refused";
  }

  if (answer.status !== 200) {
    return "unavailable";
  }

  const session = verifiedSessionSchema.safeParse(answer.json);

  if (!session.success) {
    return "unavailable";
  }

  return {
    accessToken: session.data.access_token,
    refreshToken: session.data.refresh_token,
    userId: session.data.user.id,
  };
}

const LOGIN_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const changedLoginSchema = z.object({
  id: z.string().min(1),
  email: z.string().min(1),
});

const refusalCodeSchema = z.object({ error_code: z.string() });

export type LoginAddressChange =
  | "changed"
  | "taken"
  | "refused"
  | "unavailable";

export async function setLoginAddress(
  userId: string,
  email: string,
): Promise<LoginAddressChange> {
  if (!LOGIN_ID.test(userId)) {
    return "refused";
  }

  const answer = await callProvider(
    `/admin/users/${userId}`,
    { email, email_confirm: true },
    null,
    "PUT",
  );

  if (!answer) {
    return "unavailable";
  }

  if (
    answer.status === 422 &&
    refusalCodeSchema.safeParse(answer.json).data?.error_code === "email_exists"
  ) {
    return "taken";
  }

  if (refusedByProvider(answer.status)) {
    return "refused";
  }

  if (answer.status !== 200) {
    return "unavailable";
  }

  const login = changedLoginSchema.safeParse(answer.json);

  return login.success &&
    login.data.id === userId &&
    login.data.email.toLowerCase() === email.toLowerCase()
    ? "changed"
    : "unavailable";
}

const loginConfirmationSchema = z.object({
  id: z.string(),
  email: z.string().min(1).optional(),
  email_confirmed_at: z.string().min(1).nullish(),
});

async function readLogin(
  userId: string,
): Promise<z.infer<typeof loginConfirmationSchema> | "unavailable"> {
  if (!LOGIN_ID.test(userId)) {
    return "unavailable";
  }

  const answer = await callProvider(
    `/admin/users/${userId}`,
    null,
    null,
    "GET",
  );

  if (answer?.status !== 200) {
    return "unavailable";
  }

  const login = loginConfirmationSchema.safeParse(answer.json);

  return login.success && login.data.id === userId ? login.data : "unavailable";
}

export async function loginAwaitsConfirmation(
  userId: string,
): Promise<boolean | "unavailable"> {
  const login = await readLogin(userId);

  return login === "unavailable" ? login : !login.email_confirmed_at;
}

export async function confirmedLoginAddress(
  userId: string,
): Promise<{ email: string | null } | "unavailable"> {
  const login = await readLogin(userId);

  if (login === "unavailable") {
    return login;
  }

  return { email: login.email_confirmed_at ? (login.email ?? null) : null };
}

export async function replaceUnconfirmedPassword(
  userId: string,
  keep: () => Promise<boolean>,
): Promise<{ email: string } | "confirmed" | "lost" | "unavailable"> {
  const waiting = await loginAwaitsConfirmation(userId);

  if (waiting === "unavailable") {
    return "unavailable";
  }

  if (!waiting) {
    return "confirmed";
  }

  if (!(await keep())) {
    return "lost";
  }

  const answer = await callProvider(
    `/admin/users/${userId}`,
    {
      password: unkeptPassword(),
      user_metadata: {
        first_name: null,
        last_name: null,
        full_name: null,
        display_name: null,
        name: null,
        avatar_url: null,
      },
    },
    null,
    "PUT",
  );

  if (answer?.status !== 200) {
    return "unavailable";
  }

  const login = loginConfirmationSchema.safeParse(answer.json);

  return login.success && login.data.id === userId && login.data.email
    ? { email: login.data.email }
    : "unavailable";
}

export function visitorForwardingFetch(
  visitor: string | null,
): typeof fetch | undefined {
  const key = secretKey();
  const base = authBase();

  if (!key || !base || !visitor) {
    return undefined;
  }

  const publicKey = getSupabasePublicConfig().key;

  return async (input: RequestInfo | URL, init?: RequestInit) => {
    let request: Request | null = null;
    let url: string;

    if (input instanceof Request) {
      request = input;
      url = input.url;
    } else if (input instanceof URL) {
      url = input.href;
    } else {
      url = input;
    }

    const target = new URL(url);
    const authUrl = new URL(base);
    const prefix = `${authUrl.pathname}/`;

    if (
      target.origin !== authUrl.origin ||
      !target.pathname.startsWith(prefix)
    ) {
      return await fetch(input, init);
    }

    const endpoint = target.pathname.slice(prefix.length);

    if (/^admin(?:\/|$)/i.test(endpoint)) {
      throw new Error("Visitor forwarding refuses provider administration.");
    }

    if (
      !/^(?:token|user|otp|verify|recover|factors(?:\/[a-z0-9-]+)*)$/i.test(
        endpoint,
      )
    ) {
      return await fetch(input, init);
    }

    const headers = new Headers(init?.headers ?? request?.headers);
    const authorization = headers.get("authorization");

    if (!authorization || authorization === `Bearer ${publicKey}`) {
      headers.set("authorization", `Bearer ${key}`);
    }

    headers.set("apikey", key);
    headers.set("sb-forwarded-for", visitor);

    return await fetch(request ? new Request(request, { headers }) : input, {
      ...init,
      redirect: "error",
      headers,
    });
  };
}
