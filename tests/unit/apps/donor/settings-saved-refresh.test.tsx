// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DonorPortalSnapshot } from "@asym/database/hooks";

import { renderWithDrafts } from "../../fixtures/retained-drafts";

const { getQueryClient } =
  await import("../../../../packages/database/providers/query-client");

const { QueryProvider } =
  await import("../../../../packages/database/providers/query-provider");

const { default: DonorSettingsPage } =
  await import("../../../../apps/donor/app/(dashboard)/donor-dashboard/settings/page-client");

function makeSnapshot() {
  return {
    profile: {
      id: "profile-1",
      displayName: "Jane Doe",
      email: "jane@example.test",
      phone: null,
      avatarUrl: null,
    },
    donor: {
      id: "donor-1",
      name: null,
      status: "active",
      joinedDate: "2025-01-01",
      preferredContact: "email",
      receiptEmailFrequency: "per_gift",
      defaultUpdateFrequency: "monthly",
      preferredLanguage: "en",
      doNotContact: false,
      doNotEmail: false,
      newsOptOut: false,
      givingPreferences: {
        causes: ["water"],
        defaultAnonymousToRecipient: true,
      },
      address: null,
      stripeCustomerConfigured: false,
    },
    summary: {
      yearToDateCents: 10_000,
      yearToDateByCurrency: [
        { currency: "usd", amountCents: 10_000, amount: 100 },
      ],
      lifetimeGivenCents: 10_000,
      giftCount: 1,
      activeRecurringGiftCount: 0,
      supportedDesignationCount: 1,
      receiptCount: 1,
      statementYears: [2026],
      latestImpactLabel: null,
    },
    donations: [],
    recurringGifts: [],
    paymentMethods: [],
    feedPreferences: {
      showOrgPosts: true,
      showMissionaryPosts: true,
      followOrg: true,
      emailOrgPosts: true,
      emailMissionaryPosts: true,
      pushOrgPosts: false,
      pushMissionaryPosts: false,
    },
  } satisfies DonorPortalSnapshot;
}

type SettingsResponse = { portal: DonorPortalSnapshot } | { error: string };

type SaveResponse =
  | { saved: true; portal: DonorPortalSnapshot }
  | { saved: true; portal: null; refreshError: string };

interface SettingsTransport {
  getStatus: number;
  getBody: SettingsResponse;
  getCalls: number;
  patchBodies: unknown[];
  patchResponse: SaveResponse;
}

function makeTransport(): SettingsTransport {
  return {
    getStatus: 200,
    getBody: { portal: makeSnapshot() },
    getCalls: 0,
    patchBodies: [],
    patchResponse: {
      saved: true,
      portal: null,
      refreshError: "Could not refresh",
    },
  };
}

let transport = makeTransport();

async function respond(path: string, init?: RequestInit) {
  if (path === "/api/auth/session?profile=1" && init?.method === "GET") {
    return Response.json({ user: { id: "donor", email: null } });
  }

  if (path !== "/api/donor/portal") {
    throw new Error(`Unexpected route ${path}`);
  }

  if (init?.method === "PATCH") {
    const body: unknown = await new Response(init.body).json();
    transport.patchBodies.push(body);

    return Response.json(transport.patchResponse);
  }

  transport.getCalls += 1;

  return Response.json(transport.getBody, { status: transport.getStatus });
}

function renderSettings() {
  const queryClient = getQueryClient();

  return {
    queryClient,
    ...renderWithDrafts(
      <QueryProvider>
        <DonorSettingsPage />
      </QueryProvider>,
    ),
  };
}

beforeEach(() => {
  vi.stubGlobal("innerWidth", 800);
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));

  transport = makeTransport();
  vi.stubGlobal("fetch", respond);
  const queryClient = getQueryClient();
  queryClient.clear();
  queryClient.setDefaultOptions({
    queries: {
      ...queryClient.getDefaultOptions().queries,
      retry: false,
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  getQueryClient().clear();
});

describe("partial donor settings", () => {
  it("keeps the loaded profile and retries missing preferences before allowing edits", async () => {
    const snapshot = makeSnapshot();
    transport.getBody = { portal: { profile: snapshot.profile } };
    renderSettings();

    const firstName = await screen.findByRole<HTMLInputElement>("textbox", {
      name: "First name",
    });

    expect(firstName.value).toBe("Jane");
    fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));

    const panel = within(
      screen.getByRole("tabpanel", { name: "Email & privacy" }),
    );

    expect(panel.queryAllByRole("switch")).toHaveLength(0);
    expect(panel.getByRole("alert").textContent).toBe(
      "We couldn’t load your settings.",
    );

    transport.getBody = { portal: snapshot };
    fireEvent.click(panel.getByRole("button", { name: "Try again" }));
    const news = await panel.findByRole("switch", { name: "News and appeals" });
    expect(news.getAttribute("aria-checked")).toBe("true");
    expect(transport.getCalls).toBe(2);
    expect(transport.patchBodies).toEqual([]);
  });

  it("submits only the cleared phone from a profile without donor preferences", async () => {
    const { profile } = makeSnapshot();
    transport.getBody = {
      portal: { profile: { ...profile, phone: "555-0123" } },
    };
    transport.patchResponse = { saved: true, portal: { profile } };
    renderSettings();

    const phone = await screen.findByRole<HTMLInputElement>("textbox", {
      name: "Phone",
    });

    expect(phone.value).toBe("555-0123");
    fireEvent.change(phone, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(transport.patchBodies).toEqual([{ phone: null }]),
    );
  });

  it("keeps loaded preferences available when the profile is missing", async () => {
    const snapshot = makeSnapshot();
    transport.getBody = { portal: { donor: snapshot.donor } };
    renderSettings();

    const profile = within(screen.getByRole("tabpanel", { name: "Profile" }));
    const retry = await profile.findByRole("button", { name: "Try again" });
    expect(profile.queryByRole("textbox", { name: "First name" })).toBeNull();
    expect(profile.queryByRole("button", { name: "Save changes" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));
    expect(
      screen
        .getByRole("switch", { name: "News and appeals" })
        .getAttribute("aria-checked"),
    ).toBe("true");

    fireEvent.click(screen.getByRole("tab", { name: "Profile" }));
    transport.getBody = { portal: snapshot };
    fireEvent.click(retry);

    const firstName = await profile.findByRole<HTMLInputElement>("textbox", {
      name: "First name",
    });

    expect(firstName.value).toBe("Jane");
    expect(transport.getCalls).toBe(2);
    expect(transport.patchBodies).toEqual([]);
  });
});

describe("donor settings committed save when portal refresh fails", () => {
  it.each(["Profile", "Email & privacy"])(
    "refreshes %s after a confirmed save without repeating the change",
    async (name) => {
      renderSettings();
      const phone = await screen.findByRole("textbox", { name: "Phone" });
      transport.getStatus = 500;
      transport.getBody = { error: "Refresh unavailable" };

      const profile = name === "Profile";

      if (profile) {
        fireEvent.change(phone, { target: { value: "555-0199" } });
        fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
      } else {
        fireEvent.click(screen.getByRole("tab", { name }));
        fireEvent.click(
          screen.getByRole("switch", { name: "News and appeals" }),
        );
      }

      const tab = screen.getByRole("tabpanel", { name });
      const panel = within(tab);
      await waitFor(() =>
        expect(panel.getByRole("status").textContent).toBe(
          "Saved, though the page couldn’t refresh your latest details.",
        ),
      );

      const refresh = await panel.findByRole("button", {
        name: "Refresh settings",
      });

      expect(panel.queryByText(/settings may be out of date/i)).toBeNull();
      expect(panel.queryByRole("alert")).toBeNull();
      expect(transport.getCalls).toBe(2);

      const other = profile ? "Email & privacy" : "Profile";
      fireEvent.click(screen.getByRole("tab", { name: other }));
      const otherPanel = within(screen.getByRole("tabpanel", { name: other }));
      expect(otherPanel.getByText(/settings may be out of date/i)).toBeTruthy();

      const otherRefresh = otherPanel.getByRole("button", {
        name: "Refresh settings",
      });

      act(() => otherRefresh.focus());
      fireEvent.click(otherRefresh);
      await otherPanel.findByRole("button", { name: "Refresh settings" });
      expect(document.activeElement).toBe(otherRefresh);
      expect(transport.getCalls).toBe(3);
      fireEvent.click(screen.getByRole("tab", { name }));
      expect(panel.getByRole("status").textContent).toBe(
        "Saved, though the page couldn’t refresh your latest details.",
      );

      const portal = makeSnapshot();
      transport.getStatus = 200;
      transport.getBody = {
        portal: {
          ...portal,
          profile: { ...portal.profile, phone: "555-0199" },
          donor: { ...portal.donor, newsOptOut: true },
        },
      };
      act(() => refresh.focus());
      fireEvent.click(refresh);
      await waitFor(() =>
        expect(panel.getByRole("status").textContent).toBe("Saved."),
      );
      expect(document.activeElement).toBe(tab);
      expect(
        panel.queryByRole("button", { name: "Refresh settings" }),
      ).toBeNull();
      expect(transport.getCalls).toBe(4);
      expect(transport.patchBodies).toEqual([
        profile ? { phone: "555-0199" } : { newsOptOut: true },
      ]);
    },
  );

  it("shows the authorized save of a retained profile after a background 401", async () => {
    const { queryClient } = renderSettings();

    const phone = await screen.findByRole<HTMLInputElement>("textbox", {
      name: "Phone",
    });

    fireEvent.change(phone, { target: { value: "555-0199" } });

    transport.getStatus = 401;
    transport.getBody = { error: "Unauthorized" };
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ["donor", "portal"] });
    });

    const profile = within(screen.getByRole("tabpanel", { name: "Profile" }));
    expect((await profile.findByRole("alert")).textContent).toMatch(
      /sign-in has ended/i,
    );
    expect(queryClient.getQueryData(["donor", "portal"])).toBeUndefined();
    expect(phone.value).toBe("555-0199");

    const portal = makeSnapshot();
    transport.patchResponse = {
      saved: true,
      portal: { ...portal, profile: { ...portal.profile, phone: "555-0199" } },
    };
    fireEvent.click(profile.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(transport.patchBodies).toHaveLength(1));
    expect(transport.patchBodies[0]).toMatchObject({ phone: "555-0199" });
    await waitFor(() =>
      expect(profile.getByRole("status").textContent).toBe("Saved."),
    );
    expect(profile.queryByRole("alert")).toBeNull();
    expect(
      profile.getByRole<HTMLInputElement>("textbox", { name: "Phone" }).value,
    ).toBe("555-0199");
    expect(transport.getCalls).toBe(2);
  });

  it("keeps committed profile changes, avoids TabError, shows status notice, and never reverts name on subsequent save", async () => {
    const { queryClient } = renderSettings();

    const firstName = await screen.findByRole<HTMLInputElement>("textbox", {
      name: "First name",
    });

    const lastName = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Last name",
    });

    expect(firstName.value).toBe("Jane");
    expect(lastName.value).toBe("Doe");

    fireEvent.change(firstName, { target: { value: "Janet" } });
    fireEvent.change(lastName, { target: { value: "Smith" } });

    transport.getStatus = 500;
    transport.getBody = { error: "Refresh unavailable" };

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(transport.patchBodies).toHaveLength(1));
    await waitFor(() => expect(transport.getCalls).toBe(2));
    await waitFor(() =>
      expect(queryClient.getQueryState(["donor", "portal"])?.status).toBe(
        "error",
      ),
    );

    expect(
      screen.queryAllByText("We couldn’t load your settings."),
    ).toHaveLength(0);
    expect(
      screen.queryAllByRole("button", { name: /Try again/i }),
    ).toHaveLength(0);
    expect(screen.queryAllByRole("alert")).toHaveLength(0);

    const profilePanel = screen.getByRole("tabpanel", { name: "Profile" });
    const status = within(profilePanel).getByRole("status");
    expect(status.textContent).toMatch(/saved/i);
    expect(status.textContent).toMatch(/refresh/i);

    expect(
      screen.getByRole<HTMLInputElement>("textbox", { name: "First name" })
        .value,
    ).toBe("Janet");
    expect(
      screen.getByRole<HTMLInputElement>("textbox", { name: "Last name" })
        .value,
    ).toBe("Smith");

    const phone = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Phone",
    });

    fireEvent.change(phone, { target: { value: "555-0199" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(transport.patchBodies).toHaveLength(2));
    expect(transport.patchBodies[0]).toEqual({
      firstName: "Janet",
      lastName: "Smith",
    });
    expect(transport.patchBodies[1]).toEqual({ phone: "555-0199" });
  });

  it("keeps Email & privacy switches updated without TabError and confirms the committed save on refresh failure", async () => {
    const { queryClient } = renderSettings();

    await screen.findByRole("textbox", { name: "First name" });
    fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));

    const panel = await screen.findByRole("tabpanel", {
      name: "Email & privacy",
    });

    const news = within(panel).getByRole("switch", {
      name: "News and appeals",
    });

    const showName = within(panel).getByRole("switch", {
      name: "Show my name to the missionaries I support",
    });

    expect(news.getAttribute("aria-checked")).toBe("true");
    expect(showName.getAttribute("aria-checked")).toBe("false");

    transport.getStatus = 500;
    transport.getBody = { error: "Refresh unavailable" };

    fireEvent.click(news);

    await waitFor(() => expect(transport.patchBodies).toHaveLength(1));
    await waitFor(() => expect(transport.getCalls).toBe(2));
    await waitFor(() =>
      expect(queryClient.getQueryState(["donor", "portal"])?.status).toBe(
        "error",
      ),
    );

    expect(
      within(panel).queryByText("We couldn’t load your settings."),
    ).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: /Try again/i }),
    ).toBeNull();
    expect(within(panel).queryByRole("alert")).toBeNull();

    expect(
      within(panel)
        .getByRole("switch", { name: "News and appeals" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    const status = within(panel).getByRole("status");
    expect(status.textContent).toMatch(/saved/i);
    expect(status.textContent).toMatch(/refresh/i);

    fireEvent.click(
      within(panel).getByRole("switch", {
        name: "Show my name to the missionaries I support",
      }),
    );

    await waitFor(() => expect(transport.patchBodies).toHaveLength(2));
    await waitFor(() =>
      expect(
        within(panel)
          .getByRole("switch", {
            name: "Show my name to the missionaries I support",
          })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(
      within(panel)
        .getByRole("switch", { name: "News and appeals" })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("resets the refresh-failure guard after a successful refetch so a later background failure shows TabError", async () => {
    const { queryClient } = renderSettings();

    const firstName = await screen.findByRole<HTMLInputElement>("textbox", {
      name: "First name",
    });

    const lastName = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Last name",
    });

    fireEvent.change(firstName, { target: { value: "Janet" } });
    fireEvent.change(lastName, { target: { value: "Smith" } });

    transport.getStatus = 500;
    transport.getBody = { error: "Refresh unavailable" };

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(transport.getCalls).toBe(2));
    await waitFor(() =>
      expect(queryClient.getQueryState(["donor", "portal"])?.status).toBe(
        "error",
      ),
    );
    expect(
      screen.queryAllByText("We couldn’t load your settings."),
    ).toHaveLength(0);

    const recovered = makeSnapshot();
    recovered.profile.displayName = "Janet Smith";
    transport.getStatus = 200;
    transport.getBody = { portal: recovered };

    await queryClient.refetchQueries({ queryKey: ["donor", "portal"] });
    await waitFor(() =>
      expect(queryClient.getQueryState(["donor", "portal"])?.status).toBe(
        "success",
      ),
    );
    await waitFor(() =>
      expect(queryClient.getQueryState(["donor", "portal"])?.fetchStatus).toBe(
        "idle",
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("Saved."),
    );
    expect(transport.patchBodies).toHaveLength(1);

    transport.getStatus = 422;
    transport.getBody = { error: "Later refusal" };

    await queryClient.refetchQueries({ queryKey: ["donor", "portal"] });
    await waitFor(() =>
      expect(queryClient.getQueryState(["donor", "portal"])?.status).toBe(
        "error",
      ),
    );

    const profilePanel = screen.getByRole("tabpanel", { name: "Profile" });
    expect(
      within(profilePanel).getByText("We couldn’t load your settings."),
    ).toBeTruthy();
    expect(
      within(profilePanel).getByRole("button", { name: "Try again" }),
    ).toBeTruthy();
  });

  it("does not keep a stale Email & privacy form up when the post-save refetch returns 401", async () => {
    const { queryClient } = renderSettings();

    await screen.findByRole("textbox", { name: "First name" });
    fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));

    const panel = await screen.findByRole("tabpanel", {
      name: "Email & privacy",
    });

    const news = within(panel).getByRole("switch", {
      name: "News and appeals",
    });

    transport.getStatus = 401;
    transport.getBody = { error: "Unauthorized" };

    fireEvent.click(news);

    await waitFor(() => expect(transport.getCalls).toBe(2));
    await waitFor(() =>
      expect(queryClient.getQueryState(["donor", "portal"])?.status).toBe(
        "error",
      ),
    );

    expect(
      within(panel).getByText("We couldn’t load your settings."),
    ).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Try again" }),
    ).toBeTruthy();
    expect(
      within(panel).queryByRole("switch", { name: "News and appeals" }),
    ).toBeNull();
  });
});
