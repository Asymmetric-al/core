// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import path from "node:path";

import {
  runSessionChangeCleanups,
  signOutClientSession,
} from "@asym/auth/client-session";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearPayloadClipboard,
  PAYLOAD_CLIPBOARD_KEY,
  PayloadClipboardGuard,
  PayloadClipboardReset,
} from "../../../../apps/admin/src/cms-ui/web-studio/shell/payload-clipboard";

import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";

declare const jsdom: {
  cookieJar: { setCookieSync: (cookie: string, url: string) => void };
};

function guard(pathname = "/web-studio/organization") {
  return (
    <PathnameContext.Provider value={pathname}>
      <PayloadClipboardGuard />
    </PathnameContext.Provider>
  );
}

const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file), "utf-8");
const MARK = "asym_clipboard_reset";
const COPIED = '{"type":"blocks"}';

function signOut(signOutOnServer = async () => ({ ok: true })) {
  const redirect = vi.fn<(url: string) => void>();

  return {
    redirect,
    result: signOutClientSession({
      signOutOnServer,
      logger: { warn: vi.fn<() => void>() },
      notify: vi.fn<() => void>(),
      redirect,
    }),
  };
}

beforeEach(() => {
  localStorage.clear();
  jsdom.cookieJar.setCookieSync(`${MARK}=; Path=/; Max-Age=0`, document.URL);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Payload's copy-and-paste store is emptied at each change of person or organization (WP6 rest, pull request 2, invariant 8; #2817)", () => {
  it("names the key the installed Payload keeps its clipboard under", () => {
    expect(PAYLOAD_CLIPBOARD_KEY).toBe("_payloadClipboard");
    expect(
      read(
        "apps/admin/node_modules/@payloadcms/ui/dist/elements/ClipboardAction/clipboardUtilities.js",
      ),
    ).toContain(`const localStorageClipboardKey = '${PAYLOAD_CLIPBOARD_KEY}';`);
  });

  it("removes only the clipboard, and survives a browser that refuses storage", () => {
    localStorage.setItem(PAYLOAD_CLIPBOARD_KEY, '{"type":"blocks"}');
    localStorage.setItem("payload-theme", "dark");
    clearPayloadClipboard();
    expect(localStorage.getItem(PAYLOAD_CLIPBOARD_KEY)).toBeNull();
    expect(localStorage.getItem("payload-theme")).toBe("dark");
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    expect(() => clearPayloadClipboard()).not.toThrow();
  });

  it("empties the store when it mounts, and renders nothing", () => {
    localStorage.setItem(PAYLOAD_CLIPBOARD_KEY, '{"type":"blocks"}');
    const { container } = render(<PayloadClipboardReset />);
    expect(localStorage.getItem(PAYLOAD_CLIPBOARD_KEY)).toBeNull();
    expect(container.innerHTML).toBe("");
  });

  it.each([
    [
      "the sign-in page, where every sign-out lands and every sign-in starts",
      "apps/admin/app/(auth)/login/page.tsx",
    ],
    [
      "Web Studio's organization choice, which every change of organization passes",
      "apps/admin/app/(auth)/web-studio/organization/layout.tsx",
    ],
  ])("is mounted on %s", (_label, file) => {
    const source = read(file);
    expect(source).toContain("<PayloadClipboardReset />");
    expect(source).toMatch(/payload-clipboard"/);
  });

  it("is emptied by Web Studio's Log out before the session ends", () => {
    expect(
      read("apps/admin/src/cms-ui/web-studio/shell/studio-top-bar.tsx"),
    ).toMatch(/clearPayloadClipboard\(\);\s*signOutClientSession\(\)\.catch\(/);
  });
});

describe("Payload's copy-and-paste store never passes from one person to the next (WP6 rest, pull request 2, fix round F1)", () => {
  it("is emptied in the document that signs out, from any screen of the admin app, before the sign-in page loads, and the sign-out still finishes", async () => {
    render(guard());
    localStorage.setItem(PAYLOAD_CLIPBOARD_KEY, COPIED);
    const { redirect, result } = signOut();
    await expect(result).resolves.toEqual({ ok: true, redirected: true });
    expect(localStorage.getItem(PAYLOAD_CLIPBOARD_KEY)).toBeNull();
    expect(redirect).toHaveBeenCalledWith("/login?reason=signed_out");
  });

  it("is kept when the server refuses the sign-out, since the person is still signed in", async () => {
    render(guard());
    localStorage.setItem(PAYLOAD_CLIPBOARD_KEY, COPIED);
    const { result } = signOut(async () => ({ ok: false }));
    expect((await result).ok).toBe(false);
    expect(localStorage.getItem(PAYLOAD_CLIPBOARD_KEY)).toBe(COPIED);
  });

  it("is emptied when a page opens in a browser that a sign-out or an arrival marked, and the mark is then removed; it renders nothing", () => {
    localStorage.setItem(PAYLOAD_CLIPBOARD_KEY, COPIED);
    jsdom.cookieJar.setCookieSync(`${MARK}=1; Path=/`, document.URL);
    const { container } = render(guard());
    expect(localStorage.getItem(PAYLOAD_CLIPBOARD_KEY)).toBeNull();
    expect(document.cookie).not.toContain(MARK);
    expect(container.innerHTML).toBe("");
  });

  it("is kept, inside one person's session, when no mark is there", () => {
    localStorage.setItem(PAYLOAD_CLIPBOARD_KEY, COPIED);
    render(guard());
    expect(localStorage.getItem(PAYLOAD_CLIPBOARD_KEY)).toBe(COPIED);
  });

  it("is emptied when a sign-in or an organization choice completes in this document, whatever was copied since the page loaded (round 2, G1)", () => {
    render(guard());
    localStorage.setItem(PAYLOAD_CLIPBOARD_KEY, COPIED);
    runSessionChangeCleanups();
    expect(localStorage.getItem(PAYLOAD_CLIPBOARD_KEY)).toBeNull();
  });

  it("is emptied when a navigation inside the document arrives with the mark, as the organization choice's redirect does, and a later copy survives later navigations (WP7 item zero, #2839)", () => {
    const view = render(guard());
    localStorage.setItem(PAYLOAD_CLIPBOARD_KEY, COPIED);
    jsdom.cookieJar.setCookieSync(`${MARK}=1; Path=/`, document.URL);
    view.rerender(guard("/web-studio"));
    expect(localStorage.getItem(PAYLOAD_CLIPBOARD_KEY)).toBeNull();
    expect(document.cookie).not.toContain(MARK);

    localStorage.setItem(PAYLOAD_CLIPBOARD_KEY, COPIED);
    view.rerender(guard("/web-studio/collections/pages"));
    expect(localStorage.getItem(PAYLOAD_CLIPBOARD_KEY)).toBe(COPIED);
  });

  it("is guarded on every page of the admin app, where the mark is read", () => {
    const source = read("apps/admin/app/layout.tsx");
    expect(source).toContain("<PayloadClipboardGuard />");
    expect(source).toMatch(/payload-clipboard"/);
  });
});
