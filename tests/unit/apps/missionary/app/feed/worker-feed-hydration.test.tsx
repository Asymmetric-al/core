// @vitest-environment jsdom

import {
  RetainedDraftProvider,
  SessionRetainedDraftProvider,
} from "@asym/ui/hooks";
import { act, within } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { beforeEach, expect, onTestFinished, test } from "vitest";

import WorkerFeed from "../../../../../../apps/missionary/app/feed/worker-feed-page-client";
import { draftTestOwner } from "../../../../fixtures/retained-drafts";
import { serveFeed } from "./worker-feed-fixture";

beforeEach(serveFeed);

async function hydrateFeed(owner: typeof draftTestOwner | null) {
  const container = document.createElement("div");
  container.innerHTML = renderToString(
    <SessionRetainedDraftProvider>
      <WorkerFeed />
    </SessionRetainedDraftProvider>,
  );
  document.body.append(container);
  const feed = within(container);
  expect(
    feed.getByRole("status", { name: "Loading updates", busy: true }),
  ).toBeTruthy();

  const errors: unknown[] = [];

  const root = await act(async () =>
    hydrateRoot(
      container,
      <RetainedDraftProvider owner={owner}>
        <WorkerFeed />
      </RetainedDraftProvider>,
      {
        onRecoverableError(error) {
          errors.push(error);
        },
      },
    ),
  );

  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });

  return { feed, errors };
}

test("hydrates the loading state before showing that updates are unavailable without an owner", async () => {
  const { feed, errors } = await hydrateFeed(null);
  expect(feed.getByRole("status").textContent).toBe(
    "Your updates are unavailable in this account.",
  );
  expect(errors).toEqual([]);
});

test("hydrates the loading state before showing the owner's update composer", async () => {
  const { feed, errors } = await hydrateFeed(draftTestOwner);
  await feed.findByRole(
    "textbox",
    { name: "Update content" },
    { timeout: 5000 },
  );
  expect(errors).toEqual([]);
});
