import { createHash } from "node:crypto";
import { expect, test, vi } from "vitest";

import {
  checkWebsite,
  inspectCutover,
} from "../../../../../packages/api/src/domains/website-health";
import { registrationExpiry } from "../../../../../packages/api/src/domains/registration-expiry";

const host = "www.missions.org";
const now = Date.parse("2026-01-01T00:00:00Z");

const control = {
  name: `_asym-verify.${host}`,
  digest: createHash("sha256").update("control-proof").digest("hex"),
};

const answer = (status: number) => ({
  kind: "answered" as const,
  status,
  location: null,
  setCookieCount: 0,
  cacheControl: "private, no-store",
});

function ports() {
  return {
    resolveTxt: vi.fn(async () => ["control-proof"]),
    probe: vi.fn(async (p: { url: string; method: string }) =>
      answer(new URL(p.url).pathname === "/" ? 200 : 404),
    ),
  };
}

test("checks the website, its TXT control and the four credential-free refusals", async () => {
  const io = ports();
  await expect(checkWebsite(host, control, io)).resolves.toEqual({
    control: true,
    https: true,
    refusals: true,
  });
  expect(
    io.probe.mock.calls.map(([p]) => [p.method, new URL(p.url).pathname]),
  ).toEqual([
    ["GET", "/"],
    ["GET", "/login"],
    ["GET", "/auth/callback"],
    ["POST", "/api/auth/sign-in"],
    ["GET", "/donor-dashboard"],
  ]);
});

test.each([
  ["https", { control: true, https: false, refusals: true }],
  ["login", { control: true, https: true, refusals: false }],
  ["cookie", { control: true, https: true, refusals: false }],
  ["cache", { control: true, https: true, refusals: false }],
  ["control", { control: false, https: true, refusals: true }],
] as const)("detects a failed %s check", async (failure, expected) => {
  const io = ports();

  if (failure === "control") {
    io.resolveTxt.mockResolvedValue([]);
  }

  io.probe.mockImplementation(async ({ url }) => {
    if (url.endsWith("/")) {
      return answer(failure === "https" ? 503 : 200);
    }

    return {
      ...answer(failure === "login" && url.endsWith("/login") ? 200 : 404),
      setCookieCount: Number(failure === "cookie"),
      cacheControl: failure === "cache" ? "public" : "no-store",
    };
  });
  await expect(checkWebsite(host, control, io)).resolves.toEqual(expected);
});

test("checks the proposed IP with the website name as SNI before DNS moves", async () => {
  const io = {
    ...ports(),
    certificate: vi.fn(async () => ({
      subject: "www.missions.org",
      expiresAt: "2027-01-01T00:00:00Z",
    })),
    resolveAddress: vi.fn(async () => ({ a: [], aaaa: [], cname: [] })),
  };

  const result = await inspectCutover(
    { host, address: "76.76.21.21", control },
    io,
    now,
  );

  expect(result.ok).toBe(true);
  expect(io.certificate).toHaveBeenCalledWith(host, "76.76.21.21");
  expect(
    io.probe.mock.calls.every(
      ([p]) => "address" in p && p.address === "76.76.21.21",
    ),
  ).toBe(true);
  io.certificate.mockResolvedValue({
    subject: host,
    expiresAt: "2025-12-01T00:00:00Z",
  });
  expect(
    (await inspectCutover({ host, address: "76.76.21.21", control }, io, now))
      .ok,
  ).toBe(false);
});

test.each([
  [31, "ok"],
  [30, "warning"],
  [7, "critical"],
  [-1, "critical"],
] as const)("classifies expiry at %d days", async (days, status) => {
  const expiresAt = new Date(now + days * 86_400_000).toISOString();

  const get = vi.fn(async (url: string, _init?: RequestInit) =>
    url.includes("iana.org/rdap")
      ? Response.json({
          services: [[["uk"], ["https://registry.fixture/rdap/"]]],
        })
      : Response.json({
          objectClassName: "domain",
          ldhName: "MISSIONS.CO.UK",
          events: [{ eventAction: "expiration", eventDate: expiresAt }],
        }),
  );

  await expect(
    registrationExpiry("www.missions.co.uk", now, get),
  ).resolves.toEqual({
    status,
    expiresAt,
  });

  const domainRequest = get.mock.calls.find(([url]) =>
    url.includes("/domain/missions.co.uk"),
  );

  expect(domainRequest).toHaveLength(2);
  expect(domainRequest?.[1]).toHaveProperty("signal", expect.any(AbortSignal));
});

test("returns an unknown registration status on timeout and 404", async () => {
  for (const get of [
    vi.fn().mockRejectedValue(new Error("timeout")),
    vi.fn(async () => new Response(null, { status: 404 })),
  ]) {
    await expect(registrationExpiry(host, now, get)).resolves.toEqual({
      status: "unknown",
      expiresAt: null,
    });
  }
});
