// @vitest-environment jsdom

import { TooltipProvider } from "@asym/ui/components/shadcn/tooltip";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import {
  StudioExportedHtmlPreview,
  StudioPreviewDeviceToggle,
  StudioSaveButton,
  StudioTemplateBreadcrumb,
} from "../../../../apps/admin/components/studio/studio-chrome";

afterEach(cleanup);

test("keeps the document name visible at every width without an inert Templates crumb", () => {
  render(
    <StudioTemplateBreadcrumb
      name="Quarterly newsletter"
      hasUnsavedChanges={false}
    />,
  );
  expect(screen.queryByText("Templates")).toBeNull();
  expect(screen.getByText("Quarterly newsletter").className).not.toMatch(
    /sr-only|hidden/,
  );
});

test("opens the template picker only when a working callback is supplied", () => {
  const onOpenTemplates = vi.fn<() => void>();
  render(
    <StudioTemplateBreadcrumb
      name="Quarterly newsletter"
      hasUnsavedChanges={false}
      onOpenTemplates={onOpenTemplates}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Templates" }));
  expect(onOpenTemplates).toHaveBeenCalledOnce();
});

test("keeps preview and save actions explicitly named when visible labels collapse", () => {
  const onChange = vi.fn<() => void>();
  const onSave = vi.fn<() => void>();

  const view = render(
    <TooltipProvider>
      <StudioPreviewDeviceToggle value="desktop" onChange={onChange} />
      <StudioSaveButton onClick={onSave} disabled={false} isSaving={false} />
    </TooltipProvider>,
  );

  const desktop = screen.getByRole("button", { name: "Desktop preview" });
  const mobile = screen.getByRole("button", { name: "Mobile preview" });
  expect(desktop.getAttribute("aria-label")).toBe("Desktop preview");
  expect(mobile.getAttribute("aria-label")).toBe("Mobile preview");
  fireEvent.click(mobile);
  expect(onChange).toHaveBeenCalledExactlyOnceWith("mobile");
  const save = screen.getByRole("button", { name: "Save" });
  expect(save.getAttribute("aria-label")).toBe("Save");
  save.focus();
  view.rerender(
    <TooltipProvider>
      <StudioPreviewDeviceToggle value="mobile" onChange={onChange} />
      <StudioSaveButton onClick={onSave} disabled isSaving />
    </TooltipProvider>,
  );
  expect(screen.getByRole("button", { name: "Saving…" })).toBe(save);
  expect(save.getAttribute("aria-busy")).toBe("true");
  expect(document.activeElement).toBe(save);
  fireEvent.click(save);
  expect(onSave).not.toHaveBeenCalled();
});

test("announces unsaved document state without requiring hover", () => {
  render(
    <TooltipProvider>
      <StudioTemplateBreadcrumb name="Quarterly newsletter" hasUnsavedChanges />
    </TooltipProvider>,
  );
  expect(screen.getByRole("status").textContent).toContain("Unsaved changes");
  expect(screen.getByText("Quarterly newsletter")).toBeTruthy();
});

test("advertises the Save shortcut it is given", () => {
  render(
    <StudioSaveButton
      onClick={vi.fn<() => void>()}
      disabled={false}
      isSaving={false}
      aria-keyshortcuts="Control+S"
    />,
  );
  expect(
    screen
      .getByRole("button", { name: "Save" })
      .getAttribute("aria-keyshortcuts"),
  ).toBe("Control+S");
});

test.each([
  ["a".repeat(3000), "a".repeat(3000)],
  [
    `${"a".repeat(3000)}${"b".repeat(734)}`,
    `${"a".repeat(3000)}\n\n… truncated (734 more characters)`,
  ],
])(
  "previews the first 3,000 characters of an export and says how many are left out (case %#)",
  (html, shown) => {
    const { container } = render(
      <StudioExportedHtmlPreview
        html={html}
        copied={false}
        onCopy={vi.fn<() => void>()}
        readyLabel="Ready"
      />,
    );

    expect(container.querySelector("pre")?.textContent).toBe(shown);
  },
);
