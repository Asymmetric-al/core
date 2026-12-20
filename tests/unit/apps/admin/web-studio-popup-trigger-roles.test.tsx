// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { usePopupTriggerRoles } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/popup-trigger-roles";

afterEach(cleanup);

/** Payload's FileToolbar trigger: a span given aria-haspopup but no role. */
function FilenameTrigger({ late = false }: { late?: boolean }) {
  return (
    <span
      aria-controls={late ? undefined : "popup-content"}
      aria-expanded={late ? undefined : false}
      aria-haspopup="menu"
      className={
        late
          ? "popup-button popup-button--custom"
          : "popup-button popup-button--custom file-toolbar__filename-btn"
      }
      data-testid={late ? "late-trigger" : "filename-trigger"}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Payload gives its custom filename span a tab stop before our hook supplies the missing button role (AL-2728).
      tabIndex={0}
    >
      {late ? "late.png" : "photo.png"}
    </span>
  );
}

function Editor({ showLate = false }: { showLate?: boolean }) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  usePopupTriggerRoles(root);

  return (
    <div ref={setRoot}>
      <FilenameTrigger />
      <button
        aria-haspopup="menu"
        className="popup-button popup-button--custom"
        data-testid="native-button"
        type="button"
      >
        More
      </button>
      <span
        aria-haspopup="menu"
        className="popup-button popup-button--custom"
        data-testid="menu-item"
        role="menuitem"
      >
        Item
      </span>
      {showLate ? <FilenameTrigger late /> : null}
    </div>
  );
}

describe("usePopupTriggerRoles", () => {
  it("starts with a focusable filename that lacks a button role", () => {
    render(<FilenameTrigger />);
    const trigger = screen.getByTestId("filename-trigger");

    expect(trigger.hasAttribute("role")).toBe(false);
    expect(trigger.tabIndex).toBe(0);
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
  });

  it("names Payload's span popup triggers as buttons", async () => {
    render(<Editor />);
    await waitFor(() =>
      expect(screen.getByTestId("filename-trigger").getAttribute("role")).toBe(
        "button",
      ),
    );
    expect(screen.getByRole("button", { name: "photo.png" })).toBeTruthy();
    expect(screen.getByTestId("filename-trigger").tabIndex).toBe(0);
  });

  it("leaves native buttons and triggers that already have a role alone", async () => {
    render(<Editor />);
    await waitFor(() =>
      expect(screen.getByTestId("filename-trigger").getAttribute("role")).toBe(
        "button",
      ),
    );
    expect(screen.getByTestId("native-button").hasAttribute("role")).toBe(
      false,
    );
    expect(screen.getByTestId("menu-item").getAttribute("role")).toBe(
      "menuitem",
    );
  });

  it("covers triggers Payload mounts after the editor renders", async () => {
    const view = render(<Editor />);
    view.rerender(<Editor showLate />);
    await waitFor(() =>
      expect(screen.getByTestId("late-trigger").getAttribute("role")).toBe(
        "button",
      ),
    );
    expect(screen.getByTestId("late-trigger").tabIndex).toBe(0);
  });
});
