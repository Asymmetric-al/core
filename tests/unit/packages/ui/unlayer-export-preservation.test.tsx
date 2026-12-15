// @vitest-environment jsdom

import { cleanup, render, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LegacyUnlayerEmailEditor } from "../../../../packages/ui/components/studio/legacy/UnlayerEmailEditor";
import type { LegacyUnlayerEditorHandle } from "../../../../packages/ui/components/studio/legacy/UnlayerEmailEditor";

interface CapturedOptions {
  displayMode?: string;
  features?: {
    stockImages?: boolean | { enabled: boolean; safeSearch: boolean };
  };
}

const mockState = vi.hoisted(() => ({
  exportPayload: {
    design: {
      schemaVersion: 16,
      counters: { u_row: 1 },
      body: {
        id: "body-1",
        rows: [{ id: "row-1" }],
        headers: [],
        footers: [],
        values: {
          backgroundColor: "#ffffff",
          ignoredFn: () => "skip",
        },
      },
    },
    html: "<p>Rendered</p>",
    chunks: {
      body: "<p>Body</p>",
      css: ".a{}",
      js: "console.log(1)",
      fonts: [
        "https://fonts.example/a.css",
        { url: "https://fonts.example/b.css" },
        { value: "Inter, sans-serif" },
      ],
    },
  },
  lastOptions: undefined as CapturedOptions | undefined,
}));

vi.mock("next/dynamic", async () => {
  const React = await import("react");

  const api = {
    loadDesign: vi.fn<() => void>(),
    saveDesign: (
      onDesign: (design: typeof mockState.exportPayload.design) => void,
    ) => {
      onDesign(mockState.exportPayload.design);
    },
    exportHtml: (onExport: (data: typeof mockState.exportPayload) => void) => {
      onExport(mockState.exportPayload);
    },
    exportPdf: (
      onPdf: (data: {
        design: typeof mockState.exportPayload.design;
        url: string;
      }) => void,
    ) => {
      onPdf({
        design: mockState.exportPayload.design,
        url: "https://cdn.example/out.pdf",
      });
    },
    addEventListener: vi.fn<() => void>(),
    removeEventListener: vi.fn<() => void>(),
  };

  function MockEmbed({
    ref,
    ...props
  }: {
    ref?: React.Ref<unknown>;
    options?: CapturedOptions;
    onLoad?: () => void;
    onReady?: (editor: typeof api) => void;
  }) {
    mockState.lastOptions = props.options;

    const onMount = React.useEffectEvent(() => {
      props.onLoad?.();
      props.onReady?.(api);
    });

    React.useImperativeHandle(ref, () => ({ editor: api }));

    React.useEffect(() => {
      onMount();
    }, []);

    return React.createElement("div", {
      "data-testid": "unlayer-preservation-mock",
    });
  }

  return { default: () => MockEmbed };
});

describe("LegacyUnlayerEmailEditor export and design mapping preservation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.lastOptions = undefined;
  });

  afterEach(cleanup);

  it("maps exportHtml chunks, font entries, and sanitized design values cleanly", async () => {
    const ref = createRef<LegacyUnlayerEditorHandle>();
    const onReady = vi.fn<() => void>();

    render(<LegacyUnlayerEmailEditor ref={ref} onReady={onReady} />);
    await waitFor(() => expect(onReady).toHaveBeenCalledOnce());

    const exported = await ref.current?.exportHtml();

    expect(exported).toEqual({
      design: {
        schemaVersion: 16,
        counters: { u_row: 1 },
        body: {
          id: "body-1",
          rows: [{ id: "row-1" }],
          headers: [],
          footers: [],
          values: {
            backgroundColor: "#ffffff",
          },
        },
      },
      html: "<p>Rendered</p>",
      chunks: {
        body: "<p>Body</p>",
        css: ".a{}",
        js: "console.log(1)",
        fonts: [
          "https://fonts.example/a.css",
          "https://fonts.example/b.css",
          "Inter, sans-serif",
        ],
      },
    });

    await expect(ref.current?.exportPdf()).resolves.toEqual({
      design: exported?.design,
      url: "https://cdn.example/out.pdf",
    });

    expect(mockState.lastOptions?.displayMode).toBe("email");
    expect(mockState.lastOptions?.features?.stockImages).toBeDefined();
  });
});
