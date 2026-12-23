// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { mount, stubServer } from "./review-queue-fixture";

function servePages() {
  const { fetcher, queue, sent } = stubServer();

  const newer = Array.from({ length: 100 }, (_, index) => ({
    ...queue.waiting,
    id: `newer-${index}`,
    title: `Report ${index + 1}`,
    content: null,
    ministry_assignment_id: null,
  }));

  const fail = { next: false };

  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (!url.startsWith("/api/admin/posts?")) {
      return await fetcher(url, init);
    }

    const params = new URL(url, "https://core.test").searchParams;
    const offset = Number(params.get("offset"));
    const limit = Number(params.get("limit"));
    const all = [...newer, queue.waiting, queue.live];

    const rows = all.filter(
      (post) =>
        (!params.has("status") || params.get("status") === post.status) &&
        (!params.has("reviewState") ||
          params.get("reviewState") === post.review_state),
    );

    if (offset === 100 && fail.next) {
      fail.next = false;

      return Response.json({ error: "Page unavailable" }, { status: 503 });
    }

    return Response.json({
      posts: rows.slice(offset, offset + limit),
      total: rows.length,
      stats: { total: all.length, flagged: 0, hidden: 0 },
    });
  });

  return { fail, sent };
}

const button = (name: string) => screen.getByRole("button", { name });

test("a search with no matches still lets staff reach and approve submission 101, then returns to the remaining 100", async () => {
  const { sent } = servePages();
  mount();
  await screen.findByText("Report 1");

  const search = () =>
    screen.getByRole("textbox", { name: "Search loaded updates" });

  fireEvent.change(search(), { target: { value: "Clinic" } });
  expect(screen.getByText("No updates match")).toBeTruthy();
  fireEvent.click(button("Next"));
  await screen.findByText("Clinic opens");
  expect(screen.getByText("1 match.")).toBeTruthy();
  expect(screen.getByText("Showing update 101 of 101.")).toBeTruthy();
  expect(button("Next").getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(button("Approve Clinic opens"));
  await screen.findByText("Showing 1–100 of 100 updates.");
  expect(sent).toEqual([
    {
      url: "/api/admin/posts/waiting/review",
      method: "POST",
      body: { decision: "approve", version: 2 },
    },
  ]);

  const counts = within(
    screen.getByRole("region", { name: "Moderation summary" }),
  );

  expect(counts.getByText("100")).toBeTruthy();
  expect(counts.getByText("102")).toBeTruthy();
  expect(
    screen.getByRole("tab", { name: "Queue" }).getAttribute("aria-selected"),
  ).toBe("true");
  expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
  fireEvent.change(search(), { target: { value: "" } });
  expect(screen.getByText("Report 100")).toBeTruthy();
});

test("All posts retries its own failed page, and both lists can page back independently", async () => {
  const { fail } = servePages();
  mount();
  await screen.findByText("Report 100");
  fireEvent.click(button("Next"));
  await screen.findByText("Clinic opens");
  fireEvent.click(screen.getByRole("tab", { name: "All posts" }));
  await screen.findByText("Showing 1–100 of 102 updates.");
  fail.next = true;
  fireEvent.click(button("Next"));
  await screen.findByText("Page unavailable");
  expect(screen.queryByText("Report 100")).toBeNull();
  expect(screen.queryByText("No updates in this list")).toBeNull();
  expect(
    screen.queryByRole("region", { name: "Moderation summary" }),
  ).toBeNull();
  fireEvent.click(button("Retry posts"));
  await screen.findByText("Showing 101–102 of 102 updates.");
  expect(button("Withdraw Term two begins")).toBeTruthy();
  expect(button("Approve Clinic opens")).toBeTruthy();
  const previous = button("Previous");
  previous.focus();
  fireEvent.click(previous);
  await screen.findByText("Report 1");
  expect(document.activeElement).toBe(button("Previous"));
  fireEvent.click(screen.getByRole("tab", { name: "Queue" }));
  await screen.findByText("Showing update 101 of 101.");
  expect(screen.queryByText("Term two begins")).toBeNull();
  fireEvent.click(button("Previous"));
  await screen.findByText("Showing 1–100 of 101 updates.");
  expect(screen.getByText("Report 100")).toBeTruthy();
});

test("FR-90: approving the only update on the last page leaves focus on the page heading while the list goes back a page", async () => {
  servePages();
  mount();
  await screen.findByText("Report 1");
  fireEvent.click(button("Next"));
  await screen.findByText("Clinic opens");
  const approve = button("Approve Clinic opens");
  approve.focus();
  fireEvent.click(approve);
  await screen.findByText("Showing 1–100 of 100 updates.");
  await waitFor(() =>
    expect(document.activeElement?.textContent).toBe("Moderation"),
  );
  expect(document.activeElement?.tagName).toBe("H1");
});
