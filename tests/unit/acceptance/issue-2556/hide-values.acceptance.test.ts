import { describe, expect, it, vi } from "vitest";

import {
  hiddenFor,
  hidesValues,
} from "../../../../apps/admin/features/data-tools/hide-values";
import { reportDataToolsFailure } from "../../../../apps/admin/features/data-tools/server-failure";
import { reportPageLoadFailure } from "../../../../packages/api/src/admin/imports-migration/page-failure";
import type { TelemetryPorts } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { COLLEAGUE, IMPORT, PERSON, shellWorld } from "./shell-world";

const world = shellWorld();
const person = world.subject(PERSON);
const colleague = world.subject(COLLEAGUE);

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
    ["/t/data-tools/imports", undefined],
    ["/t/data-tools?x=1", undefined],
    ["/t/data-tools", undefined],
  ])("takes %s from the general error report", (address, importId) => {
    const report = vi.fn<(importId?: string) => void>();

    expect(reportDataToolsFailure(address, report)).toBe(true);
    expect(report.mock.calls).toEqual([[importId]]);
  });

  it.each(["/t/crm", "/t/data-toolshed"])("leaves %s to it", (address) => {
    const report = vi.fn<(importId?: string) => void>();

    expect(reportDataToolsFailure(address, report)).toBe(false);
    expect(report).not.toHaveBeenCalled();
  });
});
