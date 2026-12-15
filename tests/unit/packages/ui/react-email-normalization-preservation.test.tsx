// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EmailStudioEditorHandle } from "../../../../packages/email/email-builder-types";
import type { EmailJsonObject } from "../../../../packages/email/types";
import { ReactEmailEditor } from "../../../../packages/ui/components/studio/ReactEmailEditor";

const mockState = vi.hoisted(() => ({
  getJSON: vi.fn<() => EmailJsonObject | undefined>(),
  getEmail: vi.fn<() => Promise<{ html: string; text: string }>>(),
  setContent: vi.fn(),
  lastContent: undefined as unknown,
}));

vi.mock("next/dynamic", async () => {
  const React = await import("react");

  function MockEditor({
    ref,
    ...props
  }: {
    ref?: React.Ref<unknown>;
    content: unknown;
    onReady?: () => void;
    onUpdate?: (editor: { getJSON: () => EmailJsonObject | undefined }) => void;
  }) {
    mockState.lastContent = props.content;

    const editorApi = {
      getJSON: mockState.getJSON,
      commands: {
        setContent: mockState.setContent,
        undo: vi.fn<() => void>(),
        redo: vi.fn<() => void>(),
        focus: vi.fn<() => void>(),
      },
      can: () => ({ undo: () => false, redo: () => false }),
    };

    React.useImperativeHandle(ref, () => ({
      getJSON: mockState.getJSON,
      getEmail: mockState.getEmail,
      editor: editorApi,
    }));

    React.useEffect(() => {
      props.onReady?.();
      props.onUpdate?.({ getJSON: mockState.getJSON });
    }, [props]);

    return React.createElement("div", {
      "data-testid": "react-email-preservation-mock",
      "data-content": JSON.stringify(props.content),
    });
  }

  return { default: () => MockEditor };
});

describe("ReactEmailEditor design normalization preservation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.lastContent = undefined;
    mockState.getJSON.mockReturnValue({ type: "doc", content: [] });
    mockState.getEmail.mockResolvedValue({ html: "<p>ok</p>", text: "ok" });
  });

  afterEach(cleanup);

  it("parses valid JSON strings and falls back to empty doc on malformed JSON or non-content payloads", async () => {
    const validString = JSON.stringify({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }],
    });

    const { rerender } = render(
      <ReactEmailEditor initialDesign={validString} />,
    );

    await waitFor(() =>
      expect(
        screen
          .getByTestId("react-email-preservation-mock")
          .getAttribute("data-content"),
      ).toBe(validString),
    );

    rerender(<ReactEmailEditor initialDesign="{not valid json" />);
    await waitFor(() =>
      expect(mockState.lastContent).toEqual({ type: "doc", content: [] }),
    );

    rerender(<ReactEmailEditor initialDesign="123" />);
    await waitFor(() =>
      expect(mockState.lastContent).toEqual({ type: "doc", content: [] }),
    );

    rerender(<ReactEmailEditor initialDesign={{ type: 42 }} />);
    await waitFor(() =>
      expect(mockState.lastContent).toEqual({ type: "doc", content: [] }),
    );
  });

  it("falls back to EMPTY_REACT_EMAIL_DESIGN when editor.getJSON returns undefined", async () => {
    mockState.getJSON.mockReturnValue(undefined);
    const onDesignUpdate = vi.fn<(design: EmailJsonObject) => void>();
    const ref = createRef<EmailStudioEditorHandle>();

    render(<ReactEmailEditor ref={ref} onDesignUpdate={onDesignUpdate} />);

    await waitFor(() =>
      expect(onDesignUpdate).toHaveBeenCalledWith({ type: "doc", content: [] }),
    );

    await expect(ref.current?.exportDesign()).resolves.toEqual({
      type: "doc",
      content: [],
    });
  });
});
