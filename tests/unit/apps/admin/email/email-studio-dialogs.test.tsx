// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import { EmailStudioTemplatePickerDialog } from "../../../../../apps/admin/app/(app)/email/email-studio-template-picker-dialog";
import { EmailStudioExportDialog } from "../../../../../apps/admin/app/(app)/email/email-studio-export-dialog";
import { EmailStudioSaveDialog } from "../../../../../apps/admin/app/(app)/email/email-studio-save-dialog";

import type { EmailTemplateListEntry } from "../../../../../apps/admin/app/(app)/email/email-studio-types";

afterEach(cleanup);

describe("Email Studio dialogs", () => {
  it("saves from the metadata form and never submits a blank or busy draft", () => {
    const onSave = vi.fn<() => void>();

    const metadata = {
      id: null,
      name: "Newsletter",
      subject: "Field notes",
      preheader: "This month",
    };

    const view = render(
      <EmailStudioSaveDialog
        open
        isSaving={false}
        onOpenChange={vi.fn<() => void>()}
        metadata={metadata}
        onConfirmSave={onSave}
      />,
    );

    const name = screen.getByRole("textbox", { name: /Template name/ });
    const form = name.closest("form");
    expect(form).not.toBeNull();
    assert.isNotNull(form);
    fireEvent.submit(form);
    expect(onSave).toHaveBeenCalledExactlyOnceWith(metadata);
    onSave.mockClear();
    fireEvent.change(name, { target: { value: "   " } });
    fireEvent.submit(form);
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: "Newsletter" } });
    view.rerender(
      <EmailStudioSaveDialog
        open
        isSaving
        onOpenChange={vi.fn<() => void>()}
        metadata={metadata}
        onConfirmSave={onSave}
      />,
    );
    fireEvent.submit(form);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("shows a retry instead of successful emptiness on a failed template read", () => {
    const retry = vi.fn<() => void>();
    render(
      <EmailStudioTemplatePickerDialog
        open
        onOpenChange={vi.fn<() => void>()}
        templates={[]}
        isLoading={false}
        isError
        onRetry={retry}
        onSelect={vi.fn<() => void>()}
      />,
    );
    expect(screen.queryByText("No saved templates yet")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain(
      "Templates couldn’t be loaded.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("lists saved templates as list items that each hold their open button", () => {
    const onSelect = vi.fn<() => void>();

    const template = (
      id: string,
      name: string,
      builder: EmailTemplateListEntry["builder"],
    ): EmailTemplateListEntry => ({
      tenant_id: "tenant-1",
      description: null,
      category: "campaign",
      html_exported_at: null,
      text_exported_at: null,
      editor_metadata: null,
      legacy_unlayer_project_id: null,
      is_active: true,
      is_system: false,
      created_at: "2026-04-15T12:00:00.000Z",
      updated_at: "2026-04-15T12:00:00.000Z",
      created_by: null,
      id,
      name,
      builder,
      builder_version: "1",
      version: 2,
      html_content: null,
      text_content: null,
      default_subject: null,
      default_preheader: null,
      design_json: null,
    });

    const templates = [
      template("tmpl_news", "Newsletter", "react_email"),
      template("tmpl_old", "Old receipt", "unlayer"),
    ];

    render(
      <EmailStudioTemplatePickerDialog
        open
        onOpenChange={vi.fn<() => void>()}
        templates={templates}
        isLoading={false}
        isError={false}
        onRetry={vi.fn<() => void>()}
        onSelect={onSelect}
      />,
    );
    const list = screen.getByRole("list");
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect([...list.children]).toEqual(items);
    const item = items[1];
    assert.isDefined(item);
    const open = within(item).getByRole("button", { name: /Old receipt/ });
    fireEvent.click(open);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(templates[1]);
  });

  it("labels and focuses the truncated HTML preview without changing the full export", () => {
    render(
      <EmailStudioExportDialog
        open
        onOpenChange={vi.fn<() => void>()}
        studioConfig={null}
        exportedHtml={"x".repeat(3100)}
        copiedHtml={false}
        onCopyHtml={vi.fn<() => void>()}
        onDownloadHtml={vi.fn<() => void>()}
      />,
    );
    const preview = screen.getByRole("region", { name: "HTML preview" });
    expect(preview.tabIndex).toBe(0);
    expect(preview.textContent).toHaveLength(3000);
    expect(screen.getByText(/Copy or download for the full HTML/)).toBeTruthy();
  });
});
