// @vitest-environment jsdom
import type { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runSessionChangeCleanups } from "../../../packages/auth/client-session";
import {
  readBrowserSessionEnd,
  readBrowserSessionSignal,
} from "../../../packages/database/document-session";

declare const jsdom: JSDOM;

const SIGNAL = "session-signal-000001";
const RESET = "asym_clipboard_reset";
const PRODUCT_MARK = "asym-session";

const keep = (cookie: string) =>
  jsdom.cookieJar.setCookieSync(`${cookie}; path=/`, document.URL);

beforeEach(() => {
  jsdom.cookieJar.removeAllCookiesSync();
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
});

afterEach(() => {
  jsdom.cookieJar.removeAllCookiesSync();
  vi.unstubAllEnvs();
});

describe.each([
  ["an organization's own donor address", "session-mark", false],
  ["every other address", PRODUCT_MARK, true],
])("the session's mark in a page of %s", (_where, mark, resets) => {
  it("tells who is signed in and why a session ended", () => {
    expect(readBrowserSessionSignal()).toBeNull();
    keep(`${mark}=${SIGNAL}`);
    expect(readBrowserSessionSignal()).toBe(SIGNAL);

    keep(`${mark}-out=signed_out.${SIGNAL}.5`);
    expect(readBrowserSessionSignal()).toBeNull();
    expect(readBrowserSessionEnd()).toEqual({
      reason: "signed_out",
      signal: SIGNAL,
      at: 5,
    });
  });

  it("decides whether a change of session is marked for Web Studio", () => {
    keep(`${mark}=${SIGNAL}`);
    runSessionChangeCleanups();
    expect(document.cookie.includes(RESET)).toBe(resets);
  });
});
