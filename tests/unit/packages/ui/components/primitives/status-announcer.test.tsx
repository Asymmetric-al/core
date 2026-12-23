// @vitest-environment jsdom

import "./ui-sdk-strict";

import { act, cleanup, render, screen } from "@testing-library/react";
import { StrictMode, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SortableList,
  SortableListHandle,
  SortableListItem,
} from "../../../../../../packages/ui/components/primitives/sortable-list";
import { useStatusAnnouncer } from "../../../../../../packages/ui/components/primitives/status-announcer";

const politeRegions = () => [
  ...document.querySelectorAll<HTMLElement>('[aria-live="polite"]'),
];

let spoken: string[] = [];
let observer: MutationObserver | undefined;

function Status({ message }: { message: string }) {
  const announce = useStatusAnnouncer();

  useEffect(() => {
    announce(message);
  });

  return <p>{message}</p>;
}

const pass = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  spoken = [];
  observer = new MutationObserver(() => {
    const text = politeRegions()[0]?.textContent;

    if (text) {
      spoken.push(text);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
});

afterEach(async () => {
  cleanup();
  await pass(60_000);
  observer?.disconnect();
  vi.useRealTimers();
});

describe("useStatusAnnouncer (one shared polite live region)", () => {
  it("has its region on the page before the first message is spoken", () => {
    render(<Status message="" />);

    expect(politeRegions()).toHaveLength(1);
    expect(politeRegions()[0]?.textContent).toBe("");
  });

  it("speaks a status once, and not again while it stays the same", async () => {
    const view = render(<Status message="12 results" />);
    await pass(5000);
    view.rerender(<Status message="12 results" />);
    await pass(5000);

    expect(spoken).toEqual(["12 results"]);

    view.rerender(<Status message="3 results" />);
    await pass(5000);
    view.rerender(<Status message="12 results" />);
    await pass(5000);

    expect(spoken).toEqual(["12 results", "3 results", "12 results"]);
  });

  it("speaks a status once when React runs effects twice", async () => {
    render(
      <StrictMode>
        <Status message="Saved" />
      </StrictMode>,
    );
    await pass(5000);

    expect(spoken).toEqual(["Saved"]);
  });

  it("speaks every one of several statuses that change in the same moment", async () => {
    render(
      <>
        <Status message="First list ready" />
        <Status message="Second list ready" />
        <Status message="Third list ready" />
      </>,
    );
    await pass(10_000);

    expect(spoken).toEqual([
      "First list ready",
      "Second list ready",
      "Third list ready",
    ]);
  });

  it("speaks again after a status was cleared", async () => {
    const view = render(<Status message="Saved" />);
    await pass(5000);
    view.rerender(<Status message="" />);
    view.rerender(<Status message="Saved" />);
    await pass(5000);

    expect(spoken).toEqual(["Saved", "Saved"]);
  });

  it("leaves focus where it is", async () => {
    const view = render(
      <>
        <button type="button">Stay here</button>
        <Status message="Working" />
      </>,
    );

    const button = screen.getByRole("button", { name: "Stay here" });
    button.focus();
    view.rerender(
      <>
        <button type="button">Stay here</button>
        <Status message="Finished" />
      </>,
    );
    await pass(5000);

    expect(spoken).toEqual(["Working", "Finished"]);
    expect(document.activeElement).toBe(button);
  });

  it("shares its one polite region with the shared sortable list", async () => {
    render(
      <>
        <Status message="Ready" />
        <Status message="Also ready" />
        <SortableList aria-label="Fruit" defaultValue={["apple", "pear"]}>
          {({ order }) =>
            order.map((key) => (
              <SortableListItem key={key} value={key}>
                <SortableListHandle aria-label={`Move ${key}`} />
              </SortableListItem>
            ))
          }
        </SortableList>
      </>,
    );
    await pass(5000);

    expect(politeRegions()).toHaveLength(1);
  });
});
