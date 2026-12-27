import { StrictMode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { captureAndStripInviteFragment } from "../../../packages/lib/monitoring/sentry-policy";
import { InvitationDoorway } from "../../../packages/ui/components/auth/InvitationDoorway";

const SELECTOR = "abcdefghijklmnopqrstuvwxyz012345";
const VERIFIER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-abcde";
const TENANT = "00000000-0000-4000-8000-0000000000a1";

describe("InvitationDoorway", () => {
  const fetchSpy = vi.fn<typeof fetch>();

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
      Response.json(
        {
          tenant_id: TENANT,
          redirectPath: `/${TENANT}`,
        },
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
    expect(screen.queryByText(/your signed-in account/i)).toBeNull();
    expect(screen.getByText(/invited email address/i)).toBeTruthy();

    const button = screen.getByRole("button", { name: /accept invitation/i });
    expect(button).toHaveProperty("disabled", false);

    fireEvent.click(button);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledOnce();
    });

    const call = fetchSpy.mock.calls[0];
    assert.isDefined(call);
    const [calledUrl, calledInit] = call;
    assert.isDefined(calledInit);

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

  it.each(["Mission Control", "Missionary Workspace"] as const)(
    "directs new %s users to request an emailed invitation without looking up an account",
    (surfaceName) => {
      window.history.replaceState(null, "", `/invite/${SELECTOR}#${VERIFIER}`);
      render(
        <InvitationDoorway selector={SELECTOR} surfaceName={surfaceName} />,
      );

      expect(
        screen.getByText(/verified the invited email address/i).textContent,
      ).toMatch(
        /ask the person who invited you for a new invitation by email/i,
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it("disables acceptance when the verifier fragment is absent", async () => {
    window.history.replaceState(null, "", `/invite/${SELECTOR}`);
    render(
      <InvitationDoorway selector={SELECTOR} surfaceName="Mission Control" />,
    );

    await waitFor(() => {
      expect(screen.getByText(/invitation link is incomplete/i)).toBeTruthy();
    });
    const button = screen.getByRole("button", { name: /accept invitation/i });
    expect(button).toHaveProperty("disabled", true);
    expect(screen.queryByRole("link", { name: /sign in/i })).toBeNull();
    expect(screen.queryByText(/invited email address/i)).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("distinguishes unauthenticated (401), inactive organization (409), and invalid invitation (403)", async () => {
    window.history.replaceState(null, "", `/invite/${SELECTOR}#${VERIFIER}`);
    fetchSpy
      .mockResolvedValueOnce(
        Response.json(
          {
            code: "UNAUTHENTICATED",
            error: "Sign in to accept this invitation.",
          },
          { status: 401, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        Response.json(
          {
            code: "TENANT_INACTIVE",
            error:
              "This organization is not currently active and cannot accept invitations",
          },
          { status: 409, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        Response.json(
          {
            code: "INVITATION_INVALID",
            error: "Invitation is invalid or no longer available",
          },
          { status: 403, headers: { "content-type": "application/json" } },
        ),
      );

    render(
      <InvitationDoorway selector={SELECTOR} surfaceName="Mission Control" />,
    );

    const button = screen.getByRole("button", { name: /accept invitation/i });
    await waitFor(() => {
      expect(button).toHaveProperty("disabled", false);
    });

    fireEvent.click(button);
    await waitFor(() => {
      expect(
        screen.getByRole("link", { name: "Sign in" }).getAttribute("href"),
      ).toBe(`/login?next=${encodeURIComponent(`/invite/${SELECTOR}`)}`);
    });
    expect(screen.getAllByText(/invited email address/i)).toHaveLength(1);
    expect(screen.getByRole("alert").textContent).toMatch(
      /reopen your full invitation link/i,
    );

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
        Response.json(
          {
            error: "This organization is busy right now. Try again.",
            code: "RETRY",
          },
          { status: 503, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        Response.json(
          { tenant_id: TENANT, redirectPath: `/${TENANT}` },
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    render(
      <InvitationDoorway
        selector={SELECTOR}
        surfaceName="Missionary Workspace"
        onNavigate={navigateSpy}
      />,
    );

    const button = await screen.findByRole("button", {
      name: /accept invitation/i,
    });

    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    fireEvent.click(button);
    await expect(
      screen.findByText("This organization is busy right now. Try again."),
    ).resolves.toBeTruthy();
    expect(screen.queryByText(/invalid or no longer available/i)).toBeNull();
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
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
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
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

    expect(secondBtn).toHaveProperty("disabled", true);
    window.location.hash = "#ver-from-hashchange";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await waitFor(() => expect(secondBtn).toHaveProperty("disabled", false));
    expect(window.location.hash).toBe("");
  });

  it("R16: consumes a verifier stripped before hydration under StrictMode and does not restore it on reload", async () => {
    window.history.replaceState(null, "", `/invite/${SELECTOR}#${VERIFIER}`);
    expect(captureAndStripInviteFragment()).toBe(VERIFIER);
    expect(window.location.hash).toBe("");

    const navigateSpy = vi.fn<() => void>();
    fetchSpy.mockResolvedValueOnce(
      Response.json(
        {
          tenant_id: TENANT,
          redirectPath: `/${TENANT}`,
        },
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
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    fireEvent.click(button);
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledOnce());
    const init = fetchSpy.mock.calls[0]?.[1];
    assert.isDefined(init);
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
      reloaded.getByRole("button", { name: "Accept invitation" }),
    ).toHaveProperty("disabled", true);
  });

  it("fits incomplete invitation feedback to its alert without reserving height and keeps it hidden before hash check", async () => {
    const markup = renderToStaticMarkup(
      <InvitationDoorway selector={SELECTOR} surfaceName="Mission Control" />,
    );

    expect(markup).toContain(
      '<div aria-hidden="true" class="aria-hidden:invisible">',
    );

    window.history.replaceState(null, "", `/invite/${SELECTOR}`);
    render(
      <InvitationDoorway selector={SELECTOR} surfaceName="Mission Control" />,
    );

    const alert = await screen.findByRole("alert");
    const wrapper = alert.parentElement;
    assert.isNotNull(wrapper);
    expect(wrapper.getAttribute("aria-hidden")).toBe("false");
    expect(wrapper.className).not.toContain("min-h-27");
    expect(wrapper.className).not.toContain("sm:min-h-22");
    cleanup();

    window.history.replaceState(null, "", `/invite/${SELECTOR}#${VERIFIER}`);
    render(
      <InvitationDoorway selector={SELECTOR} surfaceName="Mission Control" />,
    );

    const guidance = await screen.findByText(/invited email address/i);
    const reservedWrapper = guidance.parentElement;
    assert.isNotNull(reservedWrapper);
    expect(reservedWrapper.getAttribute("aria-hidden")).toBe("false");
    expect(reservedWrapper.className).toContain("min-h-27");
    expect(reservedWrapper.className).toContain("sm:min-h-22");
  });
});
