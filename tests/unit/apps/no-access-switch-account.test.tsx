// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAuthRequests } from "../auth/next-auth-request";
import { renderSettled } from "./render-settled";

/**
 * Council round 2 on slice B, BR8: "Switch account" on each app's no-access
 * page signs the person out first. A link to /login cannot switch: the
 * sign-in screen sends a signed-in person straight on, and in the donor app
 * a person with donor memberships in two organizations lands back on
 * /no-access, unable to change account.
 */

const requests = createAuthRequests();
const signOut = vi.fn<typeof fetch>();

function replyToSignOut(response: Response) {
  signOut.mockImplementationOnce(async (input, init) => {
    if (input !== "/api/auth/signout" || init?.method !== "POST") {
      throw new Error("Unexpected sign-out request");
    }

    return response;
  });
}

async function renderPage(Page: React.ComponentType) {
  await requests.inRequest(
    new Request("http://localhost:3000/no-access"),
    async () => {
      await renderSettled(
        <PathnameContext.Provider value="/no-access">
          <Page />
        </PathnameContext.Provider>,
      );

      return new Response(null);
    },
  );
}

beforeEach(() => {
  signOut
    .mockReset()
    .mockRejectedValue(new Error("Unexpected request after sign-out"));
  vi.stubGlobal("fetch", signOut);
});

afterEach(async () => {
  cleanup();
  await requests.settle();
  vi.unstubAllGlobals();
});

describe.each([
  [
    "Mission Control",
    () => import("../../../apps/admin/app/(auth)/no-access/page"),
  ],
  [
    "the missionary workspace",
    () => import("../../../apps/missionary/app/no-access/page"),
  ],
  ["the donor app", () => import("../../../apps/donor/app/no-access/page")],
])("%s's no-access page", (_app, load) => {
  it("switches account by signing out first, not through a link to sign-in", async () => {
    replyToSignOut(Response.json({ ok: true }));
    const { default: NoAccessPage } = await load();
    await renderPage(NoAccessPage);

    expect(screen.queryByRole("link", { name: "Switch account" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));

    await waitFor(() =>
      expect(signOut).toHaveBeenCalledExactlyOnceWith(
        "/api/auth/signout",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it("says why when signing out fails, and lets the person try again", async () => {
    replyToSignOut(
      Response.json(
        { error: "We could not sign you out. Try again." },
        { status: 500 },
      ),
    );
    const { default: NoAccessPage } = await load();
    await renderPage(NoAccessPage);

    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("We could not sign you out. Try again.");

    const button = await waitFor(() => {
      const retry = screen.getByRole("button", { name: "Switch account" });
      expect(retry.hasAttribute("disabled")).toBe(false);

      return retry;
    });

    expect(button.getAttribute("aria-describedby")).toBe(alert.id);
    expect(signOut).toHaveBeenCalledExactlyOnceWith(
      "/api/auth/signout",
      expect.objectContaining({ method: "POST" }),
    );
  });
});
