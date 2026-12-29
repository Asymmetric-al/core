// @vitest-environment jsdom

import { toast } from "sonner";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { renderWithDrafts } from "../../../../fixtures/retained-drafts";

const toastId: unknown = expect.any(Number);
let beforeDelete: ReadonlySet<ReturnType<typeof toast.getHistory>[number]>;

const { default: WorkerFeed } =
  await import("../../../../../../apps/missionary/app/feed/worker-feed-page-client");

function post(
  id: string,
  title: string,
  status = "published",
  visibility = "public",
) {
  return {
    id,
    post_type: "Update",
    title,
    content: `<p>${title}</p>`,
    created_at: "2026-11-01T10:00:00.000Z",
    visibility,
    status,
    media: [],
  };
}

function json(status: number, body: unknown) {
  return Response.json(body, {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const fetchMock = vi.fn<typeof fetch>();

const basePublished = [
  post("post-1", "New classroom"),
  post("post-2", "Clean water"),
];

let published = basePublished;

const drafts = [
  post("draft-1", "Harvest plans", "draft"),
  post("draft-2", "Prayer for rain", "draft"),
];

let deleteResponse: () => Promise<Response> = async () => json(200, {});

beforeEach(() => {
  vi.clearAllMocks();
  beforeDelete = new Set(toast.getHistory());
  deleteResponse = async () => json(200, {});
  published = basePublished;
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: () => false,
  }));
  fetchMock.mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";

    if (url.startsWith("/api/posts?status=published")) {
      return json(200, { posts: published });
    }

    if (url.startsWith("/api/posts?status=draft")) {
      return json(200, { posts: drafts });
    }

    if (url.startsWith("/api/follower-requests?")) {
      return json(200, { requests: [] });
    }

    if (url.startsWith("/api/posts/") && method === "DELETE") {
      return await deleteResponse();
    }

    throw new Error(`unexpected ${method} ${url}`);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function actionsFor(title: string) {
  return screen.getByRole("button", { name: `Update actions for ${title}` });
}

async function openDeleteFor(title: string) {
  const trigger = await screen.findByRole("button", {
    name: `Update actions for ${title}`,
  });

  trigger.focus();
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));

  const dialog = await screen.findByRole("alertdialog", {
    name: `Delete ${title}?`,
  });

  return { dialog, trigger };
}

test("keeps the dialog open while deleting, then focuses the next update’s actions", async () => {
  let respond = (_response: Response) => {};

  deleteResponse = () =>
    new Promise<Response>((resolve) => {
      respond = resolve;
    });
  renderWithDrafts(<WorkerFeed />);
  const { dialog } = await openDeleteFor("New classroom");

  const confirm = within(dialog).getByRole("button", { name: "Delete" });
  fireEvent.click(confirm);
  expect(screen.getByRole("alertdialog")).toBe(dialog);
  expect(confirm.textContent).toBe("Deleting…");
  expect(confirm.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(confirm);
  expect(within(dialog).getByRole("status").textContent).toBe(
    "Deleting New classroom…",
  );
  expect(
    within(dialog).getByRole("button", { name: "Keep it" }),
  ).toHaveProperty("disabled", true);

  // Neither a second press nor Escape abandons the delete under way.
  fireEvent.click(confirm);
  fireEvent.keyDown(dialog, { key: "Escape", code: "Escape" });
  expect(screen.getByRole("alertdialog")).toBe(dialog);
  expect(
    fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE"),
  ).toHaveLength(1);

  await act(async () => respond(json(200, {})));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(
    screen.queryByRole("button", { name: "Update actions for New classroom" }),
  ).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(actionsFor("Clean water")),
  );
});

test("keeps delete progress and retry available without private details when the withdrawal refresh fails (REQ28-Q08)", async () => {
  const approved = {
    ...post("post-1", "Team news", "published", "partners_only"),
    review_state: "approved",
  };

  published = [approved];
  const refresh = Promise.withResolvers<Response>();
  const deletion = Promise.withResolvers<Response>();
  deleteResponse = () => deletion.promise;
  renderWithDrafts(<WorkerFeed />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Update actions for Team news" }),
  );
  fetchMock
    .mockResolvedValueOnce(json(200, {}))
    .mockReturnValueOnce(refresh.promise);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Withdraw" }));
  await screen.findByText("Withdrawn");

  const { dialog } = await openDeleteFor("Team news");
  const confirm = within(dialog).getByRole("button", { name: "Delete" });
  fireEvent.click(confirm);
  await act(async () => refresh.resolve(json(500, {})));
  expect(
    screen.getByRole("alertdialog", {
      name: "Delete this update?",
      description: "Deleting an update is permanent.",
    }),
  ).toBe(dialog);
  expect(dialog.textContent).not.toContain("Team news");
  expect(dialog.textContent).not.toContain("approved followers");
  expect(within(dialog).getByRole("status").textContent).toBe(
    "Deleting this update…",
  );
  expect(document.activeElement).toBe(confirm);

  await act(async () => deletion.resolve(json(500, {})));
  expect(within(dialog).getByRole("alert").textContent).toBe(
    "Couldn’t delete that update. Try again.",
  );

  const retry = Promise.withResolvers<Response>();
  deleteResponse = () => retry.promise;
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  expect(
    fetchMock.mock.calls
      .filter(([, init]) => init?.method === "DELETE")
      .map(([url]) => url),
  ).toEqual(["/api/posts/post-1", "/api/posts/post-1"]);
  expect(within(dialog).getByRole("status").textContent).toBe(
    "Deleting this update…",
  );
  await act(async () => retry.resolve(json(200, {})));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(screen.getByText("Couldn’t load published updates")).toBeTruthy();
});

test("reports a failed delete inside the dialog and deletes on retry", async () => {
  deleteResponse = async () => json(500, {});
  renderWithDrafts(<WorkerFeed />);
  const { dialog } = await openDeleteFor("New classroom");

  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  expect((await within(dialog).findByRole("alert")).textContent).toBe(
    "Couldn’t delete that update. Try again.",
  );
  expect(screen.getByRole("alertdialog")).toBe(dialog);
  expect(within(dialog).queryByRole("status")?.textContent ?? "").toBe("");
  expect(
    toast.getHistory().filter((item) => !beforeDelete.has(item)),
  ).not.toContainEqual(expect.objectContaining({ type: "error" }));

  deleteResponse = async () => json(200, {});
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(
    toast.getHistory().filter((item) => !beforeDelete.has(item)),
  ).toContainEqual({
    type: "success",
    title: "Update deleted",
    id: toastId,
    dismissible: true,
  });
});

test("returns focus to the update’s own actions when the delete is kept", async () => {
  renderWithDrafts(<WorkerFeed />);
  const { dialog, trigger } = await openDeleteFor("Clean water");
  fireEvent.click(within(dialog).getByRole("button", { name: "Keep it" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

test("focuses the previous update after deleting the last, then the composer once none are left", async () => {
  renderWithDrafts(<WorkerFeed />);
  let { dialog } = await openDeleteFor("Clean water");
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await waitFor(() =>
    expect(document.activeElement).toBe(actionsFor("New classroom")),
  );

  ({ dialog } = await openDeleteFor("New classroom"));
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Share an update" }),
    ),
  );
});

test("focuses the next draft’s actions after deleting a draft", async () => {
  renderWithDrafts(<WorkerFeed />);
  fireEvent.click(await screen.findByRole("tab", { name: /Drafts/ }));
  const { dialog } = await openDeleteFor("Harvest plans");
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await waitFor(() =>
    expect(document.activeElement).toBe(actionsFor("Prayer for rain")),
  );
});

test("names supporters as the readers who lose a public update", async () => {
  renderWithDrafts(<WorkerFeed />);
  const { dialog } = await openDeleteFor("New classroom");

  expect(
    within(dialog).getByText(
      "Supporters will no longer see it, and its reactions and comments will be lost.",
    ),
  ).toBeTruthy();
});

test("names givers and approved followers as the readers who lose a partners-only update", async () => {
  published = [post("post-3", "Team news", "published", "partners_only")];
  renderWithDrafts(<WorkerFeed />);
  const { dialog } = await openDeleteFor("Team news");

  expect(
    within(dialog).getByText(
      "People who have given to you and approved followers will no longer see it, and its reactions and comments will be lost.",
    ),
  ).toBeTruthy();
});
