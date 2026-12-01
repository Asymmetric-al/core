import { isProtectedDeployment } from "./target-env";

const TURNSTILE_TESTING_KEY = /^[1-3]x0{20,}[A-Z]{2}$/;

const TURNSTILE_KEY_NAMES = [
  "TURNSTILE_SECRET_KEY",
  "NEXT_PUBLIC_TURNSTILE_SITE_KEY",
] as const;

export function isTurnstileTestingKey(
  value: string | null | undefined,
): boolean {
  return typeof value === "string" && TURNSTILE_TESTING_KEY.test(value.trim());
}

export function turnstileTestingKeyProblem(
  env: Record<string, string | null | undefined>,
): string | null {
  if (!isProtectedDeployment(env)) return null;
  const named = TURNSTILE_KEY_NAMES.filter((name) =>
    isTurnstileTestingKey(env[name]),
  );
  return named.length === 0
    ? null
    : `${named.join(" and ")} must not be a published Turnstile testing key in protected deployments.`;
}
