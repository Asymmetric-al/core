// @vitest-environment jsdom
import { getQueryClient } from "@asym/database/providers";
import { QueryClientProvider } from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { z } from "zod";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ComponentType } from "react";
import {
  beforeEach,
  afterEach,
  assert,
  beforeAll,
  expect,
  test,
  vi,
} from "vitest";

import type { DonorPortalSnapshot } from "@asym/database/hooks";
import { getDemoDonorPortalSnapshot } from "../../../../packages/api/src/donor-portal/demo-snapshot";
import {
  draftTestOwner,
  renderWithDrafts as render,
} from "../../fixtures/retained-drafts";

import { sessionEndsAndThePersonReturns } from "../../helpers/session-return";
import {
  forgetUnconfirmedChange,
  hasUnconfirmedChange,
} from "@asym/database/session-hold";

type DonorState = {
  newsOptOut: boolean;
  givingPreferences: {
    defaultAnonymousToRecipient: boolean;
  };
};

type PendingCall = {
  patch: Partial<DonorState>;
  resolve: () => void;
};

type StoreState = {
  donor: DonorState;
  calls: PendingCall[];
};

const store = vi.hoisted(() => {
  const state: StoreState = {
    donor: {
      newsOptOut: false,
      givingPreferences: { defaultAnonymousToRecipient: false },
    },
    calls: [],
  };

  return {
    state,
    reset() {
      state.donor = {
        newsOptOut: false,
        givingPreferences: { defaultAnonymousToRecipient: false },
      };
      state.calls = [];
    },
  };
});

function snapshot() {
  const portal = getDemoDonorPortalSnapshot(draftTestOwner.tenantId);

  return {
    ...portal,
    profile: {
      ...portal.profile,
      displayName: "Fixture Donor",
      firstName: "Fixture",
      lastName: "Donor",
      fullName: "Fixture Donor",
      email: "fixture@example.test",
      phone: null,
      avatarUrl: null,
    },
    donor: {
      ...portal.donor,
      name: null,
      ...store.state.donor,
    },
  } satisfies DonorPortalSnapshot;
}

const unexpected: string[] = [];

const patchRequest = z.strictObject({
  method: z.literal("PATCH"),
  cache: z.literal("no-store"),
  credentials: z.literal("same-origin"),
  headers: z.strictObject({
    accept: z.literal("application/json"),
    "content-type": z.literal("application/json"),
    "x-asym-pledge-methods": z.literal("1"),
  }),
  body: z.string(),
});

const patchBody = z.strictObject({
  newsOptOut: z.boolean().optional(),
  givingPreferences: z
    .strictObject({ defaultAnonymousToRecipient: z.boolean() })
    .optional(),
});

function settings() {
  return (
    <QueryClientProvider client={getQueryClient()}>
      <DonorSettingsPage />
    </QueryClientProvider>
  );
}

let DonorSettingsPage: ComponentType;

beforeAll(async () => {
  const module =
    await import("../../../../apps/donor/app/(dashboard)/donor-dashboard/settings/page-client");

  DonorSettingsPage = module.default;
}, 20_000);

beforeEach(() => {
  getQueryClient().setQueryData(["donor", "portal"], snapshot());
  vi.stubGlobal("fetch", (path: string, init: RequestInit = {}) => {
    if (path === "/api/auth/session?profile=1" && init.method === "GET") {
      return Promise.resolve(
        Response.json({ user: { id: "donor", email: null } }),
      );
    }

    try {
      z.literal("/api/donor/portal").parse(path);

      const { body } = patchRequest.parse({
        ...init,
        headers: Object.fromEntries(new Headers(init.headers)),
      });

      const patch = patchBody.parse(JSON.parse(body));

      return new Promise<Response>((resolve) => {
        store.state.calls.push({
          patch,
          resolve: () => {
            store.state.donor = { ...store.state.donor, ...patch };
            resolve(Response.json({ saved: true, portal: snapshot() }));
          },
        });
      });
    } catch (error) {
      unexpected.push(`${init.method} ${path}: ${String(error)}`);
      throw error;
    }
  });
  vi.stubGlobal("innerWidth", 800);
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  store.reset();
  getQueryClient().clear();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

test("serializes repeated email preference flips so the last click wins", async () => {
  const view = render(settings());
  fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));

  const news = await screen.findByRole("switch", {
    name: "News and appeals",
  });

  fireEvent.click(news);
  fireEvent.click(news);

  expect(news.getAttribute("aria-checked")).toBe("true");
  await waitFor(() => expect(store.state.calls).toHaveLength(1));
  expect(getQueryClient().isMutating()).toBe(1);
  await act(async () => {
    const call = store.state.calls[0];
    assert.isDefined(call);
    expect(call.patch).toStrictEqual({ newsOptOut: true });
    call.resolve();
  });
  await waitFor(() => expect(store.state.calls).toHaveLength(2));
  view.rerender(settings());
  await act(async () => {
    const call1 = store.state.calls[1];
    assert.isDefined(call1);
    expect(call1.patch).toStrictEqual({ newsOptOut: false });
    call1.resolve();
  });
  view.rerender(settings());

  await waitFor(() => expect(news.getAttribute("aria-checked")).toBe("true"));
  expect(store.state.donor.newsOptOut).toBe(false);
  expect(screen.getByRole("status").textContent).toBe("Saved.");
  expect(store.state.calls).toHaveLength(2);
});

// Each save answers with the whole donor snapshot, so two preference saves in
// flight at once could land out of order and restore the other's old value.
test("saves different preferences one at a time, in click order", async () => {
  render(settings());
  fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));

  const news = await screen.findByRole("switch", {
    name: "News and appeals",
  });

  const showName = screen.getByRole("switch", {
    name: "Show my name to the missionaries I support",
  });

  fireEvent.click(news);
  await act(async () => {
    fireEvent.click(showName);
  });

  await waitFor(() => expect(store.state.calls).toHaveLength(1));
  const call2 = store.state.calls[0];
  assert.isDefined(call2);
  expect(call2.patch).toEqual({ newsOptOut: true });
  // The name save waits for the email save instead of racing it.
  expect(getQueryClient().isMutating()).toBe(1);
  expect(store.state.calls).toHaveLength(1);

  await act(async () => {
    const call3 = store.state.calls[0];
    assert.isDefined(call3);
    call3.resolve();
  });
  await waitFor(() => expect(store.state.calls).toHaveLength(2));
  const call4 = store.state.calls[1];
  assert.isDefined(call4);
  expect(call4.patch).toStrictEqual({
    givingPreferences: { defaultAnonymousToRecipient: true },
  });
  await act(async () => {
    const call5 = store.state.calls[1];
    assert.isDefined(call5);
    call5.resolve();
  });
  expect(store.state.calls).toHaveLength(2);
  expect(screen.getByRole("status").textContent).toBe("Saved.");
  expect(news.getAttribute("aria-checked")).toBe("false");
  expect(showName.getAttribute("aria-checked")).toBe("false");
  expect(store.state.donor).toMatchObject({
    newsOptOut: true,
    givingPreferences: { defaultAnonymousToRecipient: true },
  });
});

test("does not send a waiting change when the session ended before its turn, and says it was not saved", async () => {
  render(settings());
  fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));

  const news = await screen.findByRole("switch", {
    name: "News and appeals",
  });

  const showName = screen.getByRole("switch", {
    name: "Show my name to the missionaries I support",
  });

  const shown = showName.getAttribute("aria-checked");

  fireEvent.click(news);
  await act(async () => {
    fireEvent.click(showName);
  });
  await waitFor(() => expect(store.state.calls).toHaveLength(1));
  sessionEndsAndThePersonReturns();
  await act(async () => {
    const [first] = store.state.calls;
    assert.isDefined(first);
    first.resolve();
  });
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "Couldn’t save that change. Try again.",
    ),
  );
  expect(store.state.calls).toHaveLength(1);
  expect(hasUnconfirmedChange()).toBe(true);
  expect(showName.getAttribute("aria-checked")).toBe(shown);
  forgetUnconfirmedChange();

  await act(async () => {
    fireEvent.click(showName);
  });
  await waitFor(() => expect(store.state.calls).toHaveLength(2));
  await act(async () => {
    store.state.calls[1]?.resolve();
  });
  expect(hasUnconfirmedChange()).toBe(false);
});

test("keeps the choice made after the return when an older one for the same switch is not sent", async () => {
  render(settings());
  fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));

  const news = await screen.findByRole("switch", {
    name: "News and appeals",
  });

  fireEvent.click(news);
  fireEvent.click(news);
  await waitFor(() => expect(store.state.calls).toHaveLength(1));
  sessionEndsAndThePersonReturns();
  fireEvent.click(news);
  await act(async () => {
    store.state.calls[0]?.resolve();
  });
  await waitFor(() => expect(store.state.calls).toHaveLength(2));

  expect(store.state.calls[1]?.patch).toStrictEqual({ newsOptOut: true });
  expect(news.getAttribute("aria-checked")).toBe("false");
  expect(screen.queryByRole("alert")).toBeNull();

  await act(async () => {
    store.state.calls[1]?.resolve();
  });
  expect(screen.getByRole("status").textContent).toBe("Saved.");
  expect(store.state.calls).toHaveLength(2);
  forgetUnconfirmedChange();
});
