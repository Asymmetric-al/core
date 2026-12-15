import { StrictMode } from "react";
/** @vitest-environment jsdom */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { captureAndStripInviteFragment } from "../../../packages/lib/monitoring/sentry-policy";
import { InvitationDoorway } from "../../../packages/ui/components/auth/InvitationDoorway";

const SELECTOR = "abcdefghijklmnopqrstuvwxyz012345";
const VERIFIER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-abcde";
const TENANT = "00000000-0000-4000-8000-0000000000a1";

describe("InvitationDoorway", () => {
  const fetchSpy = vi.fn();

  beforeEach(() => {
    fetchSpy.mockReset();
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  it("strips the verifier fragment on mount without auto-submitting, and posts only on deliberate click", async () => {
    window.history.replaceState(null, "", `/invite/${SELECTOR}#${VERIFIER}`);
    const navigateSpy = vi.fn<() => void>();
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          tenant_id: TENANT,
          redirectPath: `/${TENANT}`,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    render(
      <InvitationDoorway
        selector={SELECTOR}
        surfaceName="Mission Control"
        onNavigate={navigateSpy}
      />,
    );

    await waitFor(() => {
      expect(window.location.hash).toBe("");
    });
    expect(window.location.pathname).toBe(`/invite/${SELECTOR}`);
    expect(fetchSpy).not.toHaveBeenCalled();

    const button = screen.getByRole("button", { name: /accept invitation/i });
    expect((button as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(button);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledOnce();
    });

    const [calledUrl, calledInit] = fetchSpy.mock.calls[0] as [
      string,
      RequestInit,
    ];

    expect(calledUrl).toBe("/api/invitations/accept");
    expect(calledInit.method).toBe("POST");
    expect(calledInit.credentials).toBe("same-origin");
    expect(new Headers(calledInit.headers).get("content-type")).toBe(
      "application/json",
    );
    expect(calledInit.body).toBe(
      JSON.stringify({ selector: SELECTOR, verifier: VERIFIER }),
    );
    await waitFor(() => {
      expect(navigateSpy).toHaveBeenCalledWith(`/${TENANT}`);
    });
  });

  it("disables acceptance when the verifier fragment is absent", async () => {
    window.history.replaceState(null, "", `/invite/${SELECTOR}`);
    render(
      <InvitationDoorway selector={SELECTOR} surfaceName="Mission Control" />,
    );

    await waitFor(() => {
      expect(screen.getByText(/invitation link is incomplete/i)).toBeTruthy();
    });
    const button = screen.getByRole("button", { name: /accept invitation/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("distinguishes unauthenticated (401), inactive organization (409), and invalid invitation (403)", async () => {
    window.history.replaceState(null, "", `/invite/${SELECTOR}#${VERIFIER}`);
    fetchSpy
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: "UNAUTHENTICATED",
            error: "Sign in to accept this invitation.",
          }),
          { status: 401, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: "TENANT_INACTIVE",
            error:
              "This organization is not currently active and cannot accept invitations",
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: "INVITATION_INVALID",
            error: "Invitation is invalid or no longer available",
          }),
          { status: 403, headers: { "content-type": "application/json" } },
        ),
      );

    render(
      <InvitationDoorway selector={SELECTOR} surfaceName="Mission Control" />,
    );

    const button = screen.getByRole("button", { name: /accept invitation/i });
    await waitFor(() => {
      expect((button as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(button);
    await waitFor(() => {
      expect(
        screen.getByRole("link", { name: /sign in/i }).getAttribute("href"),
      ).toBe(`/login?next=${encodeURIComponent(`/invite/${SELECTOR}`)}`);
    });

    fireEvent.click(button);
    await waitFor(() => {
      expect(screen.getByText(/not currently active/i)).toBeTruthy();
    });

    fireEvent.click(button);
    await waitFor(() => {
      expect(
        screen.getByText(/invitation is invalid or no longer available/i),
      ).toBeTruthy();
    });
  });

  it("W3 (fix round of 2869): a busy answer (503 RETRY) shows its sentence, not the invalid invitation, keeps Accept enabled, and a second click accepts (guard: the doorway shows the route's text)", async () => {
    window.history.replaceState(null, "", `/invite/${SELECTOR}#${VERIFIER}`);
    const navigateSpy = vi.fn<() => void>();
    fetchSpy
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: "This organization is busy right now. Try again.",
            code: "RETRY",
          }),
          { status: 503, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ tenant_id: TENANT, redirectPath: `/${TENANT}` }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    render(
      <InvitationDoorway
        selector={SELECTOR}
        surfaceName="Missionary workspace"
        onNavigate={navigateSpy}
      />,
    );

    const button = await screen.findByRole("button", {
      name: /accept invitation/i,
    });

    await waitFor(() =>
      expect((button as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(button);
    await expect(
      screen.findByText("This organization is busy right now. Try again."),
    ).resolves.toBeTruthy();
    expect(screen.queryByText(/invalid or no longer available/i)).toBeNull();
    await waitFor(() =>
      expect((button as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(button);
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith(`/${TENANT}`));
  });

  it("a request that cannot reach the server or a navigation that throws shows the server sentence, re-enables Accept, and the next click posts again (guard)", async () => {
    window.history.replaceState(null, "", `/invite/${SELECTOR}#${VERIFIER}`);

    const navigateSpy = vi
      .fn<(path: string) => void>()
      .mockImplementationOnce(() => {
        throw new Error("navigation refused");
      });

    const accepted = () =>
      Response.json({ tenant_id: TENANT, redirectPath: `/${TENANT}` });

    fetchSpy
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(accepted())
      .mockResolvedValueOnce(accepted());
    render(
      <InvitationDoorway
        selector={SELECTOR}
        surfaceName="Mission Control"
        onNavigate={navigateSpy}
      />,
    );
    const button = screen.getByRole("button", { name: "Accept invitation" });
    await waitFor(() => expect(button).toHaveProperty("disabled", false));

    fireEvent.click(button);
    await expect(
      screen.findByText("Could not reach the server. Try again."),
    ).resolves.toBeTruthy();
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(navigateSpy).not.toHaveBeenCalled();

    fireEvent.click(button);
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledOnce());
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    expect(
      screen.getByText("Could not reach the server. Try again."),
    ).toBeTruthy();
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    fireEvent.click(button);
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledTimes(2));
    expect(navigateSpy).toHaveBeenLastCalledWith(`/${TENANT}`);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    await waitFor(() =>
      expect(
        screen.queryByText("Could not reach the server. Try again."),
      ).toBeNull(),
    );
  });

  it("preserves the stripped verifier under React.StrictMode and accepts a verifier added via hashchange", async () => {
    window.history.replaceState(null, "", "/invite/sel-strict#ver-strict");

    const first = render(
      <StrictMode>
        <InvitationDoorway
          selector="sel-strict"
          surfaceName="Mission Control"
        />
      </StrictMode>,
    );

    const button = screen.getByRole("button", { name: "Accept invitation" });
    await waitFor(() =>
      expect((button as HTMLButtonElement).disabled).toBe(false),
    );
    expect(window.location.hash).toBe("");
    first.unmount();

    window.history.replaceState(null, "", "/invite/sel-hash");

    const view = render(
      <StrictMode>
        <InvitationDoorway
          selector="sel-hash"
          surfaceName="Missionary Workspace"
        />
      </StrictMode>,
    );

    const secondBtn = view.getByRole("button", {
      name: "Accept invitation",
    });

    expect((secondBtn as HTMLButtonElement).disabled).toBe(true);
    window.location.hash = "#ver-from-hashchange";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await waitFor(() =>
      expect((secondBtn as HTMLButtonElement).disabled).toBe(false),
    );
    expect(window.location.hash).toBe("");
  });

  it("R16: consumes a verifier stripped before hydration under StrictMode and does not restore it on reload", async () => {
    window.history.replaceState(null, "", `/invite/${SELECTOR}#${VERIFIER}`);
    expect(captureAndStripInviteFragment()).toBe(VERIFIER);
    expect(window.location.hash).toBe("");

    const navigateSpy = vi.fn<() => void>();
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          tenant_id: TENANT,
          redirectPath: `/${TENANT}`,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const first = render(
      <StrictMode>
        <InvitationDoorway
          selector={SELECTOR}
          surfaceName="Mission Control"
          onNavigate={navigateSpy}
        />
      </StrictMode>,
    );

    const button = first.getByRole("button", { name: "Accept invitation" });
    await waitFor(() =>
      expect((button as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(button);
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledOnce());
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(init.body).toBe(
      JSON.stringify({ selector: SELECTOR, verifier: VERIFIER }),
    );
    first.unmount();

    const reloaded = render(
      <InvitationDoorway selector={SELECTOR} surfaceName="Mission Control" />,
    );

    await waitFor(() => {
      expect(reloaded.getByText(/invitation link is incomplete/i)).toBeTruthy();
    });
    expect(
      (
        reloaded.getByRole("button", {
          name: "Accept invitation",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });
});
