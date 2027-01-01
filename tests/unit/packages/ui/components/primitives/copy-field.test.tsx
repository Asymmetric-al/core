// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { CopyField } from "../../../../../../packages/ui/components/primitives/copy-field";

const ADDRESS = "Support-1f0c@in.church.example";

const writeText = vi.fn<(text: string) => Promise<void>>();

const allow = (clipboard: { writeText: typeof writeText } | undefined) =>
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: clipboard,
  });

const spoken: string[] = [];

const listener = new MutationObserver((changes) => {
  const region = document.querySelector('[aria-live="polite"]');
  const heard = region?.textContent;

  if (heard && changes.some(({ target }) => region.contains(target))) {
    spoken.push(heard);
  }
});

const pass = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const pressCopy = async () => {
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: /^(?:Copy|Copied) Forwarding/u }),
    );
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  allow({ writeText });
  spoken.length = 0;
  listener.observe(document.body, { childList: true, subtree: true });
});

afterEach(async () => {
  cleanup();
  await pass(60_000);
  listener.disconnect();
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, "clipboard");
  writeText.mockReset();
});

const open = (value = ADDRESS) =>
  render(<CopyField label="Forwarding address" value={value} />);

test("shows the whole value beside its name, and copies exactly that", async () => {
  writeText.mockResolvedValue();
  open();
  const field = screen.getByRole("group", { name: "Forwarding address" });

  expect(field.textContent).toContain(ADDRESS);

  await pressCopy();

  expect(writeText).toHaveBeenCalledExactlyOnceWith(ADDRESS);
  expect(screen.getByRole("button").textContent).toContain("Copied");

  await pass(3000);

  expect(spoken).toStrictEqual(["Forwarding address copied."]);
  expect(screen.getByRole("button").textContent).not.toContain("Copied");
});

test("speaks a second copy again", async () => {
  writeText.mockResolvedValue();
  open();
  await pressCopy();
  await pass(60_000);
  await pressCopy();
  await pass(3000);

  expect(spoken).toStrictEqual([
    "Forwarding address copied.",
    "Forwarding address copied.",
  ]);
});

test("says nothing is copied until the browser confirms it", async () => {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  writeText.mockReturnValue(promise);
  open();
  await pressCopy();

  expect(screen.getByRole("button").textContent).not.toContain("Copied");

  await act(async () => {
    resolve(undefined);
    await promise;
  });

  expect(screen.getByRole("button").textContent).toContain("Copied");
});

test("claims nothing about a value that came after the copy", async () => {
  writeText.mockResolvedValue();
  const view = open();
  await pressCopy();
  view.rerender(
    <CopyField label="Forwarding address" value="other@in.church.example" />,
  );

  expect(screen.getByRole("button").textContent).not.toContain("Copied");
});

test.each<[string, () => void]>([
  [
    "refuses",
    () => {
      writeText.mockRejectedValue(new DOMException("No", "NotAllowedError"));
    },
  ],
  [
    "has no clipboard for this page",
    () => {
      allow(undefined);
    },
  ],
])(
  "selects the whole value for the person when the browser %s",
  async (_, prepare) => {
    prepare();
    open();
    await pressCopy();
    await pass(3000);

    expect(document.getSelection()?.toString()).toBe(ADDRESS);
    expect(
      screen.getByRole("group", { name: "Forwarding address" }).textContent,
    ).toContain(
      "Your browser didn’t allow copying. The text is selected, so you can copy it with your keyboard or its menu.",
    );
    expect(spoken).toStrictEqual([
      expect.stringContaining("didn’t allow copying"),
    ]);
    expect(screen.getByRole("button").textContent).not.toContain("Copied");
  },
);

test("keeps the lines of a longer text, under a button with its own words", async () => {
  writeText.mockResolvedValue();
  const text = "1. Open the settings.\n2. Add the address.";
  render(
    <CopyField
      action="Copy setup instructions"
      label="Setup instructions"
      multiline
      value={text}
    />,
  );
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Copy setup instructions" }),
    );
  });

  expect(writeText).toHaveBeenCalledExactlyOnceWith(text);
  expect(
    screen.getByRole("group", { name: "Setup instructions" }).textContent,
  ).toContain(text);
});
