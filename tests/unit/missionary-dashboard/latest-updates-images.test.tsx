// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const { LatestUpdatesCard } =
  await import("../../../packages/missionary/components/home/home-cards");

type Update = Parameters<typeof LatestUpdatesCard>[0]["updates"][number];

const PHOTO = "0b9f8a52-3c1e-4d7a-9e21-5f6a7b8c9d0e";

function update(overrides: Partial<Update>): Update {
  return {
    id: "u1",
    title: "New classroom opens",
    excerpt: "We opened the new classroom.",
    postType: "Story",
    imageUrl: null,
    visibility: "public",
    status: "published",
    createdAt: "2026-11-01T10:00:00.000Z",
    engagementCount: 0,
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubEnv("CORE_APP_BASE_PATH", "/missionary");
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

test("WP7 2a: shows an update's custody picture at the missionary app's own address, unoptimized", () => {
  const { container } = render(
    <LatestUpdatesCard
      updates={[update({ imageUrl: `/api/media/${PHOTO}` })]}
      formatDay={(value) => value}
    />,
  );

  const image = container.querySelector("img");
  expect(image?.getAttribute("src")).toBe(`/missionary/api/media/${PHOTO}`);
  expect(image?.hasAttribute("srcset")).toBe(false);
  expect(image?.hasAttribute("sizes")).toBe(false);
});

test("WP7 2a: shows the update's opening lines, not an old web address", () => {
  const { container } = render(
    <LatestUpdatesCard
      updates={[update({ imageUrl: "https://images.unsplash.com/photo-1" })]}
      formatDay={(value) => value}
    />,
  );

  expect(container.querySelector("img")).toBeNull();
  expect(screen.getByText("We opened the new classroom.")).toBeTruthy();
});

test("with no updates at all, says none has been shared rather than what partners have heard", () => {
  render(<LatestUpdatesCard updates={[]} formatDay={(value) => value} />);

  expect(screen.getByText(/You haven’t shared an update yet\./)).toBeTruthy();
  expect(screen.queryByText(/haven’t heard from you/)).toBeNull();
});

test("when the latest updates loaded are all drafts, says so instead of claiming partners have heard nothing", () => {
  render(
    <LatestUpdatesCard
      updates={[
        update({ id: "d1", status: "draft" }),
        update({ id: "d2", status: "draft" }),
      ]}
      formatDay={(value) => value}
    />,
  );

  expect(screen.getByText("Your latest updates are drafts.")).toBeTruthy();
  expect(screen.queryByText(/haven’t heard from you/)).toBeNull();
  expect(screen.queryByText(/haven’t shared an update/)).toBeNull();
});

test("excludes waiting, rejected, withdrawn, and withheld updates even when status is published", () => {
  render(
    <LatestUpdatesCard
      updates={[
        update({
          id: "waiting",
          title: "Waiting update",
          status: "published",
          reviewState: "submitted",
          workerWithheld: false,
        }),
        update({
          id: "rejected",
          title: "Rejected update",
          status: "published",
          reviewState: "rejected",
          workerWithheld: false,
        }),
        update({
          id: "withdrawn",
          title: "Withdrawn update",
          status: "published",
          reviewState: "withdrawn",
          workerWithheld: false,
        }),
        update({
          id: "withheld",
          title: "Withheld update",
          status: "published",
          reviewState: "approved",
          workerWithheld: true,
        }),
        update({
          id: "unknown-review",
          title: "Unreviewed null state update",
          status: "published",
          reviewState: null,
          workerWithheld: false,
        }),
        update({
          id: "live",
          title: "Live approved update",
          status: "published",
          reviewState: "approved",
          workerWithheld: false,
        }),
      ]}
      formatDay={(value) => value}
    />,
  );

  expect(screen.getByText("Live approved update")).toBeTruthy();
  expect(screen.queryByText("Waiting update")).toBeNull();
  expect(screen.queryByText("Rejected update")).toBeNull();
  expect(screen.queryByText("Withdrawn update")).toBeNull();
  expect(screen.queryByText("Withheld update")).toBeNull();
  expect(screen.queryByText("Unreviewed null state update")).toBeNull();
});

test("when loaded updates mix drafts with held updates, says none are visible to partners yet", () => {
  render(
    <LatestUpdatesCard
      updates={[
        update({ id: "draft", title: "Draft update", status: "draft" }),
        update({
          id: "waiting",
          title: "Waiting update",
          status: "published",
          reviewState: "submitted",
          workerWithheld: false,
        }),
      ]}
      formatDay={(value) => value}
    />,
  );

  expect(
    screen.getByText(
      "None of your latest updates are visible to partners yet.",
    ),
  ).toBeTruthy();
  expect(screen.queryByText("Your latest updates are drafts.")).toBeNull();
});

test("when loaded updates are held by review or restriction, says none are visible to partners yet", () => {
  render(
    <LatestUpdatesCard
      updates={[
        update({
          id: "waiting",
          title: "Waiting update",
          status: "published",
          reviewState: "submitted",
          workerWithheld: false,
        }),
        update({
          id: "withheld",
          title: "Withheld update",
          status: "published",
          reviewState: "approved",
          workerWithheld: true,
        }),
      ]}
      formatDay={(value) => value}
    />,
  );

  expect(
    screen.getByText(
      "None of your latest updates are visible to partners yet.",
    ),
  ).toBeTruthy();
  expect(screen.queryByText("Waiting update")).toBeNull();
  expect(screen.queryByText("Withheld update")).toBeNull();
  expect(screen.queryByText(/haven’t heard from you/)).toBeNull();
  expect(screen.queryByText(/haven’t shared an update/)).toBeNull();
});
