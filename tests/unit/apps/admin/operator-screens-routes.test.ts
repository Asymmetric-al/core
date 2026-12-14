import { readFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

const ROOT = path.resolve(__dirname, "../../../..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf-8");

const h = vi.hoisted(() => ({ ownApiFetch: vi.fn() }));

vi.mock("@asym/database/own-api", () => ({ ownApiFetch: h.ownApiFetch }));

beforeEach(() => {
  h.ownApiFetch.mockReset();
});

describe("AL-2671 N6 PR 1, invariant 4: the screens call Core's operator routes", () => {
  it.each([
    "apps/admin/app/(operator)/operator/operator-area-client.tsx",
    "apps/admin/app/(operator)/operator/platform-history.tsx",
  ])("%s imports no runtime value from operator-mfa.ts", (file) => {
    const imports = [
      ...read(file).matchAll(
        /import\s+(type\s+)?\{([^}]*)\}\s+from\s+"@asym\/auth\/operator-mfa"/g,
      ),
    ];

    for (const [, wholeType, names] of imports) {
      if (wholeType) {
        continue;
      }

      for (const name of names!.split(",").map((part) => part.trim())) {
        if (name) {
          expect(name, file).toMatch(/^type\s/);
        }
      }
    }
  });

  it("operator-mfa.ts makes no client of its own", () => {
    const text = read("packages/auth/operator-mfa.ts");
    expect(text).not.toMatch(
      /client-session|getClientSessionSupabase|defaultClient/,
    );
  });

  it("reads the state, enrols, verifies, removes and reads the history through the routes", async () => {
    const routes =
      await import("../../../../packages/auth/operator-mfa-client");

    const enrolment = {
      ok: true,
      factorId: "f-2",
      qrCode: "data:image/svg+xml;base64,AAAA",
      secret: "JBSWY3DPEHPK3PXP",
    };

    const answers = new Map<string, object>([
      ["/api/operator/history", { kind: "rows", rows: [] }],
      ["/api/operator/mfa", { kind: "enrol" }],
      ["/api/operator/mfa/enrol", enrolment],
    ]);

    h.ownApiFetch.mockImplementation(async (url: string) =>
      Response.json(answers.get(url) ?? { ok: true }),
    );
    await expect(routes.readFactorState()).resolves.toEqual({ kind: "enrol" });
    await expect(routes.startEnrolment()).resolves.toEqual(enrolment);
    await expect(routes.verifyCode("f-1", "492039")).resolves.toEqual({
      ok: true,
    });
    await expect(routes.removeFactor("f-3")).resolves.toEqual({ ok: true });
    await expect(routes.readPlatformHistory()).resolves.toEqual({
      kind: "rows",
      rows: [],
    });
    const json = { "content-type": "application/json" };
    expect(h.ownApiFetch.mock.calls).toEqual([
      ["/api/operator/mfa", { method: "GET" }],
      [
        "/api/operator/mfa/enrol",
        { method: "POST", headers: json, body: "{}" },
      ],
      [
        "/api/operator/mfa/verify",
        {
          method: "POST",
          headers: json,
          body: JSON.stringify({ factorId: "f-1", code: "492039" }),
        },
      ],
      [
        "/api/operator/mfa/remove",
        {
          method: "POST",
          headers: json,
          body: JSON.stringify({ factorId: "f-3" }),
        },
      ],
      ["/api/operator/history", { method: "GET" }],
    ]);
  });

  it("answers the fixed generic text and a re-read when a route cannot be reached or answers no JSON", async () => {
    const routes =
      await import("../../../../packages/auth/operator-mfa-client");

    h.ownApiFetch.mockRejectedValue(new TypeError("offline"));
    await expect(routes.readFactorState()).resolves.toEqual({
      kind: "failed",
      message: "Something went wrong. Try again.",
    });
    await expect(routes.verifyCode("f-1", "492039")).resolves.toEqual({
      ok: false,
      message: "Something went wrong. Try again.",
      reread: false,
      mismatch: false,
    });
    await expect(routes.readPlatformHistory()).resolves.toEqual({
      kind: "failed",
    });
    h.ownApiFetch.mockResolvedValue(new Response("<html>", { status: 502 }));
    await expect(routes.removeFactor("f-3")).resolves.toMatchObject({
      ok: false,
    });
  });
});
