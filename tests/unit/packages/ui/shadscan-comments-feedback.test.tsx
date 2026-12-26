// @vitest-environment jsdom

// Use the UI package's context under Bun's isolated peer graph.
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/ui/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, assert, expect, test, vi } from "vitest";

import { CommentsDialog } from "../../../../packages/ui/components/ministry-update/comments-dialog";
import type {
  EngagementTransport,
  UpdateComment,
} from "../../../../packages/ui/components/ministry-update/engagement-transport";

const clients: QueryClient[] = [];

afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
});

function renderComments(transport: EngagementTransport) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  clients.push(client);

  return render(
    <QueryClientProvider client={client}>
      <CommentsDialog
        updateId="update-1"
        transport={transport}
        open
        onOpenChange={vi.fn<() => void>()}
      />
    </QueryClientProvider>,
  );
}

test("communicates pending comment submission without allowing a duplicate", async () => {
  let accept: (value: { persisted: false }) => void = () => {};

  const addComment = vi.fn(
    () =>
      new Promise<{ persisted: false }>((resolve) => {
        accept = resolve;
      }),
  );

  const transport: EngagementTransport = {
    listComments: vi.fn().mockResolvedValue([]),
    addComment,
    setReaction: vi.fn().mockResolvedValue({ applied: true }),
  };

  renderComments(transport);
  await screen.findByText("No comments yet. Be the first to comment!");
  const input = screen.getByRole("textbox", { name: "Comment text" });
  expect(input.getAttribute("required")).not.toBeNull();
  fireEvent.change(input, { target: { value: "Thanks for the update" } });
  fireEvent.click(screen.getByRole("button", { name: "Send comment" }));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe("Sending comment…"),
  );
  const submit = screen.getByRole("button", { name: "Send comment" });
  expect(submit.hasAttribute("disabled")).toBe(true);
  const form = submit.closest("form");
  assert.isNotNull(form);
  fireEvent.submit(form);
  expect(addComment).toHaveBeenCalledOnce();
  accept({ persisted: false });
  await screen.findByText("Thanks for the update");
});

function pendingPosts() {
  const posts: {
    accept: (value: { persisted: false }) => void;
    fail: (error: Error) => void;
  }[] = [];

  const addComment = vi.fn(
    () =>
      new Promise<{ persisted: false }>((resolve, reject) => {
        posts.push({ accept: resolve, fail: reject });
      }),
  );

  return { posts, addComment };
}

async function composer(addComment: EngagementTransport["addComment"]) {
  renderComments({
    listComments: vi.fn().mockResolvedValue([]),
    addComment,
    setReaction: vi.fn().mockResolvedValue({ applied: true }),
  });
  await screen.findByText("No comments yet. Be the first to comment!");

  const input = screen.getByRole<HTMLInputElement>("textbox", {
    name: "Comment text",
  });

  const form = input.closest("form");
  assert.isNotNull(form);

  return { input, form };
}

test("keeps focus in the composer while a comment posts, then returns it to the cleared input for the next one", async () => {
  const { posts, addComment } = pendingPosts();
  const { input, form } = await composer(addComment);

  // Enter in the input submits; the input and Send disable while it posts.
  input.focus();
  fireEvent.change(input, { target: { value: "Praying for the team" } });
  fireEvent.submit(form);
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe("Sending comment…"),
  );
  expect(input.hasAttribute("disabled")).toBe(true);
  expect(document.activeElement).toBe(form);

  const firstPost = posts[0];
  assert.isDefined(firstPost);
  await act(async () => firstPost.accept({ persisted: false }));
  await screen.findByText("Praying for the team");
  expect(input.hasAttribute("disabled")).toBe(false);
  expect(input.value).toBe("");
  expect(document.activeElement).toBe(input);

  // The same from Send.
  fireEvent.change(input, { target: { value: "And for the clinic" } });
  const send = screen.getByRole("button", { name: "Send comment" });
  send.focus();
  fireEvent.click(send);
  await waitFor(() => expect(document.activeElement).toBe(form));
  const secondPost = posts[1];
  assert.isDefined(secondPost);
  await act(async () => secondPost.accept({ persisted: false }));
  await screen.findByText("And for the clinic");
  expect(input.value).toBe("");
  expect(document.activeElement).toBe(input);
});

test("returns focus to where the comment was sent from when it fails, keeping the text and saying it failed", async () => {
  const toastStart = toast.getHistory().length;
  const notificationId: unknown = expect.any(Number);
  const { posts, addComment } = pendingPosts();
  const { input, form } = await composer(addComment);

  fireEvent.change(input, { target: { value: "Thank you" } });
  const send = screen.getByRole("button", { name: "Send comment" });
  send.focus();
  fireEvent.click(send);
  await waitFor(() => expect(document.activeElement).toBe(form));
  const firstPost = posts[0];
  assert.isDefined(firstPost);
  await act(async () => firstPost.fail(new Error("Offline")));
  await waitFor(() => expect(send.hasAttribute("disabled")).toBe(false));
  expect(toast.getHistory().slice(toastStart)).toContainEqual({
    type: "error",
    title: "Couldn't add your comment. Please try again.",
    dismissible: true,
    id: notificationId,
  });
  expect(input.value).toBe("Thank you");
  expect(document.activeElement).toBe(send);

  input.focus();
  fireEvent.submit(form);
  await waitFor(() => expect(document.activeElement).toBe(form));
  const secondPost = posts[1];
  assert.isDefined(secondPost);
  await act(async () => secondPost.fail(new Error("Offline")));
  await waitFor(() => expect(input.hasAttribute("disabled")).toBe(false));
  expect(
    toast
      .getHistory()
      .slice(toastStart)
      .filter((entry) => "type" in entry && entry.type === "error"),
  ).toHaveLength(2);
  expect(input.value).toBe("Thank you");
  expect(document.activeElement).toBe(input);
});

test("shows a comment fetch failure distinctly from an empty thread and supports retry", async () => {
  const listComments = vi
    .fn()
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValue([]);

  renderComments({ listComments, addComment: vi.fn(), setReaction: vi.fn() });
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Couldn't load comments",
  );
  expect(
    screen.queryByText("No comments yet. Be the first to comment!"),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("No comments yet. Be the first to comment!");
  expect(listComments).toHaveBeenCalledTimes(2);
});

type Attempt = {
  resolve: (rows: UpdateComment[]) => void;
  reject: (error: Error) => void;
};

function deferredComments() {
  const attempts: Attempt[] = [];

  const listComments = vi.fn(
    () =>
      new Promise<UpdateComment[]>((resolve, reject) => {
        attempts.push({ resolve, reject });
      }),
  );

  return { attempts, listComments };
}

const comment: UpdateComment = {
  id: "comment-1",
  content: "Praying for you",
  created_at: "2026-10-03T00:00:00Z",
  user: {
    id: "user-1",
    first_name: "Amara",
    last_name: "Okafor",
    avatar_url: null,
  },
};

test("keeps focus in the dialog through a retry that loads from nothing: the heading while loading, the new Try again on failure", async () => {
  const { attempts, listComments } = deferredComments();
  renderComments({ listComments, addComment: vi.fn(), setReaction: vi.fn() });
  await waitFor(() => expect(attempts).toHaveLength(1));
  const firstAttempt = attempts[0];
  assert.isDefined(firstAttempt);
  await act(async () => firstAttempt.reject(new Error("Offline")));
  const heading = screen.getByRole("heading", { name: "Comments" });

  // With nothing cached the retry shows the spinner, which removes the button.
  const firstRetry = await screen.findByRole("button", { name: "Try again" });
  firstRetry.focus();
  fireEvent.click(firstRetry);
  await screen.findByRole("status", { name: "Loading" });
  expect(document.activeElement).toBe(heading);

  const secondAttempt = attempts[1];
  assert.isDefined(secondAttempt);
  await act(async () => secondAttempt.reject(new Error("Offline")));
  const secondRetry = await screen.findByRole("button", { name: "Try again" });
  expect(document.activeElement).toBe(secondRetry);

  fireEvent.click(secondRetry);
  await screen.findByRole("status", { name: "Loading" });
  expect(document.activeElement).toBe(heading);
  const thirdAttempt = attempts[2];
  assert.isDefined(thirdAttempt);
  await act(async () => thirdAttempt.resolve([comment]));
  await screen.findByText("Praying for you");
  expect(document.activeElement).toBe(heading);
});

test("keeps focus on Try again while a refetch of loaded comments retries, then lands on the heading", async () => {
  const { attempts, listComments } = deferredComments();
  renderComments({ listComments, addComment: vi.fn(), setReaction: vi.fn() });
  await waitFor(() => expect(attempts).toHaveLength(1));
  const firstAttempt = attempts[0];
  assert.isDefined(firstAttempt);
  await act(async () => firstAttempt.resolve([]));
  await screen.findByText("No comments yet. Be the first to comment!");
  const client1 = clients[0];
  assert.isDefined(client1);
  const refetch = client1.refetchQueries();
  await waitFor(() => expect(attempts).toHaveLength(2));
  const secondAttempt = attempts[1];
  assert.isDefined(secondAttempt);
  await act(async () => secondAttempt.reject(new Error("Offline")));

  await refetch;
  const retry = await screen.findByRole("button", { name: "Try again" });
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => expect(retry.getAttribute("aria-disabled")).toBe("true"));
  expect(retry.hasAttribute("disabled")).toBe(false);
  expect(document.activeElement).toBe(retry);
  fireEvent.click(retry);
  expect(listComments).toHaveBeenCalledTimes(3);

  // A failed retry leaves the same button focused and ready again.
  const thirdAttempt = attempts[2];
  assert.isDefined(thirdAttempt);
  await act(async () => thirdAttempt.reject(new Error("Offline")));
  await waitFor(() =>
    expect(retry.getAttribute("aria-disabled")).not.toBe("true"),
  );
  expect(document.activeElement).toBe(retry);
  fireEvent.click(retry);
  await waitFor(() => expect(attempts).toHaveLength(4));
  expect(document.activeElement).toBe(retry);

  const fourthAttempt = attempts[3];
  assert.isDefined(fourthAttempt);
  await act(async () => fourthAttempt.resolve([comment]));
  await screen.findByText("Praying for you");
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "Comments" }),
  );
});

test("keeps the loaded comments and shows the retained notice when a background refresh hits a transient network error", async () => {
  const { attempts, listComments } = deferredComments();

  renderComments({ listComments, addComment: vi.fn(), setReaction: vi.fn() });
  await waitFor(() => expect(attempts).toHaveLength(1));
  const firstAttempt = attempts[0];
  assert.isDefined(firstAttempt);
  await act(async () => firstAttempt.resolve([comment]));
  await screen.findByText("Praying for you");

  const client = clients[0];
  assert.isDefined(client);
  const refetch = client.refetchQueries();
  await waitFor(() => expect(attempts).toHaveLength(2));
  const secondAttempt = attempts[1];
  assert.isDefined(secondAttempt);
  await act(async () => secondAttempt.reject(new TypeError("Network down")));
  await refetch;

  const notice = await screen.findByText(
    "These are the last loaded comments. They may be out of date.",
  );

  expect(notice.closest('[role="status"]')).not.toBeNull();
  expect(screen.getByText("Praying for you")).not.toBeNull();
  expect(screen.queryByText(/Couldn't load comments/)).toBeNull();

  const retry = screen.getByRole("button", { name: "Retry" });
  fireEvent.click(retry);
  await waitFor(() => expect(attempts).toHaveLength(3));
  const thirdAttempt = attempts[2];
  assert.isDefined(thirdAttempt);
  await act(async () =>
    thirdAttempt.resolve([
      { ...comment, id: "comment-2", content: "Fresh reply" },
    ]),
  );
  await screen.findByText("Fresh reply");
  expect(
    screen.queryByText(
      "These are the last loaded comments. They may be out of date.",
    ),
  ).toBeNull();
});

test("clears the loaded comments and shows the full error view when a background refresh is refused", async () => {
  const { attempts, listComments } = deferredComments();

  renderComments({ listComments, addComment: vi.fn(), setReaction: vi.fn() });
  await waitFor(() => expect(attempts).toHaveLength(1));
  const firstAttempt = attempts[0];
  assert.isDefined(firstAttempt);
  await act(async () => firstAttempt.resolve([comment]));
  await screen.findByText("Praying for you");

  const client = clients[0];
  assert.isDefined(client);
  const refetch = client.refetchQueries();
  await waitFor(() => expect(attempts).toHaveLength(2));
  const secondAttempt = attempts[1];
  assert.isDefined(secondAttempt);
  const refused = Object.assign(new Error("Forbidden"), { status: 403 });
  await act(async () => secondAttempt.reject(refused));
  await refetch;

  expect((await screen.findByRole("alert")).textContent).toContain(
    "Couldn't load comments",
  );
  expect(screen.queryByText("Praying for you")).toBeNull();
  expect(
    screen.queryByText(
      "These are the last loaded comments. They may be out of date.",
    ),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();
});

test("keeps refused comments hidden when a retry hits a transient 500 error until a reread succeeds", async () => {
  const { attempts, listComments } = deferredComments();

  renderComments({ listComments, addComment: vi.fn(), setReaction: vi.fn() });
  await waitFor(() => expect(attempts).toHaveLength(1));
  const firstAttempt = attempts[0];
  assert.isDefined(firstAttempt);
  await act(async () => firstAttempt.resolve([comment]));
  await screen.findByText("Praying for you");

  const client = clients[0];
  assert.isDefined(client);
  const refetch = client.refetchQueries();
  await waitFor(() => expect(attempts).toHaveLength(2));
  const secondAttempt = attempts[1];
  assert.isDefined(secondAttempt);
  const notFound = Object.assign(new Error("Not found"), { status: 404 });
  await act(async () => secondAttempt.reject(notFound));
  await refetch;

  expect((await screen.findByRole("alert")).textContent).toContain(
    "Couldn't load comments",
  );
  expect(screen.queryByText("Praying for you")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(attempts).toHaveLength(3));
  const thirdAttempt = attempts[2];
  assert.isDefined(thirdAttempt);
  const transient = Object.assign(new Error("Server error"), { status: 500 });
  await act(async () => thirdAttempt.reject(transient));

  await waitFor(() => {
    expect(
      screen
        .getByRole("button", { name: "Try again" })
        .getAttribute("aria-disabled"),
    ).not.toBe("true");
  });
  expect(screen.getByRole("alert").textContent).toContain(
    "Couldn't load comments",
  );
  expect(screen.queryByText("Praying for you")).toBeNull();
  expect(
    screen.queryByText(
      "These are the last loaded comments. They may be out of date.",
    ),
  ).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(attempts).toHaveLength(4));
  const fourthAttempt = attempts[3];
  assert.isDefined(fourthAttempt);
  await act(async () =>
    fourthAttempt.resolve([
      { ...comment, id: "comment-2", content: "Restored reply" },
    ]),
  );
  await screen.findByText("Restored reply");
});

test("keeps stale comments marked through optimistic submission and rollback", async () => {
  const { posts, addComment } = pendingPosts();

  const listComments = vi
    .fn()
    .mockResolvedValueOnce([comment])
    .mockRejectedValueOnce(new TypeError("Network down"))
    .mockResolvedValueOnce([]);

  renderComments({ listComments, addComment, setReaction: vi.fn() });
  await screen.findByText("Praying for you");
  const client = clients[0];
  assert.isDefined(client);
  await act(async () => {
    await client.refetchQueries();
  });
  const retry = await screen.findByRole("button", { name: "Retry" });
  const input = screen.getByRole("textbox", { name: "Comment text" });
  fireEvent.change(input, { target: { value: "A pending reply" } });
  fireEvent.click(screen.getByRole("button", { name: "Send comment" }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(screen.getByRole("button", { name: "Retry" })).toBe(retry);
  const pending = posts[0];
  assert.isDefined(pending);
  await act(async () => pending.fail(new Error("Could not send")));
  await waitFor(() => expect(input.hasAttribute("disabled")).toBe(false));
  expect(screen.getByText("Praying for you")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Retry" })).toBe(retry);
  fireEvent.click(retry);
  await screen.findByText("No comments yet. Be the first to comment!");
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});

test("keeps a previously empty thread distinguishable from a failed first load", async () => {
  const listComments = vi
    .fn()
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new TypeError("Offline"));

  renderComments({ listComments, addComment: vi.fn(), setReaction: vi.fn() });
  await screen.findByText("No comments yet. Be the first to comment!");
  const client = clients[0];
  assert.isDefined(client);
  await act(async () => {
    await client.refetchQueries();
  });
  await screen.findByRole("button", { name: "Retry" });
  expect(screen.queryByText(/Couldn't load comments/)).toBeNull();
});
