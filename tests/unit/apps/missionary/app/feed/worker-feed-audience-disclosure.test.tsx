// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { FeedView, serveFeed } from "./worker-feed-fixture";

beforeEach(serveFeed);

afterEach(cleanup);

function WorkerFeed() {
  return <FeedView project={(feed) => feed} />;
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
    "Public · shown in supporters’ Updates feeds",
    "Partners only · supporters whose follow request you approved",
  ]);
  expect(screen.queryByText(/only you can see/i)).toBeNull();
});

test("describes a public update's readers in the composer", async () => {
  render(<WorkerFeed />);

  await expect(
    screen.findByText("Supporters see it in their Updates feed."),
  ).resolves.toBeTruthy();
});

test("describes a partners-only update's readers in the composer", async () => {
  render(<WorkerFeed />);
  await openAudienceMenu();
  fireEvent.click(
    screen.getByRole("menuitemradio", { name: /^Partners only/ }),
  );

  await expect(
    screen.findByText(
      "Only supporters whose follow request you approved see it in their Updates feed.",
    ),
  ).resolves.toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Who can see this: Partners only" }),
  ).toBeTruthy();
  expect(screen.queryByText(/only you can see/i)).toBeNull();
});
