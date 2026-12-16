// @vitest-environment jsdom
import { getQueryClient } from "@asym/database/providers";
import { QueryClientProvider } from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { z } from "zod";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { act } from "react";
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

import { renderWithDrafts as render } from "../../fixtures/retained-drafts";

type DonorState = {
  doNotEmail: boolean;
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
      doNotEmail: false,
      givingPreferences: { defaultAnonymousToRecipient: false },
    },
    calls: [],
  };

  return {
    state,
    reset() {
      state.donor = {
        doNotEmail: false,
        givingPreferences: { defaultAnonymousToRecipient: false },
      };
      state.calls = [];
    },
  };
});

function snapshot() {
  return {
    profile: {
      displayName: "Fixture Donor",
      email: "fixture@example.test",
      phone: null,
      avatarUrl: null,
    },
    donor: {
      ...store.state.donor,
      address: {},
    },
  };
}

const unexpected: string[] = [];

const patchBody = z.strictObject({
  doNotEmail: z.boolean().optional(),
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
    if (path === "/api/donor/portal" && init.method === "PATCH") {
      try {
        const patch = patchBody.parse(JSON.parse(z.string().parse(init.body)));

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
        unexpected.push(String(error));
        throw error;
      }
    }

    unexpected.push(`${init.method} ${path}`);
    throw new Error(`Unexpected request ${path}`);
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
  await act(async () => {
    const call = store.state.calls[0];
    assert.isDefined(call);
    call.resolve();
  });
  await waitFor(() => expect(store.state.calls).toHaveLength(2));
  view.rerender(settings());
  await act(async () => {
    const call1 = store.state.calls[1];
    assert.isDefined(call1);
    call1.resolve();
  });
  view.rerender(settings());

  await waitFor(() => expect(news.getAttribute("aria-checked")).toBe("true"));
  expect(store.state.donor.doNotEmail).toBe(false);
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
  fireEvent.click(showName);

  await waitFor(() => expect(store.state.calls).toHaveLength(1));
  const call2 = store.state.calls[0];
  assert.isDefined(call2);
  expect(call2.patch).toEqual({ doNotEmail: true });
  // The name save waits for the email save instead of racing it.
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  expect(store.state.calls).toHaveLength(1);

  await act(async () => {
    const call3 = store.state.calls[0];
    assert.isDefined(call3);
    call3.resolve();
  });
  await waitFor(() => expect(store.state.calls).toHaveLength(2));
  const call4 = store.state.calls[1];
  assert.isDefined(call4);
  expect(call4.patch).toMatchObject({
    givingPreferences: { defaultAnonymousToRecipient: true },
  });
  await act(async () => {
    const call5 = store.state.calls[1];
    assert.isDefined(call5);
    call5.resolve();
  });
  expect(store.state.donor).toMatchObject({
    doNotEmail: true,
    givingPreferences: { defaultAnonymousToRecipient: true },
  });
});
