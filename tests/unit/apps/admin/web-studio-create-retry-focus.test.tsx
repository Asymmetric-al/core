// @vitest-environment jsdom

import { fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import {
  closeStudio,
  connectStudio,
  failed,
  openStudioEditor,
  pass,
  type,
} from "./web-studio-payload-editor";

afterEach(closeStudio);

test.each(["forms", "navigation"] as const)(
  "returns focus to the replacement save button after a refused %s create",
  async (collection) => {
    const network = connectStudio();
    await openStudioEditor({ collection, isNew: true });
    type(collection === "navigation" ? "label" : "title", "Main");
    await pass(200);
    network.answers.push(
      failed(401, undefined, { "x-asym-web-studio-refusal": "no_session" }),
    );
    const save = screen.getByRole("button", { name: "Save" });
    save.focus();
    expect(document.activeElement).toBe(save);
    fireEvent.click(save);
    await pass(1500);
    expect(network.saves).toHaveLength(1);
    const keep = screen.getByRole("button", { name: "Keep form open" });
    expect(document.activeElement).toBe(keep);
    fireEvent.click(keep);
    await pass(100);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Try again" }),
    );
  },
);
