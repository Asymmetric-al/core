// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PublishedFeedPane } from "../../../../../../apps/missionary/app/feed/feed-support-ui";
import WorkerFeedPage from "../../../../../../apps/missionary/app/feed/worker-feed-page-client";
import { renderWithDrafts } from "../../../../fixtures/retained-drafts";
import { serveWorkspace } from "../../layout-shell";

const loadError = "Couldn’t load published updates";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("PublishedFeedPane", () => {
  it("keeps request details out of the Published alert on first load and retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const retry = Promise.withResolvers<Response>();
    let publishedReads = 0;
    serveWorkspace("feed-worker", (path) => {
      if (path.startsWith("/api/posts?status=published")) {
        publishedReads += 1;

        if (publishedReads === 1) {
          return Response.json(
            { error: "database unavailable" },
            { status: 503 },
          );
        }

        return publishedReads === 2
          ? retry.promise
          : new Response("invalid JSON");
      }

      if (path.startsWith("/api/posts?status=draft")) {
        return Response.json({ posts: [] });
      }

      if (path === "/api/follower-requests?status=pending") {
        return Response.json({ requests: [] });
      }

      throw new Error(`Unexpected feed request ${path}`);
    });
    renderWithDrafts(<WorkerFeedPage />);

    const panel = within(
      await screen.findByRole("tabpanel", { name: "Published" }),
    );

    const alert = await panel.findByRole("alert");
    expect(alert.textContent).not.toMatch(/503|database unavailable/);
    expect(within(alert).getByRole("heading").textContent).toBe(loadError);

    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(publishedReads).toBe(2);
    const busy = panel.getByRole("button", { name: "Trying again…" });
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      retry.resolve(new Response("invalid JSON"));
      await retry.promise;
    });
    const button = panel.getByRole("button", { name: "Try again" });
    expect(button.getAttribute("aria-disabled")).not.toBe("true");
    const retried = panel.getByRole("alert");
    expect(retried.textContent).not.toMatch(/\/api\/posts|JSON/);
    expect(within(retried).getByRole("heading").textContent).toBe(loadError);

    await act(async () => {
      fireEvent.click(button);
    });
    expect(publishedReads).toBe(3);
    const ready = panel.getByRole("button", { name: "Try again" });
    expect(ready.getAttribute("aria-disabled")).not.toBe("true");
    expect(panel.getByRole("alert").textContent).not.toMatch(
      /\/api\/posts|JSON/,
    );
  });

  it("shows a load error instead of the empty-feed copy", () => {
    render(
      <PublishedFeedPane
        feedError={loadError}
        hasPosts={false}
        isLoading={false}
        onRetry={() => undefined}
      >
        <div>published posts</div>
      </PublishedFeedPane>,
    );

    const alert = within(screen.getByRole("alert"));
    expect(alert.getByRole("heading", { name: loadError })).toBeTruthy();
    expect(alert.getByRole("button", { name: /try again/i })).toBeTruthy();
    expect(screen.queryByText(/no published updates/i)).toBeNull();
    expect(screen.queryByText("published posts")).toBeNull();
  });

  it("explains what belongs in Published and where to find saved drafts", () => {
    render(
      <PublishedFeedPane feedError={null} hasPosts={false} isLoading={false}>
        <div>published posts</div>
      </PublishedFeedPane>,
    );

    expect(
      screen.getByRole("heading", { name: /no published updates/i }),
    ).toBeTruthy();
    expect(
      screen.getByText(/check drafts for updates you’ve saved for later/i),
    ).toBeTruthy();
    expect(screen.queryByText(/partners/i)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(loadError)).toBeNull();
  });

  it("replaces last-good posts with the load error when a later refresh fails (REQ28-Q08)", () => {
    render(
      <PublishedFeedPane feedError={loadError} hasPosts isLoading={false}>
        <div>Hello partners</div>
      </PublishedFeedPane>,
    );

    expect(screen.queryByText("Hello partners")).toBeNull();
    expect(screen.queryByText(/no published updates/i)).toBeNull();
    expect(within(screen.getByRole("alert")).getByText(loadError)).toBeTruthy();
  });
});
