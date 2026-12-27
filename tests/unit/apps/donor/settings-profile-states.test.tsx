// @vitest-environment jsdom
import { z } from "zod";
import { getQueryClient } from "@asym/database/providers";
import { QueryClientProvider } from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { Mock } from "vitest";
import { assert, beforeEach, afterEach, expect, test, vi } from "vitest";

import DonorSettingsPage from "../../../../apps/donor/app/(dashboard)/donor-dashboard/settings/page-client";
import type { DonorPortalSnapshot } from "@asym/database/hooks";
import { getDemoDonorPortalSnapshot } from "../../../../packages/api/src/donor-portal/demo-snapshot";
import {
  draftTestOwner,
  renderWithDrafts as render,
} from "../../fixtures/retained-drafts";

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
      avatarUrl: fixture.avatarUrl,
    },
    donor: {
      ...portal.donor,
      name: null,
      doNotEmail: false,
      newsOptOut: false,
      givingPreferences: {},
    },
  } satisfies DonorPortalSnapshot;
}

const transport = {
  cache: z.literal("no-store"),
  credentials: z.literal("same-origin"),
};

const portalHeaders = z.strictObject({
  accept: z.literal("application/json"),
  "x-asym-pledge-methods": z.literal("1"),
});

const portalRequest = z.discriminatedUnion("method", [
  z.strictObject({
    ...transport,
    method: z.literal("GET"),
    headers: portalHeaders,
    signal: z.instanceof(AbortSignal).refine((signal) => !signal.aborted),
  }),
  z.strictObject({
    ...transport,
    method: z.literal("PATCH"),
    headers: portalHeaders.extend({
      "content-type": z.literal("application/json"),
    }),
    body: z.string(),
  }),
]);

const profilePatch = z.strictObject({
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  avatarUrl: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
});

type ProfileFixture = {
  isLoading: boolean;
  isPaused: boolean;
  error: Error | null;
  cached: boolean;
  avatarUrl: string | null;
  refetch: Mock<() => Promise<Response>>;
  mutateAsync: Mock<(patch: z.infer<typeof profilePatch>) => Promise<Response>>;
};

const fixture = vi.hoisted<ProfileFixture>(() => ({
  isLoading: false,
  // Offline, a load waits for the connection without fetching.
  isPaused: false,
  error: null,
  // Whether the settings stay cached while the error is set.
  cached: false,
  avatarUrl: null,
  refetch: vi.fn<() => Promise<Response>>(),
  mutateAsync:
    vi.fn<(patch: z.infer<typeof profilePatch>) => Promise<Response>>(),
}));

const queryKey = ["donor", "portal"];
const unexpected: string[] = [];

function page() {
  return (
    <QueryClientProvider client={getQueryClient()}>
      <DonorSettingsPage />
    </QueryClientProvider>
  );
}

function renderPage() {
  const client = getQueryClient();
  client.setQueryDefaults(queryKey, {
    retry: false,
    retryOnMount: false,
    refetchOnMount: false,
  });

  const query = client
    .getQueryCache()
    .build(client, client.defaultQueryOptions({ queryKey }));

  if (fixture.isPaused || fixture.isLoading) {
    client.setQueryDefaults(queryKey, { enabled: false });
    query.setState({
      status: "pending",
      fetchStatus: fixture.isPaused ? "paused" : "fetching",
    });
  } else {
    const data = fixture.error && !fixture.cached ? undefined : snapshot();

    if (data !== undefined) {
      client.setQueryData(queryKey, data);
    }

    if (fixture.error) {
      query.setState({ status: "error", error: fixture.error });
    }
  }

  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    if (path === "/api/auth/session?profile=1" && init.method === "GET") {
      return Response.json({ user: { id: "donor", email: null } });
    }

    try {
      z.literal("/api/donor/portal").parse(path);

      const request = portalRequest.parse({
        ...init,
        headers: Object.fromEntries(new Headers(init.headers)),
      });

      const response =
        request.method === "GET"
          ? await fixture.refetch()
          : await fixture.mutateAsync(
              profilePatch.parse(JSON.parse(request.body)),
            );

      if (response instanceof Response) {
        return response;
      }
    } catch (error) {
      unexpected.push(`${init.method} ${path}: ${String(error)}`);
      throw error;
    }

    unexpected.push(`${init.method} ${path}`);
    throw new Error(`Unexpected request ${path}`);
  });

  return render(page());
}

beforeEach(() => {
  vi.stubGlobal("innerWidth", 800);
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  getQueryClient().setQueryDefaults(queryKey, {});
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }

  vi.resetAllMocks();
  fixture.isLoading = false;
  fixture.isPaused = false;
  fixture.error = null;
  fixture.cached = false;
  fixture.avatarUrl = null;
});

const textbox = (name: string) =>
  screen.getByRole<HTMLInputElement>("textbox", { name });

const emailPanel = () =>
  screen.getByRole("tabpanel", { name: "Email & privacy" });

function describedText(input: HTMLElement) {
  return (input.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.querySelector(`[id="${id}"]`)?.textContent ?? "")
    .join(" ");
}

test("caps the profile fields at the lengths the settings API accepts", () => {
  renderPage();
  // donorPortalPatchSchema: names up to 120 characters, phone up to 80.
  expect(textbox("First name").maxLength).toBe(120);
  expect(textbox("Last name").maxLength).toBe(120);
  expect(textbox("Phone").maxLength).toBe(80);
});

test("ties a missing-name error to its field and moves focus there", async () => {
  renderPage();
  const firstName = textbox("First name");
  const lastName = textbox("Last name");
  expect(firstName.required).toBe(true);
  expect(lastName.required).toBe(false);
  expect(firstName.getAttribute("aria-invalid")).toBeNull();

  fireEvent.change(firstName, { target: { value: "  " } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

  expect(fixture.mutateAsync).not.toHaveBeenCalled();
  expect(firstName.getAttribute("aria-invalid")).toBe("true");
  expect(describedText(firstName)).toBe("First name is required.");
  expect(screen.getAllByText("First name is required.")).toHaveLength(1);
  expect(document.activeElement).toBe(firstName);
  expect(lastName.getAttribute("aria-invalid")).toBeNull();

  // Fixing the field clears its error.
  fireEvent.change(firstName, { target: { value: "Ava" } });
  expect(firstName.getAttribute("aria-invalid")).toBeNull();
  expect(screen.queryByText("First name is required.")).toBeNull();

  const portal = snapshot();
  fixture.mutateAsync.mockResolvedValueOnce(
    Response.json({
      saved: true,
      portal: {
        ...portal,
        profile: {
          ...portal.profile,
          firstName: "Ava",
          lastName: null,
          fullName: "Ava",
          displayName: "Ava",
        },
      },
    }),
  );
  fireEvent.change(lastName, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  expect(lastName.getAttribute("aria-invalid")).toBeNull();
  await waitFor(() =>
    expect(fixture.mutateAsync).toHaveBeenCalledWith({
      firstName: "Ava",
      lastName: "",
    }),
  );
  await waitFor(() =>
    expect(within(profilePanel()).getByRole("status").textContent).toBe(
      "Saved.",
    ),
  );
  expect(fixture.mutateAsync).toHaveBeenCalledOnce();
  expect(textbox("First name").value).toBe("Ava");
  expect(textbox("Last name").value).toBe("");
});

test("shows a read-only profile as read-only instead of discarding edits", async () => {
  fixture.avatarUrl = "https://example.test/ava.jpg";
  fixture.mutateAsync.mockResolvedValueOnce(
    Response.json({ error: "Forbidden" }, { status: 403 }),
  );
  renderPage();
  expect(textbox("First name").readOnly).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(screen.getByText(/Your profile is read-only/)).toBeTruthy(),
  );

  expect(fixture.mutateAsync.mock.calls).toStrictEqual([[{}]]);

  for (const name of ["First name", "Last name", "Phone"]) {
    expect(textbox(name).readOnly).toBe(true);
  }

  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Change photo" })
      .disabled,
  ).toBe(true);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Remove" }).disabled,
  ).toBe(true);
});

test("tells the donor in plain words that a refused save cannot be retried (UI-108)", async () => {
  fixture.mutateAsync.mockResolvedValueOnce(
    Response.json({ error: "Forbidden" }, { status: 403 }),
  );
  renderPage();
  fireEvent.change(textbox("Phone"), { target: { value: "+1 555 0199" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

  await waitFor(() =>
    expect(
      within(profilePanel())
        .getAllByRole("status")
        .map((node) => node.textContent),
    ).toContain(
      "Your profile is read-only. Your changes are still shown here, but they can’t be saved.",
    ),
  );

  expect(within(profilePanel()).getByRole("alert").textContent).toBe(
    "Couldn’t save your changes.",
  );
  expect(textbox("Phone").value).toBe("+1 555 0199");
  expect(profilePanel().textContent).not.toMatch(
    /readable|submitted|try again/i,
  );
});

test("keeps Try again for non-refusal save failures and lets the donor retry (UI-108)", async () => {
  fixture.mutateAsync.mockResolvedValueOnce(
    Response.json({ error: "Unavailable" }, { status: 500 }),
  );
  renderPage();
  fireEvent.change(textbox("Phone"), { target: { value: "+1 555 0199" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

  await waitFor(() =>
    expect(within(profilePanel()).getByRole("alert").textContent).toBe(
      "Couldn’t save your changes. Try again.",
    ),
  );
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Save changes" })
      .disabled,
  ).toBe(false);
});

const SIGN_IN_ENDED =
  "Your sign-in has ended. Copy your changes, then sign in again.";

test("keeps what was typed when a save finds the sign-in has ended, and says what to do", async () => {
  fixture.mutateAsync.mockResolvedValueOnce(
    Response.json({ error: "Unauthorized" }, { status: 401 }),
  );
  renderPage();
  fireEvent.change(textbox("Phone"), { target: { value: "555 0100" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

  await waitFor(() =>
    expect(within(profilePanel()).getByRole("alert").textContent).toBe(
      SIGN_IN_ENDED,
    ),
  );
  expect(textbox("Phone").value).toBe("555 0100");
  expect(textbox("Phone").readOnly).toBe(false);
  expect(fixture.mutateAsync).toHaveBeenCalledOnce();
});

test("keeps what was typed when a refresh finds the sign-in has ended", async () => {
  renderPage();
  fireEvent.change(textbox("Phone"), { target: { value: "555 0100" } });
  fixture.refetch.mockResolvedValueOnce(
    Response.json({ error: "Unauthorized" }, { status: 401 }),
  );
  await act(async () => {
    await getQueryClient().refetchQueries({ queryKey });
  });

  await waitFor(() =>
    expect(within(profilePanel()).getByRole("alert").textContent).toBe(
      SIGN_IN_ENDED,
    ),
  );
  expect(fixture.refetch).toHaveBeenCalledOnce();
  expect(textbox("Phone").value).toBe("555 0100");
});

test("still takes the profile away when a refresh is refused for this account", async () => {
  renderPage();
  fireEvent.change(textbox("Phone"), { target: { value: "555 0100" } });
  fixture.refetch.mockResolvedValueOnce(
    Response.json({ error: "Forbidden" }, { status: 403 }),
  );
  await act(async () => {
    await getQueryClient().refetchQueries({ queryKey });
  });

  await waitFor(() =>
    expect(
      screen.getByText("Your profile is unavailable in this account."),
    ).toBeTruthy(),
  );
  expect(screen.queryByRole("textbox", { name: "Phone" })).toBeNull();
});

test("keeps focus on the photo controls after removing the photo", () => {
  fixture.avatarUrl = "https://example.test/ava.jpg";
  renderPage();
  const remove = screen.getByRole("button", { name: "Remove" });
  act(() => remove.focus());
  fireEvent.click(remove);
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Upload photo" }),
  );
});

test("exposes the loading profile as a named status", () => {
  fixture.isLoading = true;
  renderPage();
  expect(screen.getByRole("status", { name: "Loading profile" })).toBeTruthy();
});

test("shows each settings tab loading, not a blank form or a failure, while a first load waits offline", () => {
  // Nothing has loaded or failed, and nothing is fetching.
  fixture.isPaused = true;
  renderPage();
  expect(screen.getByRole("status", { name: "Loading profile" })).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "First name" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();

  fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));
  expect(
    within(emailPanel()).getByRole("status", {
      name: "Loading email settings",
    }),
  ).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
});

function failToLoad({ cached = false } = {}) {
  fixture.error = new Error("Offline fixture");
  fixture.cached = cached;
  const view = renderPage();
  const retry = screen.getByRole("button", { name: "Try again" });
  act(() => retry.focus());

  return { view, retry };
}

const profilePanel = () => screen.getByRole("tabpanel", { name: "Profile" });

test("keeps focus on Try again while it retries, then in the tab once the settings load", async () => {
  const pending = Promise.withResolvers<Response>();
  fixture.refetch.mockReturnValueOnce(pending.promise);
  const { view, retry } = failToLoad();
  fireEvent.click(retry);
  expect(fixture.refetch).toHaveBeenCalledOnce();

  // With nothing cached, TanStack Query clears the error and loads again; the
  // button stays put instead of giving way to the skeleton.
  fixture.error = null;
  fixture.isLoading = true;
  view.rerender(page());
  const busy = screen.getByRole("button", { name: "Trying again…" });
  expect(busy).toBe(retry);
  expect(busy.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(retry);

  fixture.isLoading = false;
  await act(async () => pending.resolve(Response.json({ portal: snapshot() })));
  expect(screen.queryByRole("button", { name: /Try/ })).toBeNull();
  expect(textbox("First name")).toBeTruthy();
  expect(document.activeElement).toBe(profilePanel());
});

test("shows Try again as busy while it retries over cached settings, and refetches once", async () => {
  const pending = Promise.withResolvers<Response>();
  fixture.refetch.mockReturnValueOnce(pending.promise);
  const { view, retry } = failToLoad({ cached: true });
  fireEvent.click(retry);

  // With settings cached, the error stays set and nothing loads while the
  // retry runs.
  view.rerender(page());
  const busy = screen.getByRole("button", { name: "Trying again…" });
  expect(busy).toBe(retry);
  expect(busy.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(busy);
  fireEvent.click(busy);
  expect(fixture.refetch).toHaveBeenCalledOnce();

  fixture.error = null;
  await act(async () => pending.resolve(Response.json({ portal: snapshot() })));
  expect(textbox("First name")).toBeTruthy();
  expect(document.activeElement).toBe(profilePanel());
});

test("shows the retry as busy in the other tab too, so switching tabs does not refetch twice", async () => {
  const pending = Promise.withResolvers<Response>();
  fixture.refetch.mockReturnValueOnce(pending.promise);
  const { view, retry } = failToLoad({ cached: true });
  fireEvent.click(retry);
  view.rerender(page());

  // Both tabs show the same settings, so they share one retry.
  fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));

  const emailRetry = within(emailPanel()).getByRole("button", {
    name: "Trying again…",
  });

  expect(emailRetry.getAttribute("aria-disabled")).toBe("true");
  act(() => emailRetry.focus());
  fireEvent.click(emailRetry);
  expect(fixture.refetch).toHaveBeenCalledOnce();

  fixture.error = null;
  await act(async () => pending.resolve(Response.json({ portal: snapshot() })));
  expect(
    within(emailPanel()).queryByRole("button", { name: /Try/ }),
  ).toBeNull();
  expect(document.activeElement).toBe(emailPanel());
});

test("keeps focus in the email tab while its Try again runs, then in the tab once the settings load", async () => {
  const pending = Promise.withResolvers<Response>();
  fixture.refetch.mockReturnValueOnce(pending.promise);
  const { view } = failToLoad({ cached: true });
  fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));
  const retry = within(emailPanel()).getByRole("button", { name: "Try again" });
  act(() => retry.focus());
  fireEvent.click(retry);
  expect(fixture.refetch).toHaveBeenCalledOnce();

  view.rerender(page());

  const busy = within(emailPanel()).getByRole("button", {
    name: "Trying again…",
  });

  expect(busy).toBe(retry);
  expect(busy.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(busy);

  fixture.error = null;
  await act(async () => pending.resolve(Response.json({ portal: snapshot() })));
  expect(
    within(emailPanel()).getByRole("switch", { name: "News and appeals" }),
  ).toBeTruthy();
  expect(document.activeElement).toBe(emailPanel());
});

test("returns to Try again and says so again when the retry fails", async () => {
  const pending = Promise.withResolvers<Response>();
  fixture.refetch.mockReturnValueOnce(pending.promise);
  const { retry } = failToLoad({ cached: true });
  const firstAlert = screen.getByRole("alert");
  fireEvent.click(retry);

  fixture.error = new Error("Refused");
  await act(async () =>
    pending.resolve(
      Response.json({ error: fixture.error?.message }, { status: 422 }),
    ),
  );
  const again = screen.getByRole("button", { name: "Try again" });
  expect(again).toBe(retry);
  expect(again.getAttribute("aria-disabled")).not.toBe("true");
  expect(document.activeElement).toBe(again);
  // A new alert, so the failure is announced again.
  const secondAlert = screen.getByRole("alert");
  expect(secondAlert).not.toBe(firstAlert);
  expect(secondAlert.textContent).toBe("We couldn’t load your settings.");

  fixture.refetch.mockResolvedValueOnce(Response.json({ portal: snapshot() }));
  fireEvent.click(again);
  expect(fixture.refetch).toHaveBeenCalledTimes(2);
  fixture.error = null;
  await act(async () => {});
  expect(document.activeElement).toBe(profilePanel());
});

test("moves focus into the tab once a tapped Try again loads the settings", async () => {
  const pending = Promise.withResolvers<Response>();
  fixture.refetch.mockReturnValueOnce(pending.promise);
  failToLoad({ cached: true });
  // A tap on Safari does not focus the button; nothing holds focus.
  const focused = document.activeElement;
  assert.instanceOf(focused, HTMLElement);
  act(() => focused.blur());
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(document.activeElement).toBe(document.body);

  fixture.error = null;
  await act(async () => pending.resolve(Response.json({ portal: snapshot() })));
  expect(textbox("First name")).toBeTruthy();
  expect(document.activeElement).toBe(profilePanel());
});

test("leaves focus alone when the settings recover on their own after a retry that failed again", async () => {
  const pending = Promise.withResolvers<Response>();
  fixture.refetch.mockReturnValueOnce(pending.promise);
  const { view } = failToLoad({ cached: true });
  // A tap on Safari does not focus the button; nothing holds focus.
  const focused = document.activeElement;
  assert.instanceOf(focused, HTMLElement);
  act(() => focused.blur());
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(document.activeElement).toBe(document.body);

  fixture.error = new Error("Refused");
  await act(async () =>
    pending.resolve(
      Response.json({ error: fixture.error?.message }, { status: 422 }),
    ),
  );
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();

  // Later the connection returns and the query refetches by itself.
  fixture.error = null;
  getQueryClient().setQueryData(queryKey, snapshot());
  view.rerender(page());
  expect(textbox("First name")).toBeTruthy();
  expect(document.activeElement).toBe(document.body);
  expect(
    screen
      .getByRole("heading", { level: 1, name: "Settings" })
      .hasAttribute("tabindex"),
  ).toBe(false);
});

test("keeps focus in the tab when the settings recover on their own while Try again has focus", async () => {
  const pending = Promise.withResolvers<Response>();
  fixture.refetch.mockReturnValueOnce(pending.promise);
  const { view, retry } = failToLoad({ cached: true });
  fireEvent.click(retry);
  fixture.error = new Error("Refused");
  await act(async () =>
    pending.resolve(
      Response.json({ error: fixture.error?.message }, { status: 422 }),
    ),
  );
  expect(document.activeElement).toBe(retry);

  // Later the connection returns and the query refetches by itself, removing
  // the button the keyboard is on.
  fixture.error = null;
  getQueryClient().setQueryData(queryKey, snapshot());
  view.rerender(page());
  expect(textbox("First name")).toBeTruthy();
  expect(document.activeElement).toBe(profilePanel());
});

test("keeps the profile form on screen (no Try again) when a background 500 refresh fails over cached settings", () => {
  fixture.cached = true;
  fixture.error = Object.assign(new Error("Server error"), { status: 500 });
  renderPage();

  expect(textbox("First name")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Try again/ })).toBeNull();
});

test("keeps the profile form on screen when a background 401 shows the sign-in-ended message", () => {
  fixture.cached = true;
  fixture.error = Object.assign(new Error("Unauthorized"), { status: 401 });
  renderPage();

  expect(textbox("First name")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Try again/ })).toBeNull();
  expect(screen.getByText(/Your sign-in has ended/)).toBeTruthy();
});

test("clears the editable form on a 403 refusal over cached settings and marks the profile unavailable", () => {
  fixture.cached = true;
  fixture.error = Object.assign(new Error("Forbidden"), { status: 403 });
  renderPage();

  expect(screen.queryByRole("textbox", { name: "First name" })).toBeNull();
  expect(
    within(profilePanel()).getByText(
      "Your profile is unavailable in this account.",
    ),
  ).toBeTruthy();
});

test("Refresh settings joins a background refusal instead of replacing it with a failed read", async () => {
  fixture.cached = true;
  fixture.error = Object.assign(new Error("Server error"), { status: 500 });
  const pending = Promise.withResolvers<Response>();
  fixture.refetch
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(new Response(null, { status: 500 }));
  renderPage();
  const background = getQueryClient().refetchQueries({ queryKey });
  await waitFor(() => expect(fixture.refetch).toHaveBeenCalledOnce());
  fireEvent.click(
    within(profilePanel()).getByRole("button", { name: "Refresh settings" }),
  );
  await act(async () => {
    pending.resolve(Response.json({ error: "Forbidden" }, { status: 403 }));
    await background;
  });
  expect(fixture.refetch).toHaveBeenCalledOnce();
  await waitFor(() =>
    expect(screen.queryByRole("textbox", { name: "First name" })).toBeNull(),
  );
  expect(getQueryClient().getQueryData(queryKey)).toBeUndefined();
});

test("repeated refresh clicks after a confirmed save let a pending 403 withdraw both tabs", async () => {
  const pending = Promise.withResolvers<Response>();
  fixture.mutateAsync.mockResolvedValueOnce(
    Response.json({ saved: true, portal: null, refreshError: "Unavailable" }),
  );
  fixture.refetch
    .mockResolvedValueOnce(new Response(null, { status: 500 }))
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(new Response(null, { status: 500 }));
  renderPage();
  fireEvent.change(textbox("Phone"), { target: { value: "555-0199" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

  const refresh = await within(profilePanel()).findByRole("button", {
    name: "Refresh settings",
  });

  const background = getQueryClient().refetchQueries({ queryKey });
  await waitFor(() => expect(fixture.refetch).toHaveBeenCalledTimes(2));
  fireEvent.click(refresh);
  fireEvent.click(refresh);
  expect(refresh.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));

  const busy = within(emailPanel()).getByRole("button", {
    name: "Refreshing…",
  });

  expect(busy.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(busy);
  await act(async () => {
    pending.resolve(Response.json({ error: "Forbidden" }, { status: 403 }));
    await background;
  });
  await waitFor(() =>
    expect(within(emailPanel()).queryAllByRole("switch")).toHaveLength(0),
  );
  expect(getQueryClient().getQueryData(queryKey)).toBeUndefined();
  fireEvent.click(screen.getByRole("tab", { name: "Profile" }));
  expect(screen.queryByRole("textbox", { name: "Phone" })).toBeNull();
  expect(
    screen.getByText("Your profile is unavailable in this account."),
  ).toBeTruthy();
  expect(fixture.refetch).toHaveBeenCalledTimes(2);
  expect(fixture.mutateAsync).toHaveBeenCalledOnce();
});

test("qualifies cached privacy settings and refreshes either tab without discarding a profile draft", async () => {
  fixture.cached = true;
  fixture.error = Object.assign(new Error("Server error"), { status: 500 });
  fixture.refetch.mockResolvedValueOnce(Response.json({ portal: snapshot() }));
  renderPage();
  fireEvent.change(textbox("First name"), { target: { value: "Unsaved" } });
  expect(
    within(profilePanel()).getByText(/settings may be out of date/i),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));
  expect(
    within(emailPanel()).getByText(/settings may be out of date/i),
  ).toBeTruthy();
  expect(
    within(emailPanel()).getByRole("switch", { name: /Show my name/ }),
  ).toBeTruthy();

  const refresh = within(emailPanel()).getByRole("button", {
    name: "Refresh settings",
  });

  act(() => refresh.focus());
  fireEvent.click(refresh);
  await waitFor(() => expect(fixture.refetch).toHaveBeenCalledOnce());
  await waitFor(() =>
    expect(screen.queryByText(/settings may be out of date/i)).toBeNull(),
  );
  expect(document.activeElement).toBe(emailPanel());
  fireEvent.click(screen.getByRole("tab", { name: "Profile" }));
  expect(textbox("First name").value).toBe("Unsaved");
  expect(fixture.mutateAsync).not.toHaveBeenCalled();
});
