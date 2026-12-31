// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setBrowserCookie } from "./clear-clipboard-reset";
import { observeDocumentLoads } from "../../apps/donor/donor-policy-navigation-fixture";

const router = {
  bfcacheId: "reset-password",
  back: vi.fn(),
  forward: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  prefetch: vi.fn(),
};

const REFUSED = "That password can’t be used. Choose a longer one.";

const refusal = () =>
  Response.json(
    { ok: false, code: "PASSWORD_NOT_ACCEPTED", error: REFUSED },
    { status: 422 },
  );

function setSession(name: string) {
  setBrowserCookie(`asym-session=session-of-${name}; path=/`);
}

async function openForm(organization: string | null) {
  vi.resetModules();
  setSession("mailed-link");
  const cookieStore = new EventTarget();
  vi.stubGlobal("cookieStore", cookieStore);
  const { loadDocument, reload } = observeDocumentLoads();
  const answer = Promise.withResolvers<Response>();
  const save = vi.fn<typeof fetch>(() => answer.promise);
  vi.stubGlobal("fetch", save);

  const [{ ScopeReloadNotices }, { ResetPasswordScreen }] = await Promise.all([
    import("../../../../packages/ui/components/scope-reload-notices"),
    import("../../../../packages/ui/components/auth/ResetPasswordScreen"),
  ]);

  render(
    <AppRouterContext.Provider value={router}>
      <ScopeReloadNotices>
        <ResetPasswordScreen
          appId="donor"
          organization={organization}
          recovery={{ email: "ada@example.com", secondsLeft: 3600 }}
        />
      </ScopeReloadNotices>
    </AppRouterContext.Provider>,
  );

  return {
    save,
    async press() {
      for (const label of ["New password", "Confirm new password"]) {
        fireEvent.change(screen.getByLabelText(label), {
          target: { value: "long enough phrase" },
        });
      }

      fireEvent.click(
        screen.getByRole("button", { name: "Save new password" }),
      );
      await waitFor(() => expect(save).toHaveBeenCalledOnce());
    },
    changeSession: (name: string) =>
      act(async () => {
        setSession(name);
        cookieStore.dispatchEvent(new Event("change"));
      }),
    answered: (response: Response) =>
      act(async () => {
        answer.resolve(response);
        await answer.promise;
      }),
    opened: () => ({
      loads: loadDocument.mock.calls,
      reloads: reload.mock.calls.length,
    }),
  };
}

const NOTHING = { loads: [], reloads: 0 };
const RELOADED = { loads: [], reloads: 1 };

beforeEach(() => window.sessionStorage.clear());

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  setBrowserCookie("asym-session=; path=/; max-age=0");
});

describe.each([
  ["the shared address", null],
  ["an organization's own address", "Hope Mission"],
])("saving a new password on %s", (_address, organization) => {
  it("goes on to the app when the new session is seen before the answer is read", async () => {
    const form = await openForm(organization);
    await form.press();
    const body = new TransformStream<Uint8Array, Uint8Array>();
    await form.answered(new Response(body.readable, { status: 200 }));
    await form.changeSession("saved-password");
    expect(form.opened()).toEqual(NOTHING);

    const writer = body.writable.getWriter();
    await act(async () => {
      await writer.write(new TextEncoder().encode('{"ok":true}'));
      await writer.close();
    });
    await waitFor(() =>
      expect(form.opened()).toEqual({
        loads: [["/donor-dashboard", { replace: true }]],
        reloads: 0,
      }),
    );
  });

  it("goes on once when the new session is seen after the answer", async () => {
    const form = await openForm(organization);
    await form.press();
    await form.answered(Response.json({ ok: true }));
    await waitFor(() => expect(form.opened().loads).toHaveLength(1));
    await form.changeSession("saved-password");

    expect(form.opened()).toMatchObject({ reloads: 0 });
    expect(form.opened().loads).toHaveLength(1);
  });

  it("says that the password is saved and offers the way on while the next page does not load", async () => {
    window.history.replaceState(null, "", "/forgot-password/reset?next=/else");
    const form = await openForm(organization);
    await form.press();
    await form.answered(Response.json({ ok: true }));

    const saved = await screen.findByRole("heading", {
      name: "Your new password is saved.",
    });

    expect(form.opened().loads).toHaveLength(1);
    expect(document.activeElement).toBe(saved);
    expect(
      screen.getByRole("link", { name: "Continue" }).getAttribute("href"),
    ).toBe("/donor-dashboard");
    expect(screen.queryByLabelText("New password")).toBeNull();
    expect(screen.queryByLabelText("Confirm new password")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(form.save).toHaveBeenCalledOnce();
  });

  it("stays with the reason after a refused save, and reloads when the person changes later", async () => {
    const form = await openForm(organization);
    await form.press();
    await form.answered(refusal());
    expect((await screen.findByRole("alert")).textContent).toContain(REFUSED);
    expect(form.opened()).toEqual(NOTHING);

    await form.changeSession("another-person");
    expect(form.opened()).toEqual(RELOADED);
  });

  it("reloads after a refused save when the person changed meanwhile", async () => {
    const form = await openForm(organization);
    await form.press();
    await form.changeSession("another-person");
    expect(form.opened()).toEqual(NOTHING);
    await form.answered(refusal());

    await waitFor(() => expect(form.opened()).toEqual(RELOADED));
  });

  it("reloads at once when the person changes without a save from this page", async () => {
    const form = await openForm(organization);
    await form.changeSession("another-person");

    expect(form.opened()).toEqual(RELOADED);
  });
});
