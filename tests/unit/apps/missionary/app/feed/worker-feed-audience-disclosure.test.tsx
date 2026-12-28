// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { FeedView, serveFeed } from "./worker-feed-fixture";

beforeEach(serveFeed);

afterEach(cleanup);

function WorkerFeed() {
  const post = {
    title: "Clinic news",
    content: "<p>The clinic is open.</p>",
    visibility: "public",
    created_at: "2026-11-01T10:00:00.000Z",
    updated_at: "2026-11-01T10:00:00.000Z",
  };

  return (
    <FeedView
      project={(feed) => ({
        ...feed,
        drafts: [{ ...post, id: "draft-1", status: "draft" }],
        posts: [{ ...post, id: "post-1", status: "published" }],
      })}
    />
  );
}

async function openAudienceMenu() {
  fireEvent.click(
    await screen.findByRole("button", { name: /Who can see this/ }),
  );

  return await screen.findByRole("menu");
}

test("names who reads each audience in the audience menu", async () => {
  render(<WorkerFeed />);
  await openAudienceMenu();

  expect(
    screen.getAllByRole("menuitemradio").map((item) => item.textContent),
  ).toEqual([
    "Public · supporters",
    "Partners only · givers and approved followers",
  ]);
  expect(screen.queryByText(/only you can see/i)).toBeNull();
});

test.each(["new", "draft", "published"])(
  "qualifies visibility for each audience on a %s update",
  async (source) => {
    vi.stubGlobal("scrollTo", vi.fn());
    render(<WorkerFeed />);

    if (source === "draft") {
      fireEvent.click(screen.getByRole("tab", { name: /^Drafts/ }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Keep writing Clinic news" }),
      );
    } else if (source === "published") {
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Update actions for Clinic news",
        }),
      );
      fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
    }

    const composer = within(
      await screen.findByRole("region", {
        name: source === "new" ? "Share an update" : "Edit update",
      }),
    );

    const publicDescription =
      "Supporters may see this in their Updates feed after publication and approval.";

    expect(composer.getByText(publicDescription)).toBeTruthy();
    expect(composer.queryByText(/once you publish/i)).toBeNull();
    await openAudienceMenu();
    fireEvent.click(
      screen.getByRole("menuitemradio", { name: /^Partners only/ }),
    );

    expect(
      composer.getByText(
        "Only people who have given to you and approved followers may see this in their Updates feed after publication and approval.",
      ),
    ).toBeTruthy();
    expect(composer.queryByText(publicDescription)).toBeNull();
    expect(
      composer.getByRole("button", { name: "Who can see this: Partners only" }),
    ).toBeTruthy();
    expect(screen.queryByText(/only you can see/i)).toBeNull();
  },
);
