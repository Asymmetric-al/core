// @vitest-environment jsdom

import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import {
  closeStudio,
  connectStudio,
  openStudioEditor,
  pass,
} from "./web-studio-payload-editor";

beforeAll(() => {
  const methods = ["showPopover", "hidePopover"].filter(
    (method) => !(method in HTMLElement.prototype),
  );

  for (const method of methods) {
    Object.defineProperty(HTMLElement.prototype, method, {
      configurable: true,
      value: vi.fn(),
    });
  }

  return () => {
    for (const method of methods) {
      Reflect.deleteProperty(HTMLElement.prototype, method);
    }
  };
});

beforeEach(() => {
  connectStudio();
});

afterEach(closeStudio);

test.each([
  ["navigation", false],
  ["forms", true],
] as const)(
  "offers Create New in %s and Duplicate only where a copy can be saved",
  async (collection, canCopy) => {
    await openStudioEditor({ collection });
    fireEvent.click(
      screen.getByRole("button", { name: /more options.*document/i }),
    );
    await pass(300);
    expect(screen.getByText(/^create new$/i)).toBeTruthy();
    expect(screen.queryAllByText("Duplicate")).toHaveLength(canCopy ? 1 : 0);
  },
);
