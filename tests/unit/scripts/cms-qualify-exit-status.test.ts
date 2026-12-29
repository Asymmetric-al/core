import { afterEach, describe, expect, it, vi } from "vitest";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2671: Qualification creates and drops databases as a superuser. The stand-in accepts every statement so the run reaches its first check without a server.
vi.mock("pg", () => {
  class Client {
    async connect() {}
    async query() {
      return { rows: [] };
    }
    async end() {}
  }

  return { default: { Client }, Client };
});

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("cms:qualify's exit status, which CI takes as evidence that the pooling check ran (FR-66a)", () => {
  it("fails when the migration replay fails on a port that refuses connections, so no later check ran", async () => {
    vi.stubEnv(
      "PAYLOAD_QUALIFICATION_ADMIN_URL",
      "postgresql://postgres:postgres@127.0.0.1:1/postgres",
    );

    const { main } =
      await import("../../../scripts/cms/qualify-payload-pin.mjs");

    const written = vi.spyOn(process.stdout, "write").mockReturnValue(true);

    await main(["--database=r4_never_created", "--transaction-pooler"]);

    expect(written.mock.calls.map(([text]) => text)).toContainEqual(
      expect.stringMatching(/Implementation review by \d{4}-\d{2}-\d{2}/),
    );
    expect(written.mock.calls.map(([text]) => text)).toContain(
      "\n0 passed, 1 failed, 0 skipped\n",
    );
    expect(process.exitCode).toBe(1);
  });
});
