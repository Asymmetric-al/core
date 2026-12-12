/** @vitest-environment jsdom */

import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EmailStudioPreviewDialog } from "../../../../../packages/ui/components/studio/EmailStudioPreview";

describe("@asym/ui EmailStudioPreviewDialog", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders exported HTML in a sandboxed iframe and exposes preview tabs", () => {
    render(
      <EmailStudioPreviewDialog
        open
        onOpenChange={() => {}}
        subject="May update"
        preheader="A short note"
        html="<h1>Hello {{first_name}}</h1>"
        text="Hello {{first_name}}"
      />,
    );

    expect(screen.getByText("May update · A short note")).toBeTruthy();

    const iframe = screen.getByTitle("Email preview") as HTMLIFrameElement;
    expect(iframe.getAttribute("sandbox")).toBe("");
    expect(iframe.getAttribute("srcdoc")).toBe("<h1>Hello {{first_name}}</h1>");

    expect(screen.getByRole("tab", { name: /html/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /text/i })).toBeTruthy();
    expect(screen.getByRole("tablist", { name: "Preview format" })).toBe(
      screen.getByRole("tab", { name: /html/i }).closest('[role="tablist"]'),
    );
  });

  it("shows merge-tag validation warnings for unresolved unknown tags", () => {
    render(
      <EmailStudioPreviewDialog
        open
        onOpenChange={() => {}}
        subject="Broken tag"
        html="<p>{{made_up_tag}}</p>"
        text="{{made_up_tag}}"
      />,
    );

    expect(screen.getByText("Unknown merge tag: made_up_tag")).toBeTruthy();
  });

  it("restores the same requested device after a manual switch and reopen", () => {
    const dialog = (open: boolean) => (
      <EmailStudioPreviewDialog
        open={open}
        onOpenChange={vi.fn<(open: boolean) => void>()}
        html="<p>Body</p>"
        text="Body"
        initialDevice="mobile"
      />
    );

    const view = render(dialog(true));

    fireEvent.click(screen.getByRole("button", { name: /desktop preview/i }));
    expect(screen.getByTitle("Email preview").className).toContain("max-w-190");
    view.rerender(dialog(false));
    view.rerender(dialog(true));
    expect(screen.getByTitle("Email preview").className).toContain("w-97.5");
  });

  it("honors initialDevice and resets the viewport when the dialog reopens", () => {
    const { rerender } = render(
      <EmailStudioPreviewDialog
        open
        onOpenChange={() => {}}
        subject="May update"
        html="<h1>Hello</h1>"
        text="Hello"
        initialDevice="mobile"
      />,
    );

    const iframe = screen.getByTitle("Email preview") as HTMLIFrameElement;
    expect(iframe.className).toContain("w-97.5");

    fireEvent.click(screen.getByRole("button", { name: /desktop preview/i }));
    expect(iframe.className).toContain("max-w-190");

    rerender(
      <EmailStudioPreviewDialog
        open={false}
        onOpenChange={() => {}}
        subject="May update"
        html="<h1>Hello</h1>"
        text="Hello"
        initialDevice="desktop"
      />,
    );
    rerender(
      <EmailStudioPreviewDialog
        open
        onOpenChange={() => {}}
        subject="May update"
        html="<h1>Hello</h1>"
        text="Hello"
        initialDevice="desktop"
      />,
    );

    const reopened = screen.getByTitle("Email preview") as HTMLIFrameElement;
    expect(reopened.className).toContain("max-w-190");
    expect(reopened.className).not.toContain("w-97.5");
  });
});
