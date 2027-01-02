// @vitest-environment jsdom
import { requiredItem } from "../../helpers/required-item";
import { signOutClientSession } from "@asym/auth/client-session";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, afterEach, assert, expect, test, vi } from "vitest";
import { renderWithDrafts as render } from "../../fixtures/retained-drafts";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { z } from "zod";
import Settings from "../../../../apps/donor/app/(dashboard)/donor-dashboard/settings/page-client";

const fixture = vi.hoisted(() => {
  type GivingPreferences = {
    causes: string[];
    defaultAnonymousToRecipient?: boolean;
  };

  const givingPreferences = (): GivingPreferences => ({
    causes: ["water"],
    defaultAnonymousToRecipient: false,
  });

  return {
    mutateAsync: vi.fn(),
    givingPreferences: givingPreferences(),
  };
});

const client = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});

const key = ["donor", "portal"];
const unexpected: string[] = [];

function snapshot() {
  return {
    profile: {
      displayName: "Fixture Donor",
      email: "fixture@example.test",
      phone: null,
      avatarUrl: null,
    },
    donor: {
      id: "donor",
      status: "active",
      joinedDate: null,
      preferredContact: "email",
      receiptEmailFrequency: "immediate",
      defaultUpdateFrequency: null,
      preferredLanguage: "en",
      doNotContact: false,
      stripeCustomerConfigured: false,
      doNotEmail: false,
      newsOptOut: false,
      givingPreferences: fixture.givingPreferences,
      address: {
        street: "12 Elm St",
        street2: "",
        city: "Portland",
        state: "OR",
        zip: "97201",
        country: "",
      },
    },
  };
}

function DonorSettingsPage() {
  return (
    <QueryClientProvider client={client}>
      <Settings />
    </QueryClientProvider>
  );
}

async function saveSettings(path: string, init?: RequestInit) {
  if (path === "/api/auth/session?profile=1" && init?.method === "GET") {
    return Response.json({
      user: { id: "donor", email: "login@example.test" },
    });
  }

  const body = z.string().safeParse(init?.body);

  if (
    path === "/api/donor/portal" &&
    init?.method === "PATCH" &&
    body.success
  ) {
    const patch = z
      .string()
      .transform((value, context) => {
        try {
          const data: unknown = JSON.parse(value);

          return data;
        } catch {
          context.addIssue({
            code: "custom",
            message: "Invalid settings payload",
          });

          return z.NEVER;
        }
      })
      .pipe(z.record(z.string(), z.json()))
      .safeParse(body.data);

    if (patch.success) {
      try {
        await fixture.mutateAsync(patch.data);

        return Response.json({ saved: true, portal: snapshot() });
      } catch (error) {
        if (
          error instanceof Error &&
          ["Older save failed", "Latest save failed", "Forbidden"].includes(
            error.message,
          )
        ) {
          return Response.json(
            { error: error.message },
            { status: error.message === "Forbidden" ? 403 : 500 },
          );
        }

        unexpected.push("Unexpected save error");
        throw error;
      }
    }
  }

  if (path === "/api/auth/account-closure" && !init?.method) {
    return Response.json({ available: false });
  }

  unexpected.push(`${init?.method} ${path}`);
  throw new Error("Unexpected settings request");
}

beforeEach(() => {
  client.setQueryData(key, snapshot());
  vi.stubGlobal("fetch", saveSettings);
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
  vi.resetAllMocks();
  client.clear();
  assert.deepEqual(unexpected.splice(0), []);

  fixture.givingPreferences = {
    causes: ["water"],
    defaultAnonymousToRecipient: false,
  };
});

test("hides cached profile fields after successful logout (D-18, AL-2671 N6 PR 1: the server clears the HttpOnly cookie, so no browser clean-up follows)", async () => {
  render(<DonorSettingsPage />);
  fireEvent.change(screen.getByRole("textbox", { name: "First name" }), {
    target: { value: "Private edit" },
  });
  await act(async () => {
    await signOutClientSession({
      signOutOnServer: async () => ({ ok: true }),
      logger: { warn: vi.fn<() => void>() },
      redirect: vi.fn<() => void>(),
    });
  });
  expect(screen.queryByRole("textbox", { name: "First name" })).toBeNull();
  expect(screen.queryByText("fixture@example.test")).toBeNull();
  expect(screen.queryByText(/readable draft is kept/i)).toBeNull();
  expect(screen.getByRole("status").textContent).toMatch(/unavailable/i);
});

test("retains profile fields after route eviction without retaining credentials", () => {
  const view = render(<DonorSettingsPage />);
  fireEvent.change(screen.getByRole("textbox", { name: "First name" }), {
    target: { value: "Retained name" },
  });

  for (let route = 1; route <= 5; route += 1) {
    view.rerender(<p>Route {route}</p>);
  }

  view.rerender(<DonorSettingsPage />);
  expect(screen.getByRole("textbox", { name: "First name" })).toHaveProperty(
    "value",
    "Retained name",
  );
});

test("stops unload protection when profile edits return to the saved values", () => {
  render(<DonorSettingsPage />);
  const firstName = screen.getByRole("textbox", { name: "First name" });
  assert.instanceOf(firstName, HTMLInputElement);
  const originalName = firstName.value;
  fireEvent.change(firstName, { target: { value: "Unsaved name" } });
  const dirtyUnload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(dirtyUnload);
  expect(dirtyUnload.defaultPrevented).toBe(true);

  fireEvent.change(firstName, { target: { value: originalName } });
  const cleanUnload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(cleanUnload);
  expect(cleanUnload.defaultPrevented).toBe(false);
});

test("keeps profile edits made while an earlier revision saves", async () => {
  let finish!: () => void;
  fixture.mutateAsync.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  render(<DonorSettingsPage />);
  fireEvent.change(screen.getByRole("textbox", { name: "First name" }), {
    target: { value: "Saving name" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  fireEvent.change(screen.getByRole("textbox", { name: "First name" }), {
    target: { value: "Newer name" },
  });
  await waitFor(() => expect(fixture.mutateAsync).toHaveBeenCalledOnce());
  await act(async () => finish());
  await waitFor(() => expect(client.isMutating()).toBe(0));
  const unload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(true);
  expect(screen.getByRole("textbox", { name: "First name" })).toHaveProperty(
    "value",
    "Newer name",
  );
});

test("announces profile saving and completion while keeping the save action disabled pending", async () => {
  let complete!: () => void;
  fixture.mutateAsync.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        complete = resolve;
      }),
  );
  const view = render(<DonorSettingsPage />);
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(fixture.mutateAsync).toHaveBeenCalledOnce());
  view.rerender(<DonorSettingsPage />);
  expect(screen.getByRole("status").textContent).toBe("Saving…");
  const save = screen.getByRole("button", { name: "Saving…" });
  // A submit button is natively disabled, so Enter in a field cannot submit.
  expect(save.hasAttribute("disabled")).toBe(true);
  fireEvent.click(save);
  expect(fixture.mutateAsync).toHaveBeenCalledOnce();
  await act(async () => {
    complete();
  });
  await waitFor(() => expect(client.isMutating()).toBe(0));
  view.rerender(<DonorSettingsPage />);
  expect(screen.getByRole("status").textContent).toBe("Saved.");
});

// jsdom has no implicit submission; a browser answers Enter in a text field
// by clicking the form's first submit button unless that button is disabled.
function pressEnterIn(field: HTMLInputElement) {
  fireEvent.keyDown(field, { key: "Enter" });

  const defaultButton = [...(field.form?.elements ?? [])].find(
    (element): element is HTMLButtonElement =>
      element instanceof HTMLButtonElement && element.type === "submit",
  );

  if (defaultButton && !defaultButton.disabled) {
    defaultButton.click();
  }
}

test("saves profile details once when Enter is pressed in a field", async () => {
  fixture.mutateAsync.mockResolvedValue(undefined);
  render(<DonorSettingsPage />);

  const firstName = screen.getByRole<HTMLInputElement>("textbox", {
    name: "First name",
  });

  fireEvent.change(firstName, { target: { value: "Entered name" } });

  const save = screen.getByRole<HTMLButtonElement>("button", {
    name: "Save changes",
  });

  expect(save.type).toBe("submit");
  expect(firstName.form).not.toBeNull();
  expect(save.form).toBe(firstName.form);

  pressEnterIn(firstName);
  await waitFor(() => expect(fixture.mutateAsync).toHaveBeenCalledOnce());
  const firstCall = fixture.mutateAsync.mock.calls[0];
  assert.isDefined(firstCall);
  expect(firstCall[0]).toMatchObject({
    firstName: "Entered name",
  });
});

test("keeps focus with the save action while the profile saves", async () => {
  let complete!: () => void;
  fixture.mutateAsync.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        complete = resolve;
      }),
  );
  const view = render(<DonorSettingsPage />);

  const save = screen.getByRole<HTMLButtonElement>("button", {
    name: "Save changes",
  });

  save.focus();
  fireEvent.click(save);
  await waitFor(() => expect(fixture.mutateAsync).toHaveBeenCalledOnce());
  view.rerender(<DonorSettingsPage />);
  expect(save.disabled).toBe(true);
  // Focus parks on the form, so it needs a name to announce.
  expect(document.activeElement).toBe(
    screen.getByRole("form", { name: "Your details" }),
  );
  await act(async () => {
    complete();
  });
  await waitFor(() => expect(client.isMutating()).toBe(0));
  view.rerender(<DonorSettingsPage />);
  expect(save.disabled).toBe(false);
  expect(document.activeElement).toBe(save);
});

test("does not save from Enter while a profile save is pending", async () => {
  const pending = Promise.withResolvers<undefined>();
  fixture.mutateAsync.mockReturnValueOnce(pending.promise);
  render(<DonorSettingsPage />);
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(fixture.mutateAsync).toHaveBeenCalledOnce());
  const enterSave = vi.fn();
  fixture.mutateAsync.mockImplementation(enterSave);

  const firstName = screen.getByRole<HTMLInputElement>("textbox", {
    name: "First name",
  });

  expect(firstName.form).not.toBeNull();
  pressEnterIn(firstName);
  assert.isNotNull(firstName.form);
  fireEvent.submit(firstName.form);
  await act(async () => pending.resolve(undefined));
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(enterSave).not.toHaveBeenCalled();
  expect(fixture.mutateAsync).toHaveBeenCalledOnce();
});

test.each([false, true])(
  "gives profile, email & privacy and security sections keyboard-operated tabs and named panels (desktop=%s)",
  async (desktop) => {
    vi.stubGlobal("innerWidth", desktop ? 1280 : 800);
    render(<DonorSettingsPage />);
    const profile = screen.getByRole("tab", { name: "Profile" });
    expect(profile.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel", { name: "Profile" })).toBeTruthy();
    profile.focus();
    fireEvent.keyDown(profile, { key: desktop ? "ArrowDown" : "ArrowRight" });
    const email = screen.getByRole("tab", { name: "Email & privacy" });
    await waitFor(() => expect(document.activeElement).toBe(email));
    // jsdom has no native Enter-to-click default; activate the focused tab.
    fireEvent.click(email);
    await waitFor(() =>
      expect(
        screen.getByRole("tabpanel", { name: "Email & privacy" }),
      ).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("tab", { name: "Security" }));
    const security = await screen.findByRole("tabpanel", { name: "Security" });
    // Real security controls only: no two-factor or session placeholders.
    expect(
      within(security).getByRole("form", { name: "Change password" }),
    ).toBeTruthy();
    expect(
      within(security).getByRole("button", { name: "Sign out other devices" }),
    ).toBeTruthy();
    expect(within(security).queryByText(/not available/i)).toBeNull();
    expect(within(security).queryByText(/two-factor/i)).toBeNull();
    expect(within(security).queryByText(/contact support/i)).toBeNull();
  },
);

test.each([
  ["no choice is saved", undefined, true],
  ["the donor chose to be named", false, true],
  ["the donor chose not to be named", true, false],
])(
  "the name switch shows how a new gift starts when %s, and says so",
  async (_label, defaultAnonymousToRecipient, shown) => {
    fixture.givingPreferences = {
      causes: ["water"],
      defaultAnonymousToRecipient,
    };
    client.setQueryData(key, snapshot());
    render(<DonorSettingsPage />);
    fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));

    const showName = await screen.findByRole("switch", {
      name: "Show my name on new gifts",
    });

    expect(showName.getAttribute("aria-checked")).toBe(String(shown));

    for (const words of [
      /while signed in starts with this choice, and you can change it at checkout/,
      /Gifts you already gave, and monthly gifts you already started, keep their own choice/,
      /on an earlier gift, ask your organization’s staff/,
      /also applies to missionaries who added you as a partner before you gave to them, and to missionaries whose updates you ask to follow\.$/,
    ]) {
      expect(screen.getByText(words)).toBeTruthy();
    }
  },
);

test("turning the name switch off starts new gifts without the name", async () => {
  fixture.mutateAsync.mockResolvedValue(undefined);
  fixture.givingPreferences = { causes: ["water"] };
  client.setQueryData(key, snapshot());
  render(<DonorSettingsPage />);
  fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));

  const panel = await screen.findByRole("tabpanel", {
    name: "Email & privacy",
  });

  const showName = within(panel).getByRole("switch", {
    name: "Show my name on new gifts",
  });

  expect(showName.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(showName);
  await waitFor(() =>
    expect(fixture.mutateAsync).toHaveBeenCalledWith({
      givingPreferences: {
        defaultAnonymousToRecipient: true,
      },
    }),
  );
});

test("saves a switch's changes in click order, so a slow save can't win", async () => {
  let finishFirst = () => {};

  fixture.mutateAsync
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishFirst = resolve;
        }),
    )
    .mockResolvedValue(undefined);
  render(<DonorSettingsPage />);
  fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));

  const panel = await screen.findByRole("tabpanel", {
    name: "Email & privacy",
  });

  const news = within(panel).getByRole("switch", { name: "News and appeals" });

  fireEvent.click(news);
  fireEvent.click(news);
  await waitFor(() => expect(fixture.mutateAsync).toHaveBeenCalledOnce());
  // The second save waits for the first instead of racing it.
  expect(fixture.mutateAsync).toHaveBeenLastCalledWith({ newsOptOut: true });
  expect(news.getAttribute("aria-checked")).toBe("true");

  finishFirst();
  await waitFor(() => expect(fixture.mutateAsync).toHaveBeenCalledTimes(2));
  expect(fixture.mutateAsync).toHaveBeenLastCalledWith({ newsOptOut: false });
});

test("ignores an older switch failure while the latest choice is saving", async () => {
  const failures: ((error: Error) => void)[] = [];

  const rejectLater = () =>
    new Promise<void>((_resolve, reject) => {
      failures.push(reject);
    });

  fixture.mutateAsync.mockImplementation(rejectLater);
  render(<DonorSettingsPage />);
  fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));

  const panel = await screen.findByRole("tabpanel", {
    name: "Email & privacy",
  });

  const news = within(panel).getByRole("switch", { name: "News and appeals" });
  fireEvent.click(news);
  fireEvent.click(news);
  await waitFor(() => expect(fixture.mutateAsync).toHaveBeenCalledOnce());
  await act(async () =>
    requiredItem(failures, 0)(new Error("Older save failed")),
  );
  await waitFor(() => expect(fixture.mutateAsync).toHaveBeenCalledTimes(2));
  expect(within(panel).queryByRole("alert")).toBeNull();
  expect(news.getAttribute("aria-checked")).toBe("true");
  await act(async () =>
    requiredItem(failures, 1)(new Error("Latest save failed")),
  );
  await within(panel).findByRole("alert");
  expect(within(panel).getByRole("alert").textContent).toContain(
    "Couldn’t save that change",
  );
});

test("preserves privacy save order when the donor leaves and reopens the tab", async () => {
  const finish: (() => void)[] = [];

  const finishLater = () =>
    new Promise<void>((resolve) => {
      finish.push(resolve);
    });

  fixture.mutateAsync.mockImplementation(finishLater);
  render(<DonorSettingsPage />);
  fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));

  const nameSwitch = () =>
    screen.getByRole("switch", {
      name: "Show my name on new gifts",
    });

  fireEvent.click(nameSwitch());
  fireEvent.click(nameSwitch());
  await waitFor(() => expect(fixture.mutateAsync).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("tab", { name: "Profile" }));
  fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));
  fireEvent.click(nameSwitch());
  await act(async () => {});

  // The last choice must join the existing queue, even after a tab round trip.
  expect(fixture.mutateAsync).toHaveBeenCalledOnce();
  await act(async () => requiredItem(finish, 0)());
  await waitFor(() => expect(fixture.mutateAsync).toHaveBeenCalledTimes(2));
  expect(fixture.mutateAsync).toHaveBeenLastCalledWith({
    givingPreferences: {
      defaultAnonymousToRecipient: false,
    },
  });
  await act(async () => requiredItem(finish, 1)());
  await waitFor(() => expect(fixture.mutateAsync).toHaveBeenCalledTimes(3));
  expect(fixture.mutateAsync).toHaveBeenLastCalledWith({
    givingPreferences: {
      defaultAnonymousToRecipient: true,
    },
  });
  await act(async () => requiredItem(finish, 2)());
});

test("saves email and privacy choices as soon as they change", async () => {
  fixture.mutateAsync.mockResolvedValue(undefined);
  render(<DonorSettingsPage />);
  fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));

  const panel = await screen.findByRole("tabpanel", {
    name: "Email & privacy",
  });

  fireEvent.click(
    within(panel).getByRole("switch", { name: "News and appeals" }),
  );
  await waitFor(() =>
    expect(fixture.mutateAsync).toHaveBeenCalledWith({ newsOptOut: true }),
  );

  fireEvent.click(
    within(panel).getByRole("switch", {
      name: "Show my name on new gifts",
    }),
  );
  await waitFor(() =>
    expect(fixture.mutateAsync).toHaveBeenCalledWith({
      givingPreferences: {
        defaultAnonymousToRecipient: true,
      },
    }),
  );
  // Nothing on this tab pretends to control emails no one sends.
  expect(
    within(panel).queryByText(/sms|video stories|monthly statements/i),
  ).toBeNull();
});

test("shows the session login as read-only text even when the donor profile differs", async () => {
  render(<DonorSettingsPage />);
  const email = screen.getByRole("group", { name: "Sign-in email" });
  expect(email.textContent).not.toContain("fixture@example.test");
  await within(email).findByText("login@example.test");
  expect(email.textContent).not.toContain("Receipts go here");
  expect(screen.queryByRole("textbox", { name: "Sign-in email" })).toBeNull();
});

test("keeps unsaved profile edits when the donor checks another tab", async () => {
  vi.stubGlobal("innerWidth", 1280);
  render(<DonorSettingsPage />);
  fireEvent.change(screen.getByLabelText("First name"), {
    target: { value: "Ava" },
  });
  fireEvent.click(screen.getByRole("tab", { name: "Email & privacy" }));
  fireEvent.click(screen.getByRole("tab", { name: "Profile" }));
  await waitFor(() => {
    const firstName = screen.getByLabelText("First name");
    assert.instanceOf(firstName, HTMLInputElement);
    expect(firstName.value).toBe("Ava");
  });
});

test("purges private retained fields after a snapshot read denial", async () => {
  const view = render(<DonorSettingsPage />);
  fireEvent.change(screen.getByRole("textbox", { name: "First name" }), {
    target: { value: "Private name" },
  });
  const query = client.getQueryCache().find({ queryKey: key });
  assert.isDefined(query);
  act(() =>
    query.setState({
      status: "error",
      error: Object.assign(new Error("Forbidden"), { status: 403 }),
    }),
  );
  view.rerender(<DonorSettingsPage />);
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toMatch(/unavailable/i),
  );
  client.setQueryData(key, snapshot());
  view.rerender(<p>Away</p>);
  view.rerender(<DonorSettingsPage />);
  expect(screen.queryByDisplayValue("Private name")).toBeNull();
  expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
});

test("keeps readable edits but blocks resubmission after a mutation denial", async () => {
  fixture.mutateAsync.mockRejectedValueOnce(
    Object.assign(new Error("Forbidden"), { status: 403 }),
  );
  render(<DonorSettingsPage />);
  fireEvent.change(screen.getByRole("textbox", { name: "First name" }), {
    target: { value: "Readable name" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(screen.getByText(/Your profile is read-only/)).toBeTruthy(),
  );
  expect(screen.getByDisplayValue("Readable name")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  expect(fixture.mutateAsync).toHaveBeenCalledOnce();
});
