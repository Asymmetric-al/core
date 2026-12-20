// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { createRef, Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ReactEmailEditor } from "../../../../../packages/ui/components/studio/ReactEmailEditor";
import uiPackage from "../../../../../packages/ui/package.json";

import type { EmailStudioEditorHandle } from "../../../../../packages/email/email-builder-types";
import type { ComponentType } from "react";

// Next's client loader is the only substitution: the native upstream editor,
// extensions, schema and email serializer all execute in this fixture.
// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Vitest's Next dynamic wrapper exposes a loader ref without getJSON. React.lazy forwards the upstream editor ref so the stored merge tag is serialized by the real editor.
vi.mock("next/dynamic", async () => {
  const React = await import("react");

  return {
    default: (loader: () => Promise<ComponentType>) =>
      React.lazy(async () => ({ default: await loader() })),
  };
});

afterEach(() => cleanup());

describe("native React Email upstream contract", () => {
  it("loads and serializes a stored merge-tag template as HTML, text and JSON", async () => {
    const ref = createRef<EmailStudioEditorHandle>();
    const onReady = vi.fn<() => void>();

    const design = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Dear " },
            {
              type: "mergeTag",
              attrs: { key: "first_name", label: "First name" },
            },
            { type: "text", text: ", thank you for giving." },
          ],
        },
      ],
    };

    render(
      <Suspense fallback={<span>Loading native editor</span>}>
        <ReactEmailEditor ref={ref} initialDesign={design} onReady={onReady} />
      </Suspense>,
    );
    await waitFor(() => expect(onReady).toHaveBeenCalledWith(), {
      timeout: 10_000,
    });

    expect(
      screen
        .getByRole("textbox", { name: "Email content", exact: true })
        .getAttribute("aria-multiline"),
    ).toBe("true");

    const saved = await ref.current?.exportDesign();
    expect(JSON.stringify(saved)).toContain('"type":"mergeTag"');
    expect(JSON.stringify(saved)).toContain('"key":"first_name"');

    const exported = await ref.current?.exportEmail({
      subject: "Field update",
      preheader: "Giving news",
    });

    expect(exported?.html).toContain("{{first_name}}");
    expect(exported?.text).toContain(
      "Dear {{first_name}}, thank you for giving.",
    );
    expect(exported?.subject).toBe("Field update");
    expect(exported?.builderVersion).toBe(
      uiPackage.dependencies["@react-email/editor"],
    );

    await act(async () => ref.current?.loadDesign(JSON.stringify(saved)));
    await expect(ref.current?.exportDesign()).resolves.toEqual(saved);
    expect((await ref.current?.exportEmail())?.text).toContain(
      "{{first_name}}",
    );
  });
});
