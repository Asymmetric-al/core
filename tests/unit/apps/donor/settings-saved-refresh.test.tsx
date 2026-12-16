// @vitest-environment jsdom
import {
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

type PortalResponse = Omit<DonorPortalSnapshot, "profile"> & {
  profile: Omit<DonorPortalSnapshot["profile"], "firstName" | "lastName">;
};

function makeSnapshot(): PortalResponse {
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
  };
}

function makeResponse(): { portal: PortalResponse } | { error: string } {
  return { portal: makeSnapshot() };
}

const transport = {
  getStatus: 200,
  getBody: makeResponse(),
  getCalls: 0,
  patchBodies: new Array<unknown>(),
};

async function respond(path: string, init?: RequestInit) {
  if (path !== "/api/donor/portal") {
    throw new Error(`Unexpected route ${path}`);
  }

  if (init?.method === "PATCH") {
    const body: unknown = await new Response(init.body).json();
    transport.patchBodies.push(body);

    return Response.json({
      saved: true,
      portal: null,
      refreshError: "Could not refresh",
    });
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

  transport.getStatus = 200;
  transport.getBody = { portal: makeSnapshot() };
  transport.getCalls = 0;
  transport.patchBodies = [];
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

describe("donor settings committed save when portal refresh fails", () => {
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

    transport.getStatus = 500;
    transport.getBody = { error: "Later failure" };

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
