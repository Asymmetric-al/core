// @vitest-environment jsdom

import "./ui-sdk-strict";

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { StrictMode, useEffect, useState } from "react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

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

function Choice({ onChosen }: { onChosen: () => void }) {
  const announce = useStatusAnnouncer();

  return (
    <button
      type="button"
      onClick={() => {
        onChosen();
        announce("Picture added.");
      }}
    >
      Use this picture
    </button>
  );
}

function Picker() {
  const [isOpen, setIsOpen] = useState(true);

  return isOpen ? (
    <dialog open aria-modal="true">
      <Choice onChosen={() => setIsOpen(false)} />
    </dialog>
  ) : null;
}

const pass = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  spoken = [];
  observer = new MutationObserver((updates) => {
    const region = politeRegions()[0];

    if (
      region?.textContent &&
      updates.some(({ target }) => target === region)
    ) {
      spoken.push(region.textContent);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
});

afterEach(async () => {
  vi.unstubAllGlobals();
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

  it("has a live setting but no status role, because Orca speaks no text that is put into an element with that role", () => {
    render(<Status message="" />);
    const [region] = politeRegions();
    assert(region);
    expect(region.getAttribute("aria-atomic")).toBe("true");
    expect(region.hasAttribute("role")).toBe(false);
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

  it("cancels a pending status without losing the next message", async () => {
    const { result } = renderHook(useStatusAnnouncer);
    const load = new AbortController();
    result.current("Loading", load.signal);
    await pass(50);
    load.abort();
    result.current("Ready");
    await pass(3000);

    expect(spoken).toEqual(["Ready"]);
  });

  it("preserves a status delivered outside the queue while a transient message waits", async () => {
    const { result } = renderHook(useStatusAnnouncer);
    const load = new AbortController();
    result.current("Loading", load.signal);
    await pass(50);
    const [region] = politeRegions();
    assert(region);
    region.replaceChildren("Moved");
    await pass(100);

    expect(region.textContent).toBe("Moved");
    load.abort();
    expect(region.textContent).toBe("Moved");
  });

  it("skips cancelled turns and can speak the same status on a later visit", async () => {
    const first = renderHook(useStatusAnnouncer);
    const second = renderHook(useStatusAnnouncer);
    const load = new AbortController();
    first.result.current("Saved");
    second.result.current("Loading", load.signal);
    first.result.current("Ready");
    await pass(150);
    load.abort();
    await pass(1000);

    expect(spoken).toEqual(["Saved", "Ready"]);
    const again = new AbortController();
    second.result.current("Loading", again.signal);
    await pass(1200);
    expect(spoken).toEqual(["Saved", "Ready", "Loading"]);
    first.result.current("Finished");
    await pass(1000);
    again.abort();
    expect(politeRegions()[0]?.textContent).toBe("Finished");
    expect(politeRegions()).toHaveLength(1);
  });

  it("speaks a waiting status on the page it was said on, even when that page is gone by its turn", async () => {
    const page = document;
    const { result } = renderHook(useStatusAnnouncer);
    result.current("Saved");
    result.current("Published");
    observer?.disconnect();
    vi.stubGlobal("document", undefined);
    await vi.advanceTimersByTimeAsync(3000);

    expect(page.querySelector('[data-ui-sdk-announcer=""]')?.textContent).toBe(
      "Published",
    );
  });

  it("stands in the open modal window before it speaks there, and on the page again afterwards", async () => {
    const page = <Status key="page" message="Page ready" />;

    const withWindow = (message: string) => (
      <>
        {page}
        <dialog open aria-modal="true">
          <Status message={message} />
        </dialog>
        <dialog open aria-modal="true" aria-hidden="true" />
        <dialog aria-modal="true" />
      </>
    );

    const view = render(page);
    await pass(5000);
    expect(politeRegions()[0]?.parentElement).toBe(document.body);

    view.rerender(withWindow(""));
    expect(politeRegions()).toHaveLength(1);
    expect(politeRegions()[0]?.parentElement).toBe(screen.getByRole("dialog"));
    expect(politeRegions()[0]?.textContent).toBe("");

    view.rerender(withWindow("Window ready"));
    await pass(5000);
    expect(spoken).toEqual(["Page ready", "Window ready"]);

    view.rerender(page);
    expect(politeRegions()).toHaveLength(1);
    expect(politeRegions()[0]?.parentElement).toBe(document.body);
  });

  it("speaks on the page what was said as the window closed", async () => {
    render(<Picker />);
    fireEvent.click(screen.getByRole("button", { name: "Use this picture" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await pass(5000);

    expect(spoken).toEqual(["Picture added."]);
    expect(politeRegions()[0]?.parentElement).toBe(document.body);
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
