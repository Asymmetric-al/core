import { createHash } from "node:crypto";
import { assert, expect, test, vi } from "vitest";
import { z } from "zod";
import { inspectCutover } from "../../../packages/api/src/domains/website-health";
import { runCheckDomainCutover } from "../../../scripts/ops/check-domain-cutover.mjs";

test("checks a fully qualified --host against its canonical TXT record", async () => {
  const host = "www.missions.org";
  const digest = createHash("sha256").update("control-proof").digest("hex");
  const resolveTxt = vi.fn(async () => ["control-proof"]);
  const log = vi.fn<(...args: unknown[]) => void>();
  const error = vi.fn<(...args: unknown[]) => void>();

  const exitCode = await runCheckDomainCutover(
    [
      "--host",
      "www.missions.org.",
      "--address",
      "76.76.21.21",
      "--txt-sha256",
      digest,
    ],
    {
      inspectCutover: (input: Parameters<typeof inspectCutover>[0]) =>
        inspectCutover(input, {
          resolveTxt,
          resolveAddress: async () => ({ a: [], aaaa: [], cname: [] }),
          certificate: async () => ({
            subject: host,
            expiresAt: "2099-01-01",
          }),
          probe: async ({ url }) => ({
            kind: "answered",
            status: new URL(url).pathname === "/" ? 200 : 404,
            location: null,
            setCookieCount: 0,
            cacheControl: "no-store",
          }),
        }),
      log,
      error,
    },
  );

  expect(resolveTxt).toHaveBeenCalledExactlyOnceWith(`_asym-verify.${host}`);
  const firstCall = log.mock.calls[0];
  assert.isDefined(firstCall);
  const message = z.string().parse(firstCall[0]);
  expect(JSON.parse(message)).toMatchObject({
    host,
    dns: true,
    ok: true,
  });
  expect(error).not.toHaveBeenCalled();
  expect(exitCode).toBe(0);
});
