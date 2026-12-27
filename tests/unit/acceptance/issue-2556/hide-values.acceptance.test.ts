import * as Sentry from "@sentry/nextjs";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  hiddenFor,
  hidesValues,
} from "../../../../packages/api/src/admin/imports-migration/hide-values";
import { hidingCookie } from "../../../../apps/admin/features/data-tools/hide-values";
import { reportDataToolsFailure } from "../../../../apps/admin/features/data-tools/server-failure";
import { onRequestError } from "../../../../apps/admin/instrumentation";
import { reportPageLoadFailure } from "../../../../packages/api/src/admin/imports-migration/page-failure";
import type { TelemetryPorts } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { COLLEAGUE, IMPORT, PERSON, shellWorld } from "./shell-world";

const sent: Sentry.Event[] = [];

beforeAll(() => {
  Sentry.init({
    dsn: "https://public@sentry.invalid/1",
    beforeSend: (event) => {
      sent.push(event);

      return null;
    },
  });
});

const world = shellWorld();
const person = world.subject(PERSON);
const colleague = world.subject(COLLEAGUE);

beforeEach(() => {
  sent.length = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("#2556 Hide values is one person's session setting", () => {
  it("holds for that person in that session only", () => {
    const saved = hiddenFor(person, "session-1");

    expect(hidesValues(saved, person, "session-1")).toBe(true);
    expect(hidesValues(saved, person, "session-2")).toBe(false);
    expect(hidesValues(saved, colleague, "session-1")).toBe(false);
    expect(hidesValues(undefined, person, "session-1")).toBe(false);
  });

  it.each([null, undefined])(
    "keeps hiding when the session can't be read (%s)",
    (signal) => {
      expect(hidesValues(hiddenFor(person, "session-1"), person, signal)).toBe(
        true,
      );
      expect(hidesValues(hiddenFor(person, signal), person, "session-1")).toBe(
        true,
      );
    },
  );

  it("names neither the person nor the session in the browser", () => {
    const saved = hiddenFor(person, "session-1");

    expect(saved).not.toContain(PERSON);
    expect(saved).not.toContain("session-1");
  });
});

describe("#2556 a page that couldn't load", () => {
  it("reports only the import's ID and the page-load-failure code", () => {
    const captureError = vi.fn<TelemetryPorts["captureError"]>();
    const written = vi.spyOn(console, "error").mockReturnValue();

    const code = reportPageLoadFailure(IMPORT, {
      captureError,
      captureMessage: vi.fn<TelemetryPorts["captureMessage"]>(),
      startTrace: vi.fn<TelemetryPorts["startTrace"]>(),
    });

    const fields = {
      importId: IMPORT,
      errorClass: "ApiHttpError",
      outcome: "page_load_failed",
    };

    expect(code).toBe("page_load_failed");
    expect(written.mock.calls).toEqual([
      ["[imports-migration] page_load_failed", fields],
    ]);
    expect(captureError.mock.calls).toEqual([
      [expect.objectContaining({ message: "page_load_failed" }), fields],
    ]);
    written.mockRestore();
  });

  it.each([
    [`/t/data-tools/imports/${IMPORT}?step=values`, IMPORT],
    [`/t/data-tools/imports/${IMPORT}/`, IMPORT],
    [`/t/data-tools/imports?next=/data-tools/imports/${IMPORT}`, undefined],
    [`/t/data-tools#/data-tools/imports/${IMPORT}`, undefined],
    ["/t/data-tools?x=1", undefined],
    ["/t/data-tools", undefined],
  ])("takes %s from the general error report", (path, importId) => {
    const report = vi.fn<(importId?: string) => void>();

    for (const routePath of [
      "/(app)/granted/data-tools/imports/[importId]/page",
      "/granted/data-tools",
    ]) {
      expect(reportDataToolsFailure({ path, routePath }, report)).toBe(true);
    }

    expect(report.mock.calls).toEqual([[importId], [importId]]);
  });

  it.each([
    ["/login?next=/data-tools", "/login/page"],
    ["/t/crm?from=/data-tools", "/(app)/crm/page"],
    ["/web-studio/data-tools", "/(payload)/web-studio/[[...segments]]/page"],
    ["/t/data-tools", "/_not-found/page"],
    ["/t/data-tools", "/proxy"],
    ["/t/data-toolshed", "/(app)/granted/data-toolshed/page"],
  ])("leaves %s, failed in %s, to it unchanged", async (path, routePath) => {
    const report = vi.fn<(importId?: string) => void>();
    const written = vi.spyOn(console, "error").mockReturnValue();
    vi.stubEnv("NEXT_RUNTIME", "nodejs");

    const failure: Parameters<typeof onRequestError> = [
      new Error(`broken: ${routePath}`),
      { path, method: "GET", headers: {} },
      { routerKind: "App Router", routePath, routeType: "render" },
    ];

    expect(reportDataToolsFailure({ path, routePath }, report)).toBe(false);
    expect(report).not.toHaveBeenCalled();
    await onRequestError(...failure);
    await Sentry.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      exception: { values: [{ type: "Error", value: `broken: ${routePath}` }] },
      contexts: { nextjs: { request_path: path, router_path: routePath } },
    });
    expect(written).not.toHaveBeenCalled();
  });
});

describe("#2556 the Hide values cookie", () => {
  it.each([
    ["localhost:3030", undefined, false],
    ["localhost:3030", "https, http", true],
    ["give.example.org", undefined, true],
  ])("on %s with protocol %s is secure: %s", (host, protocol, secure) => {
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");

    const headers = new Headers({ host });

    if (protocol !== undefined) {
      headers.set("x-forwarded-proto", protocol);
    }

    expect(hidingCookie(person, "session-1", headers)).toMatchObject({
      value: hiddenFor(person, "session-1"),
      httpOnly: true,
      sameSite: "lax",
      secure,
    });
  });
});
