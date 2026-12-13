export const CHALLENGE_VERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export const CHALLENGE_TIMEOUT_MS = 5000;

const MAX_TOKEN_LENGTH = 2048;

export const CHALLENGE_TESTING_SECRET = "1x0000000000000000000000000000000AA";

const ASCII_EDGES = /^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/g;

const HOST_AND_PORT = /^(\[[^\]]*\]|[^:[\]]*)(?::\d{1,5})?$/;

export function normalizeRequestHost(
  raw: string | null | undefined,
): string | null {
  if (typeof raw !== "string") {
    return null;
  }

  const trimmed = raw.replaceAll(ASCII_EDGES, "");

  if (!trimmed || /\s/.test(trimmed)) {
    return null;
  }

  const match = HOST_AND_PORT.exec(trimmed);

  if (!match) {
    return null;
  }

  const name = match[1]!.endsWith(".") ? match[1]!.slice(0, -1) : match[1]!;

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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const SERVER_SIDE_CODES: ReadonlySet<unknown> = new Set([
  "internal-error",
  "invalid-input-secret",
  "missing-input-secret",
]);

function hostAccepted(
  verdict: Record<string, unknown>,
  expectedHost: string,
  secret: string,
  allowTestingSecret: boolean,
): boolean {
  if (
    allowTestingSecret &&
    secret === CHALLENGE_TESTING_SECRET &&
    isRecord(verdict.metadata) &&
    verdict.metadata.result_with_testing_key === true
  ) {
    return true;
  }

  const named =
    typeof verdict.hostname === "string"
      ? normalizeRequestHost(verdict.hostname)
      : null;

  return named !== null && named === expectedHost;
}

export async function verifyGuestChallenge(
  input: VerifyChallengeInput,
): Promise<ChallengeVerdict> {
  const secret = input.secret?.trim();

  if (!secret) {
    return UNAVAILABLE;
  }

  const token = typeof input.token === "string" ? input.token.trim() : "";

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

    let verdict: unknown;

    try {
      verdict = await response.json();
    } catch {
      return UNAVAILABLE;
    }

    if (isRecord(verdict) && verdict.success === true) {
      return hostAccepted(
        verdict,
        expectedHost,
        secret,
        input.allowTestingSecret === true,
      )
        ? { ok: true }
        : { ok: false, reason: "invalid" };
    }

    const codes =
      isRecord(verdict) && Array.isArray(verdict["error-codes"])
        ? verdict["error-codes"]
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
