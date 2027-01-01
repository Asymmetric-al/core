// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";

import { TaskDialog } from "../../../../packages/missionary/components/task-dialog";

const SESSION = "GET /api/auth/session?profile=1";

const PARTNERS =
  "GET /api/missionary/donors?limit=100&offset=0&view=task-picker";

const signedIn = () =>
  Response.json({
    user: { id: "user-fixture", email: null },
    profile: {
      id: "missionary-fixture",
      user_id: "user-fixture",
      email: null,
      first_name: null,
      last_name: null,
      display_name: null,
      avatar_url: null,
    },
  });

const partnersPage = () =>
  Response.json({
    donors: [
      {
        id: "partner-fixture",
        name: "Jordan Lee",
        email: "jordan@example.test",
        avatar_url: null,
      },
    ],
    hasMore: false,
    nextOffset: null,
  });

const boundary = vi.hoisted(() => ({
  session: vi.fn<() => Promise<Response>>(),
  partners: vi.fn<() => Promise<Response>>(),
  saved: vi.fn<(body: unknown) => void>(),
}));

const unexpected: string[] = [];

beforeEach(() => {
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const request = `${init?.method ?? "GET"} ${path}`;

    if (request === SESSION) {
      return await boundary.session();
    }

    if (request === PARTNERS) {
      return await boundary.partners();
    }

    if (request === "POST /api/missionary/tasks") {
      boundary.saved(await new Response(init?.body).json());

      return Response.json({
        task: {
          id: "task-fixture",
          title: "Call",
          task_type: "call",
          status: "not_started",
          priority: "none",
          sort_key: 1,
          is_auto_generated: false,
          created_at: "2026-12-21T00:00:00Z",
          updated_at: "2026-12-21T00:00:00Z",
        },
      });
    }

    unexpected.push(request);
    throw new Error(request);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  boundary.session.mockReset();
  boundary.partners.mockReset();
  boundary.saved.mockReset();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

const renderDialog = () =>
  render(<TaskDialog open onOpenChange={vi.fn<() => void>()} />);

const picker = () => screen.getByRole("combobox", { name: "Partner" });

const popup = () => {
  const content = document.querySelector('[data-slot="combobox-content"]');
  assert(content instanceof HTMLElement);

  return within(content);
};

const expectPartnerFailureLogged = () =>
  vi
    .spyOn(console, "error")
    .mockImplementation((message: unknown) =>
      expect(message).toBe("Error fetching partners:"),
    );

test.each([
  [
    "signed out (401)",
    () => Response.json({}, { status: 401 }),
    /unavailable in this account/,
  ],
  [
    "answered without a profile",
    () => Response.json({ user: { id: "user-fixture", email: null } }),
    /unavailable in this account/,
  ],
  [
    "failed (500)",
    () => Response.json({}, { status: 500 }),
    /couldn’t load your session/,
  ],
])(
  "UI-110: when the session read is %s, the open picker says it couldn't load partners instead of loading forever or claiming none",
  async (_name, session, notice) => {
    boundary.session.mockImplementation(async () => session());
    renderDialog();
    fireEvent.click(picker());

    await screen.findByText(notice);

    expect(popup().getByText(/Couldn’t load your partners/)).toBeTruthy();
    expect(popup().queryByText(/Loading partners/)).toBeNull();
    expect(popup().queryByText(/No partners found/)).toBeNull();
    expect(screen.getAllByText(/Couldn’t load your partners/)).toHaveLength(1);
    expect(boundary.partners).not.toHaveBeenCalled();
  },
);

test("UI-110: while the session is still being read, the open picker shows its loading row", async () => {
  boundary.session.mockReturnValue(new Promise<Response>(() => {}));
  renderDialog();
  fireEvent.click(picker());

  await screen.findByText(/Checking your session/);

  expect(popup().getByText(/Loading partners/)).toBeTruthy();
  expect(screen.queryByText(/Couldn’t load your partners/)).toBeNull();
});

test("UI-110: a session recovered in the same dialog loads the partners with no stale failure", async () => {
  boundary.session.mockResolvedValueOnce(Response.json({}, { status: 500 }));
  boundary.partners.mockImplementation(async () => partnersPage());
  renderDialog();
  fireEvent.click(picker());
  await screen.findByText(/couldn’t load your session/);
  expect(popup().getByText(/Couldn’t load your partners/)).toBeTruthy();

  boundary.session.mockImplementation(async () => signedIn());
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  await expect(
    popup().findByRole("option", { name: /Jordan Lee/ }),
  ).resolves.toBeTruthy();
  expect(boundary.partners).toHaveBeenCalledOnce();
  expect(screen.queryByText(/Couldn’t load your partners/)).toBeNull();
  expect(screen.queryByText(/couldn’t load your session/)).toBeNull();
});

test("UI-110: a partners read refused with 401 says so in the open picker and recovers with the dialog's Try again", async () => {
  const logged = expectPartnerFailureLogged();
  boundary.session.mockImplementation(async () => signedIn());
  boundary.partners.mockResolvedValueOnce(
    Response.json({ error: "Unauthorized" }, { status: 401 }),
  );
  renderDialog();
  fireEvent.click(picker());
  const retry = await screen.findByRole("button", { name: "Try again" });

  expect(logged).toHaveBeenCalledOnce();
  expect(popup().getByText(/Couldn’t load your partners/)).toBeTruthy();
  expect(popup().queryByText(/No partners found/)).toBeNull();
  expect(popup().queryByText(/Loading partners/)).toBeNull();

  boundary.partners.mockImplementation(async () => partnersPage());
  await act(async () => {
    fireEvent.click(retry);
  });

  await expect(
    popup().findByRole("option", { name: /Jordan Lee/ }),
  ).resolves.toBeTruthy();
  expect(boundary.partners).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(/Couldn’t load your partners/)).toBeNull();
});

test("UI-110: partners that arrive late fill the open picker, and the chosen partner is linked on save", async () => {
  boundary.session.mockImplementation(async () => signedIn());
  const late = Promise.withResolvers<Response>();
  boundary.partners.mockReturnValue(late.promise);
  renderDialog();
  fireEvent.click(picker());
  await waitFor(() => expect(boundary.partners).toHaveBeenCalledOnce());
  expect(popup().getByText(/Loading partners/)).toBeTruthy();

  await act(async () => {
    late.resolve(partnersPage());
  });

  fireEvent.click(await popup().findByRole("option", { name: /Jordan Lee/ }));
  await waitFor(() => expect(picker().textContent).toContain("Jordan Lee"));

  fireEvent.change(screen.getByRole("textbox", { name: /Title/ }), {
    target: { value: "Call Jordan" },
  });
  const save = screen.getByRole("button", { name: "Create Task" });
  await waitFor(() => expect(save).toHaveProperty("disabled", false));
  fireEvent.click(save);
  await waitFor(() => expect(boundary.saved).toHaveBeenCalledOnce());
  expect(boundary.saved.mock.calls[0]?.[0]).toMatchObject({
    donor_id: "partner-fixture",
  });
});

test("UI-110: leaving the optional partner empty saves the task with no partner", async () => {
  boundary.session.mockImplementation(async () => signedIn());
  boundary.partners.mockImplementation(async () => partnersPage());
  renderDialog();
  fireEvent.change(screen.getByRole("textbox", { name: /Title/ }), {
    target: { value: "Write update" },
  });
  const save = screen.getByRole("button", { name: "Create Task" });
  await waitFor(() => expect(save).toHaveProperty("disabled", false));
  fireEvent.click(save);
  await waitFor(() => expect(boundary.saved).toHaveBeenCalledOnce());
  expect(boundary.saved.mock.calls[0]?.[0]).toMatchObject({ donor_id: null });
});

test("UI-110: an empty loaded partners list says No partners found and not a load failure", async () => {
  boundary.session.mockImplementation(async () => signedIn());
  boundary.partners.mockImplementation(async () =>
    Response.json({ donors: [], hasMore: false, nextOffset: null }),
  );
  renderDialog();
  fireEvent.click(picker());

  await waitFor(() => expect(boundary.partners).toHaveBeenCalledOnce());
  await expect(popup().findByText("No partners found.")).resolves.toBeTruthy();
  expect(popup().queryByText(/Couldn’t load your partners/)).toBeNull();
});

test("UI-110: reopening the dialog clears stale partners when the next read fails", async () => {
  const logged = expectPartnerFailureLogged();
  boundary.session.mockImplementation(async () => signedIn());
  boundary.partners.mockResolvedValueOnce(partnersPage());
  const onOpenChange = vi.fn<() => void>();
  const view = render(<TaskDialog open onOpenChange={onOpenChange} />);
  fireEvent.click(picker());
  await expect(
    popup().findByRole("option", { name: /Jordan Lee/ }),
  ).resolves.toBeTruthy();

  view.rerender(<TaskDialog open={false} onOpenChange={onOpenChange} />);

  boundary.partners.mockResolvedValueOnce(
    Response.json({ error: "Unauthorized" }, { status: 401 }),
  );
  view.rerender(<TaskDialog open onOpenChange={onOpenChange} />);
  fireEvent.click(picker());

  await screen.findByRole("button", { name: "Try again" });
  expect(logged).toHaveBeenCalledOnce();
  expect(popup().getByText(/Couldn’t load your partners/)).toBeTruthy();
  expect(popup().queryByRole("option", { name: /Jordan Lee/ })).toBeNull();
});

test.each([
  ["is an empty object", {}],
  ["leaves out the next offset", { donors: [], hasMore: false }],
  [
    "promises more with no next offset",
    { donors: [], hasMore: true, nextOffset: null },
  ],
  [
    "has a next offset in text",
    { donors: [], hasMore: true, nextOffset: "100" },
  ],
  [
    "would read the same page again",
    { donors: [], hasMore: true, nextOffset: 0 },
  ],
])(
  "a partners reply that %s is a load failure with a retry, not an empty list",
  async (_name, body) => {
    const logged = expectPartnerFailureLogged();
    boundary.session.mockImplementation(async () => signedIn());
    boundary.partners
      .mockResolvedValueOnce(Response.json(body))
      .mockImplementation(async () => partnersPage());
    renderDialog();
    fireEvent.click(picker());

    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(logged).toHaveBeenCalledOnce();
    expect(popup().getByText(/Couldn’t load your partners/)).toBeTruthy();
    expect(popup().queryByText(/No partners found/)).toBeNull();
    await act(async () => {
      fireEvent.click(retry);
    });

    await expect(
      popup().findByRole("option", { name: /Jordan Lee/ }),
    ).resolves.toBeTruthy();
  },
);
