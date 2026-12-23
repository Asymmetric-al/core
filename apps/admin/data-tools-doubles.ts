import { isE2EAuthBypassEnabled } from "../../packages/auth/e2e-auth";

const BINDINGS = "@/features/data-tools/bindings";
const DOUBLE = "../../tests/e2e/fixtures/data-tools-bindings.tsx";

export function dataToolsDoubles(): Record<string, string> {
  const developing =
    !process.env.VERCEL &&
    !process.env.VERCEL_ENV &&
    process.env.NODE_ENV === "development" &&
    process.env.NEXT_PHASE !== "phase-production-build";

  return developing && isE2EAuthBypassEnabled() ? { [BINDINGS]: DOUBLE } : {};
}
