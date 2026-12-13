import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import * as health from "../../../packages/api/src/domains/website-health";

it("checks a fully qualified --host against its canonical TXT record", async () => {
  const host = "www.missions.org";
  const digest = createHash("sha256").update("control-proof").digest("hex");
  const resolveTxt = vi.fn(async () => ["control-proof"]);
  const inspect = health.inspectCutover;

  const inspectSpy = vi
    .spyOn(health, "inspectCutover")
    .mockImplementation((input) =>
      inspect(input, {
        resolveTxt,
        resolveAddress: async () => ({ a: [], aaaa: [], cname: [] }),
        certificate: async () => ({ subject: host, expiresAt: "2099-01-01" }),
        probe: async ({ url }) => ({
          kind: "answered",
          status: new URL(url).pathname === "/" ? 200 : 404,
          location: null,
          setCookieCount: 0,
          cacheControl: "no-store",
        }),
      }),
    );

  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const { argv, exitCode } = process;

  try {
    process.argv = [
      ...argv.slice(0, 2),
      "--host",
      "www.missions.org.",
      "--address",
      "76.76.21.21",
      "--txt-sha256",
      digest,
    ];
    await import("../../../scripts/ops/check-domain-cutover.mjs");
    expect(resolveTxt).toHaveBeenCalledExactlyOnceWith("_asym-verify." + host);
    expect(JSON.parse(log.mock.calls[0]![0])).toMatchObject({
      host,
      dns: true,
      ok: true,
    });
    expect(process.exitCode).toBe(0);
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    log.mockRestore();
    inspectSpy.mockRestore();
  }
});
