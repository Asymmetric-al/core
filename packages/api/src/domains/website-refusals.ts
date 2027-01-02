export type RefusalProbeAnswer =
  | {
      kind: "answered";
      status: number;
      cacheControl: string | null;
      setCookieCount: number;
      location: string | null;
    }
  | { kind: "failed"; reason: string }
  | { kind: "lookup_outage" };

export const REFUSAL_PROBES = [
  { method: "GET", path: "/login" },
  { method: "GET", path: "/auth/callback" },
  { method: "POST", path: "/api/auth/sign-in" },
  { method: "GET", path: "/donor-dashboard" },
] as const;

export function isRefused(answer: RefusalProbeAnswer): boolean {
  return (
    answer.kind === "answered" &&
    answer.status === 404 &&
    answer.location === null &&
    answer.setCookieCount === 0 &&
    (answer.cacheControl ?? "")
      .toLowerCase()
      .split(",")
      .some((directive) => directive.trim() === "no-store")
  );
}
