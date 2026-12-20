import { z } from "zod";
import type { MockInstance } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createPolicyReportHandler,
  POLICY_REPORT_MAX_BYTES,
} from "../../../../../packages/api/src/security/policy-report";

import * as adminRoute from "../../../../../apps/admin/app/api/csp-report/route";
import * as donorRoute from "../../../../../apps/donor/app/api/csp-report/route";
import * as missionaryRoute from "../../../../../apps/missionary/app/api/csp-report/route";

const ROUTES = {
  admin: adminRoute,
  donor: donorRoute,
  missionary: missionaryRoute,
};

const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));

let warn: MockInstance<typeof console.warn>;
let log: MockInstance<typeof console.log>;
let error: MockInstance<typeof console.error>;

beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockReturnValue(undefined);
  log = vi.spyOn(console, "log").mockReturnValue(undefined);
  error = vi.spyOn(console, "error").mockReturnValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const POLICY =
  "default-src 'self'; img-src 'self' data: blob:; report-uri /api/csp-report";

function report(body: unknown, type = "application/csp-report") {
  const raw = z.string().safeParse(body);
  const text = raw.success ? raw.data : JSON.stringify(body);

  return new Request("https://give.example.org/api/csp-report", {
    method: "POST",
    headers: { "content-type": type },
    body: text,
  });
}

function legacy(fields: Record<string, string>) {
  return {
    "csp-report": {
      "document-uri":
        "https://give.example.org/checkout?email=ann%40example.org",
      referrer: "https://give.example.org/fund/ann-lee",
      "original-policy": POLICY,
      disposition: "report",
      "status-code": 200,
      "script-sample": "alert(document.cookie)",
      "source-file": "https://give.example.org/_next/static/chunks/app.js",
      ...fields,
    },
  };
}

function violation(effectiveDirective: string, blockedURL: string) {
  return {
    type: "csp-violation",
    age: 10,
    url: "https://give.example.org/checkout?email=ann%40example.org",
    user_agent: "Mozilla/5.0",
    body: {
      documentURL: "https://give.example.org/checkout?email=ann%40example.org",
      referrer: "",
      blockedURL,
      effectiveDirective,
      originalPolicy: POLICY,
      sourceFile: "https://give.example.org/_next/static/chunks/app.js",
      sample: "alert(document.cookie)",
      disposition: "report",
      statusCode: 200,
    },
  };
}

async function expectNoBody(response: Response, status: number) {
  expect(response.status).toBe(status);
  await expect(response.text()).resolves.toBe("");
  expect(response.headers.get("cache-control")).toBe("no-store");
}

function lines(): string[] {
  return warn.mock.calls.map((call) => call.map(String).join(" "));
}

describe("the policy report route answers with no body and writes one bounded line", () => {
  it("logs the app, the directive and the blocked origin of a report-uri report, and nothing of the address, query, page or person", async () => {
    await expectNoBody(
      await createPolicyReportHandler("donor")(
        report(
          legacy({
            "violated-directive": "img-src",
            "effective-directive": "img-src",
            "blocked-uri":
              "https://user:secret@cdn.example.com:8443/ann-lee/photo.png?token=abc#frag",
          }),
        ),
      ),
      204,
    );
    expect(lines()).toEqual([
      "[csp-report] donor img-src https://cdn.example.com:8443",
    ]);

    for (const leak of [
      "secret",
      "ann",
      "photo",
      "token",
      "frag",
      "give.example.org",
      "checkout",
      "cookie",
      "_next",
      "default-src",
    ]) {
      expect(lines()[0], leak).not.toContain(leak);
    }

    expect(log).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("logs a Reporting API batch as one line: violations only, each pair once, at most five, keywords and schemes as words", async () => {
    await expectNoBody(
      await createPolicyReportHandler("admin")(
        report(
          [
            violation("script-src-elem", "inline"),
            violation("script-src-elem", "inline"),
            violation("img-src", "https://tiles.example.net/1/2/3.png?k=1"),
            { type: "deprecation", body: { id: "x", message: "ann" } },
            violation("connect-src", "wss://realtime.example.net/socket"),
            violation("img-src", "data"),
            violation("worker-src", "blob:https://give.example.org/0f8a-uuid"),
            violation("script-src", "eval"),
            violation("script-src-elem", "chrome-extension://abcdef/inject.js"),
          ],
          "application/reports+json",
        ),
      ),
      204,
    );
    expect(lines()).toEqual([
      "[csp-report] admin script-src-elem inline, img-src https://tiles.example.net, connect-src wss://realtime.example.net, img-src data:, worker-src blob: (+2 more)",
    ]);
  });

  it("names an unknown directive or value by a fixed word, so a hostile report cannot grow the line", async () => {
    const huge = `https://${"a".repeat(60)}.${"b".repeat(60)}.example.com/x`;

    const entries = Array.from({ length: 40 }, (_, index) =>
      violation(`evil-${index}<script>${"x".repeat(200)}`, huge),
    );

    await expectNoBody(
      await createPolicyReportHandler("missionary")(
        report(entries, "application/reports+json"),
      ),
      204,
    );
    expect(lines()).toEqual(["[csp-report] missionary other other"]);
    await createPolicyReportHandler("missionary")(
      report(
        legacy({
          "violated-directive": "frame-src https://x.example.com",
          "blocked-uri": "",
        }),
      ),
    );
    expect(lines()[1]).toBe("[csp-report] missionary frame-src unknown");

    const longest = [
      "script-src-elem",
      "style-src-attr",
      "frame-ancestors",
      "require-trusted-types-for",
      "fenced-frame-src",
    ].map((directive, index) =>
      violation(
        directive,
        `https://${String(index).repeat(63)}.${"c".repeat(16)}.example.com/`,
      ),
    );

    await createPolicyReportHandler("missionary")(
      report(longest, "application/reports+json"),
    );
    expect(lines()[2]?.length).toBeLessThanOrEqual(700);
  });

  it("refuses a body over the fixed size without reading it, and one that streams past it", async () => {
    expect(POLICY_REPORT_MAX_BYTES).toBe(64 * 1024);
    let pulled = 0;

    const unread = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1024));
      },
    });

    const declaredInit = {
      method: "POST",
      headers: {
        "content-type": "application/csp-report",
        "content-length": String(POLICY_REPORT_MAX_BYTES + 1),
      },
      body: unread,
      duplex: "half",
    } satisfies RequestInit & { duplex: "half" };

    const declared = new Request(
      "https://give.example.org/api/csp-report",
      declaredInit,
    );

    await expectNoBody(await createPolicyReportHandler("donor")(declared), 413);
    expect(pulled).toBeLessThanOrEqual(1);

    let cancelled = false;

    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode(" ".repeat(4096)));
      },
      cancel() {
        cancelled = true;
      },
    });

    const streamedInit = {
      method: "POST",
      headers: { "content-type": "application/csp-report" },
      body: endless,
      duplex: "half",
    } satisfies RequestInit & { duplex: "half" };

    const streamed = new Request(
      "https://give.example.org/api/csp-report",
      streamedInit,
    );

    await expectNoBody(await createPolicyReportHandler("donor")(streamed), 413);
    expect(cancelled).toBe(true);

    const full = JSON.stringify(
      legacy({ "effective-directive": "img-src", "blocked-uri": "data" }),
    );

    const padded = full.replace(
      '"referrer":',
      `"padding":"${"p".repeat(POLICY_REPORT_MAX_BYTES - full.length - 13)}","referrer":`,
    );

    expect(new TextEncoder().encode(padded).byteLength).toBe(
      POLICY_REPORT_MAX_BYTES,
    );
    await expectNoBody(
      await createPolicyReportHandler("donor")(report(padded)),
      204,
    );
    expect(lines()).toEqual(["[csp-report] donor img-src data:"]);
  });

  it("takes only the two report media types", async () => {
    const body = legacy({
      "effective-directive": "img-src",
      "blocked-uri": "https://cdn.example.com/x.png",
    });

    for (const type of [
      "application/json",
      "text/plain",
      "",
      "multipart/form-data",
    ]) {
      await expectNoBody(
        await createPolicyReportHandler("donor")(report(body, type)),
        415,
      );
    }

    await expectNoBody(
      await createPolicyReportHandler("donor")(
        report(body, "Application/CSP-Report; charset=utf-8"),
      ),
      204,
    );
    expect(lines()).toEqual([
      "[csp-report] donor img-src https://cdn.example.com",
    ]);
  });

  it("refuses a body that is not a report, and logs nothing for a batch with no violation", async () => {
    for (const [body, type] of [
      ["{not json", "application/csp-report"],
      ["", "application/csp-report"],
      [{ report: {} }, "application/csp-report"],
      [{ "csp-report": "x" }, "application/csp-report"],
      [{ type: "csp-violation" }, "application/reports+json"],
      ["[1,2]", "application/csp-report"],
    ] as const) {
      await expectNoBody(
        await createPolicyReportHandler("donor")(report(body, type)),
        400,
      );
    }

    await expectNoBody(
      await createPolicyReportHandler("donor")(
        report(
          [{ type: "deprecation", body: { id: "x" } }, 7, null],
          "application/reports+json",
        ),
      ),
      204,
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("stores nothing: the handler reads no database, no session and no other service", () => {
    const source = readFileSync(
      path.join(ROOT, "packages/api/src/security/policy-report.ts"),
      "utf-8",
    );

    const imports = [...source.matchAll(/from\s+"([^"]+)"/g)].map(
      (match) => match[1],
    );

    expect(
      imports.sort((left, right) => {
        if (left === right) {
          return 0;
        }

        return String(left) < String(right) ? -1 : 1;
      }),
    ).toEqual(["@asym/auth/policy-report", "@asym/auth/request-headers"]);
    expect(source).not.toMatch(/\bfetch\(|cookies\(|headers\(\)|process\.env/);
  });
});

describe("each app's report route", () => {
  it.each(["admin", "donor", "missionary"] as const)(
    "%s answers POST only, from the shared handler, with its own name in the line",
    async (app) => {
      const route = ROUTES[app];
      expect(Object.keys(route)).toEqual(["POST"]);
      await expectNoBody(
        await route.POST(
          report(
            legacy({
              "effective-directive": "connect-src",
              "blocked-uri": "https://api.example.com/v1",
            }),
          ),
        ),
        204,
      );
      expect(lines()).toEqual([
        `[csp-report] ${app} connect-src https://api.example.com`,
      ]);
    },
  );
});
