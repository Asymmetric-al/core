import { vi } from "vitest";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Next config reloads the developer's dotenv files at import and can restore credentials the unit setup removed.
vi.mock("@next/env", () => ({
  default: { loadEnvConfig: vi.fn(), resetEnv: vi.fn() },
}));
