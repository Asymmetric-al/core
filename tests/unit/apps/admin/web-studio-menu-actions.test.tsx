// @vitest-environment jsdom

import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, test } from "vitest";

import { installPopovers } from "./web-studio-browser";
import {
  closeStudio,
  connectStudio,
  openStudioEditor,
  pass,
} from "./web-studio-payload-editor";

beforeAll(installPopovers);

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
