// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it } from "vitest";

import { PublishedFeedPane } from "../../../../../../apps/missionary/app/feed/feed-support-ui";

afterEach(() => {
  cleanup();
});

describe("PublishedFeedPane", () => {
  it("shows a load error instead of the empty-feed copy", () => {
    render(
      <PublishedFeedPane
        feedError="Failed to load published posts (500)"
        hasPosts={false}
        isLoading={false}
        onRetry={() => undefined}
      >
        <div>published posts</div>
      </PublishedFeedPane>,
    );

    expect(
      screen.getByRole("heading", { name: /couldn't load your feed/i }),
    ).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(
      /failed to load published posts/i,
    );
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
    expect(screen.queryByText(/your feed is empty/i)).toBeNull();
    expect(screen.queryByText("published posts")).toBeNull();
  });

  it("keeps a successful empty feed distinct from a failed load", () => {
    render(
      <PublishedFeedPane feedError={null} hasPosts={false} isLoading={false}>
        <div>published posts</div>
      </PublishedFeedPane>,
    );

    expect(
      screen.getByRole("heading", { name: /your feed is empty/i }),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/couldn't load your feed/i)).toBeNull();
  });

  it("keeps last-good posts visible when a later refresh fails", () => {
    render(
      <PublishedFeedPane
        feedError="Failed to load published posts (500)"
        hasPosts
        isLoading={false}
      >
        <div>Hello partners</div>
      </PublishedFeedPane>,
    );

    expect(screen.getByText("Hello partners")).toBeTruthy();
    expect(screen.queryByText(/your feed is empty/i)).toBeNull();
    expect(screen.queryByText(/couldn't load your feed/i)).toBeNull();
  });
});
