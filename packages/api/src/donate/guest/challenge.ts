import { z } from "zod";

export const CHALLENGE_VERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export const CHALLENGE_TIMEOUT_MS = 5000;

const MAX_TOKEN_LENGTH = 2048;

export const CHALLENGE_TESTING_SECRET = "1x0000000000000000000000000000000AA";

const ASCII_EDGES = /^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/g;

const HOST_AND_PORT = /^(\[[^\]]*\]|[^:[\]]*)(?::\d{1,5})?$/;

const turnstileVerdictSchema = z.object({
  success: z.boolean().optional(),
  hostname: z.string().optional(),
  metadata: z
    .object({ result_with_testing_key: z.boolean().optional() })
    .optional(),
  "error-codes": z.array(z.json()).optional(),
});

type TurnstileVerdict = z.infer<typeof turnstileVerdictSchema>;

export function normalizeRequestHost(
  raw: string | null | undefined,
): string | null {
  const parsedRaw = z.string().safeParse(raw);

  if (!parsedRaw.success) {
    return null;
  }

  const trimmed = parsedRaw.data.replaceAll(ASCII_EDGES, "");

  if (!trimmed || /\s/.test(trimmed)) {
    return null;
  }

  const match = HOST_AND_PORT.exec(trimmed);
  const hostPart = match?.[1];

  if (!hostPart) {
    return null;
  }

  const name = hostPart.endsWith(".") ? hostPart.slice(0, -1) : hostPart;

  return name ? name.toLowerCase() : null;
}

export type ChallengeVerdict =
  | { ok: true }
  | { ok: false; reason: "missing" | "invalid" | "unavailable" };

export type VerifyChallengeInput = {
  token: string | null | undefined;
  remoteIp: string;
  secret: string | undefined;
  expectedHost: string | null;
  allowTestingSecret?: boolean;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
};

const UNAVAILABLE: ChallengeVerdict = { ok: false, reason: "unavailable" };

const SERVER_SIDE_CODES: ReadonlySet<unknown> = new Set([
  "internal-error",
  "invalid-input-secret",
  "missing-input-secret",
]);

function hostAccepted(
  verdict: TurnstileVerdict,
  expectedHost: string,
  secret: string,
  allowTestingSecret: boolean,
): boolean {
  if (
    allowTestingSecret &&
    secret === CHALLENGE_TESTING_SECRET &&
    verdict.metadata?.result_with_testing_key === true
  ) {
    return true;
  }

  const named =
    verdict.hostname === undefined
      ? null
      : normalizeRequestHost(verdict.hostname);

  return named !== null && named === expectedHost;
}

export async function verifyGuestChallenge(
  input: VerifyChallengeInput,
): Promise<ChallengeVerdict> {
  const secret = input.secret?.trim();

  if (!secret) {
    return UNAVAILABLE;
  }

  const parsedToken = z.string().safeParse(input.token);
  const token = parsedToken.success ? parsedToken.data.trim() : "";

  if (!token) {
    return { ok: false, reason: "missing" };
  }

  if (token.length > MAX_TOKEN_LENGTH) {
    return { ok: false, reason: "invalid" };
  }

  const expectedHost = normalizeRequestHost(input.expectedHost);

  if (expectedHost === null) {
    return { ok: false, reason: "invalid" };
  }

  const controller = new AbortController();

  const timer = setTimeout(
    () => controller.abort(),
    input.timeoutMs ?? CHALLENGE_TIMEOUT_MS,
  );

  try {
    const response = await (input.fetchImpl ?? fetch)(CHALLENGE_VERIFY_URL, {
      method: "POST",
      body: new URLSearchParams({
        secret,
        response: token,
        remoteip: input.remoteIp,
      }),
      signal: controller.signal,
    });

    if (response.status !== 200) {
      return UNAVAILABLE;
    }

    let rawVerdict: unknown;

    try {
      rawVerdict = await response.json();
    } catch {
      return UNAVAILABLE;
    }

    const parsedVerdict = turnstileVerdictSchema.safeParse(rawVerdict);

    if (parsedVerdict.success && parsedVerdict.data.success === true) {
      return hostAccepted(
        parsedVerdict.data,
        expectedHost,
        secret,
        input.allowTestingSecret === true,
      )
        ? { ok: true }
        : { ok: false, reason: "invalid" };
    }

    const codes = parsedVerdict.success
      ? (parsedVerdict.data["error-codes"] ?? [])
      : [];

    return codes.some((code) => SERVER_SIDE_CODES.has(code))
      ? UNAVAILABLE
      : { ok: false, reason: "invalid" };
  } catch {
    return UNAVAILABLE;
  } finally {
    clearTimeout(timer);
  }
}
