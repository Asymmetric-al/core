// @vitest-environment jsdom

import { getEmailStudioConfig } from "@asym/config/email-studio";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LegacyUnlayerEmailEditor } from "../../../../../packages/ui/components/studio/legacy/UnlayerEmailEditor";

import type { EmailJsonObject } from "../../../../../packages/email/types";
import type {
  LegacyUnlayerEditorHandle,
  LegacyUnlayerEmailEditorProps,
} from "../../../../../packages/ui/components/studio/legacy/UnlayerEmailEditor";

interface CapturedOptions {
  displayMode: string;
  features: {
    stockImages?: boolean | { enabled: boolean; safeSearch: boolean };
  };
}

type OnSave = NonNullable<LegacyUnlayerEmailEditorProps["onSave"]>;

type OnExport = NonNullable<LegacyUnlayerEmailEditorProps["onExport"]>;

interface DesignSubscription {
  listener: ((event: { design: unknown }) => void) | undefined;
}

const state = vi.hoisted(() => {
  const subscription: DesignSubscription = { listener: undefined };

  return {
    ...subscription,
    deferReady: false,
    editorId: "",
    design: {
      schemaVersion: 16,
      body: { rows: [{ id: "legacy-row" }], values: {} },
    },
    loadDesign: vi.fn(),
    readDesign: vi.fn<() => { body: unknown }>(),
    htmlExtras: vi.fn<() => EmailJsonObject>(),
    options: vi.fn<(options: CapturedOptions) => void>(),
    exportHtml: vi.fn(),
    saveDesign: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
});

// The hosted embed is an external boundary. This checks Core's readiness,
// refs, event ownership and stored-design adapter without contacting Unlayer.
// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Loading the hosted Unlayer embed would start a remote script. Deliver its ready, save and export callbacks under test control to exercise Core's editor lifecycle offline.
vi.mock("next/dynamic", async () => {
  const React = await import("react");

  const api = {
    loadDesign: state.loadDesign,
    saveDesign: (onDesign: (design: unknown) => void) => {
      state.saveDesign();
      queueMicrotask(() => onDesign(state.readDesign()));
    },
    exportHtml: (onExport: (result: unknown) => void, options: unknown) => {
      state.exportHtml(options);
      queueMicrotask(() =>
        onExport({
          design: state.readDesign(),
          html: "<p>Legacy template</p>",
          ...state.htmlExtras(),
        }),
      );
    },
    exportPdf: (onPdf: (result: unknown) => void) => {
      queueMicrotask(() =>
        onPdf({
          design: state.readDesign(),
          url: "https://cdn.example/out.pdf",
        }),
      );
    },
    addEventListener: (type: string, listener: typeof state.listener) => {
      state.addEventListener(type);
      state.listener = listener;
    },
    removeEventListener: (type: string) => {
      state.removeEventListener(type);
      state.listener = undefined;
    },
  };

  const Embed = React.forwardRef(
    (
      props: {
        editorId: string;
        options: CapturedOptions;
        onLoad: () => void;
        onReady: (editor: typeof api) => void;
      },
      ref,
    ) => {
      const onMount = React.useEffectEvent(() => {
        props.onLoad();

        if (!state.deferReady) {
          props.onReady(api);
        }
      });

      React.useImperativeHandle(ref, () => ({
        editor: state.deferReady ? undefined : api,
      }));

      React.useLayoutEffect(() => {
        state.editorId = props.editorId;
        state.options(props.options);
      }, [props.editorId, props.options]);

      React.useEffect(() => {
        onMount();
      }, []);

      return <div data-testid="unlayer-embed" />;
    },
  );

  Embed.displayName = "Embed";

  return { default: () => Embed };
});

beforeEach(() => {
  vi.clearAllMocks();
  state.readDesign.mockReturnValue(state.design);
  state.htmlExtras.mockReturnValue({});
  state.deferReady = false;
  state.listener = undefined;
});

afterEach(() => cleanup());

describe("legacy Unlayer adapter", () => {
  it.each([
    {
      name: "legacy PDF without body values",
      design: {
        body: {
          rows: [
            {
              columns: [
                {
                  contents: [
                    { type: "text", values: { text: "Spring report" } },
                  ],
                },
              ],
            },
          ],
        },
      },
    },
    {
      name: "complete design with root, body and nested metadata",
      design: {
        schemaVersion: 16,
        counters: { u_row: 1 },
        extensions: { settings: [false, null, { revision: 0 }] },
        body: {
          id: "body-1",
          rows: [
            { id: "row-1", columns: [{ contents: [], metadata: ["custom"] }] },
          ],
          headers: [],
          footers: [],
          metadata: { print: { layout: "A4", margins: [0, 12] } },
          values: { backgroundColor: "#ffffff", custom: [{ label: null }] },
        },
      },
    },
  ])("round-trips a $name through all exports and save", async ({ design }) => {
    const ref = createRef<LegacyUnlayerEditorHandle>();
    const onSave = vi.fn<OnSave>();
    const onExport = vi.fn<OnExport>();
    state.readDesign.mockReturnValue(structuredClone(design));
    render(
      <LegacyUnlayerEmailEditor
        mode="document"
        initialDesign={design}
        ref={ref}
        onExport={onExport}
        onSave={onSave}
      />,
    );
    await waitFor(() =>
      expect(state.loadDesign).toHaveBeenCalledExactlyOnceWith(design),
    );

    const result = { design, html: "<p>Legacy template</p>" };
    await expect(ref.current?.exportHtml()).resolves.toStrictEqual(result);
    expect(onExport).toHaveBeenCalledExactlyOnceWith(result);
    await expect(ref.current?.exportPdf()).resolves.toStrictEqual({
      design,
      url: "https://cdn.example/out.pdf",
    });
    await expect(ref.current?.exportDesign()).resolves.toStrictEqual(design);
    await expect(ref.current?.saveDesign()).resolves.toStrictEqual(design);
    expect(onSave).toHaveBeenCalledExactlyOnceWith(result);
  });

  it("preserves the provider's HTML metadata, chunks, font entries and editor options", async () => {
    const ref = createRef<LegacyUnlayerEditorHandle>();

    const design = {
      body: {
        rows: [],
        values: { backgroundColor: "#ffffff", ignoredFn: () => "skip" },
      },
    };

    const extras = {
      amp: { enabled: false },
      chunks: {
        body: "<p>Body</p>",
        css: ".a{}",
        js: "console.log(1)",
        tags: ["p"],
        fonts: [
          "https://fonts.example/a.css",
          { url: "https://fonts.example/b.css" },
          { value: "Inter, sans-serif", weights: [400, 700] },
        ],
      },
    };

    state.readDesign.mockReturnValue(design);
    state.htmlExtras.mockReturnValue(structuredClone(extras));
    render(<LegacyUnlayerEmailEditor ref={ref} />);
    await waitFor(() => expect(state.loadDesign).toHaveBeenCalledOnce());
    const exported = await ref.current?.exportHtml();
    expect(exported).toStrictEqual({
      design,
      html: "<p>Legacy template</p>",
      ...extras,
    });
    expect(JSON.stringify(exported?.design)).toBe(
      '{"body":{"rows":[],"values":{"backgroundColor":"#ffffff"}}}',
    );
    await expect(ref.current?.exportPdf()).resolves.toStrictEqual({
      design,
      url: "https://cdn.example/out.pdf",
    });
    const options = state.options.mock.lastCall?.[0];
    expect(options?.displayMode).toBe("email");
    const configured = getEmailStudioConfig().features.stockImages;
    expect(options?.features.stockImages).toStrictEqual({
      enabled: configured,
      safeSearch: true,
    });
  });

  it.each(["exportHtml", "exportPdf", "exportDesign", "saveDesign"] as const)(
    "rejects %s when a delayed provider result cannot be converted",
    async (method) => {
      const ref = createRef<LegacyUnlayerEditorHandle>();
      const onSave = vi.fn<OnSave>();
      const onExport = vi.fn<OnExport>();
      state.readDesign.mockReturnValue({ body: null });
      render(
        <LegacyUnlayerEmailEditor
          ref={ref}
          onExport={onExport}
          onSave={onSave}
        />,
      );
      await waitFor(() => expect(state.loadDesign).toHaveBeenCalledOnce());
      await expect(ref.current?.[method]()).rejects.toThrow(
        "Invalid Unlayer design body",
      );
      expect(onSave).not.toHaveBeenCalled();
      expect(onExport).not.toHaveBeenCalled();
    },
  );

  it("rejects invalid body values instead of dropping them from a saved design", async () => {
    const ref = createRef<LegacyUnlayerEditorHandle>();
    const onSave = vi.fn<OnSave>();
    state.readDesign.mockReturnValue({ body: { rows: [], values: "broken" } });
    render(<LegacyUnlayerEmailEditor ref={ref} onSave={onSave} />);
    await waitFor(() => expect(state.loadDesign).toHaveBeenCalledOnce());
    await expect(ref.current?.saveDesign()).rejects.toThrow(
      "Invalid Unlayer design values",
    );
    expect(onSave).not.toHaveBeenCalled();
  });

  it("loads a stored design on readiness and preserves the requested editor id", async () => {
    const onReady = vi.fn<() => void>();
    const onLoad = vi.fn<() => void>();
    render(
      <LegacyUnlayerEmailEditor
        initialDesign={state.design}
        editorId="legacy-stored-editor"
        onLoad={onLoad}
        onReady={onReady}
      />,
    );

    await waitFor(() => expect(onReady).toHaveBeenCalledOnce());
    expect(onLoad).toHaveBeenCalledOnce();
    expect(state.loadDesign).toHaveBeenCalledWith(state.design);
    expect(state.editorId).toBe("legacy-stored-editor");
  });

  it("loads the queued design before the initial one and passes later designs through intact", () => {
    vi.useFakeTimers();

    try {
      state.deferReady = true;
      const ref = createRef<LegacyUnlayerEditorHandle>();

      const queued = {
        revision: 0,
        body: {
          rows: [{ columns: [{ contents: [{ type: "custom", data: null }] }] }],
          print: { margins: [0, 12] },
        },
      };

      const later = {
        body: { rows: [], values: { hidden: false, color: null } },
        metadata: { region: "south" },
      };

      render(
        <LegacyUnlayerEmailEditor ref={ref} initialDesign={state.design} />,
      );
      ref.current?.loadDesign(queued);
      expect(state.loadDesign).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(30_000);
      });
      state.deferReady = false;
      fireEvent.click(screen.getByRole("button", { name: "Retry editor" }));
      expect(state.loadDesign.mock.calls).toStrictEqual([[queued]]);
      ref.current?.loadDesign(later);
      expect(state.loadDesign.mock.calls).toStrictEqual([[queued], [later]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("exports and saves the same legacy design through the neutral handle", async () => {
    const ref = createRef<LegacyUnlayerEditorHandle>();
    const onReady = vi.fn<() => void>();
    const onSave = vi.fn<() => void>();
    const onExport = vi.fn<() => void>();
    render(
      <LegacyUnlayerEmailEditor
        ref={ref}
        onReady={onReady}
        onSave={onSave}
        onExport={onExport}
      />,
    );
    await waitFor(() =>
      expect(onReady).toHaveBeenCalledWith(expect.any(Object)),
    );

    await expect(ref.current?.exportDesign()).resolves.toEqual(state.design);
    await expect(
      ref.current?.exportHtml({ minify: false, cleanup: true }),
    ).resolves.toEqual({
      design: state.design,
      html: "<p>Legacy template</p>",
    });
    expect(state.exportHtml).toHaveBeenCalledWith({
      minify: false,
      cleanup: true,
      mergeTags: undefined,
    });
    expect(onExport).toHaveBeenCalledWith({
      design: state.design,
      html: "<p>Legacy template</p>",
    });
    await expect(ref.current?.saveDesign()).resolves.toEqual(state.design);
    expect(onSave).toHaveBeenCalledWith({
      design: state.design,
      html: "<p>Legacy template</p>",
    });
    ref.current?.loadDesign(state.design);
    expect(state.loadDesign).toHaveBeenLastCalledWith(state.design);
  });

  it("rebinds design listeners and removes the subscription on unmount", async () => {
    const first = vi.fn<() => void>();
    const next = vi.fn<() => void>();

    const { rerender, unmount } = render(
      <LegacyUnlayerEmailEditor onDesignUpdate={first} />,
    );

    await waitFor(() => expect(state.listener).toBeTypeOf("function"));
    act(() => state.listener?.({ design: state.design }));
    expect(first).toHaveBeenCalledExactlyOnceWith(state.design);
    first.mockClear();
    rerender(<LegacyUnlayerEmailEditor onDesignUpdate={next} />);
    act(() => state.listener?.({ design: state.design }));
    expect(next).toHaveBeenCalledWith(state.design);
    expect(first).not.toHaveBeenCalled();
    unmount();
    expect(state.removeEventListener).toHaveBeenCalledWith("design:updated");
    expect(state.listener).toBeUndefined();
  });

  it("rejects exports while the hosted embed is still loading", async () => {
    state.deferReady = true;
    const ref = createRef<LegacyUnlayerEditorHandle>();
    render(<LegacyUnlayerEmailEditor ref={ref} />);
    await expect(ref.current?.exportHtml()).rejects.toThrow("Editor not ready");
    await expect(ref.current?.exportDesign()).rejects.toThrow(
      "Editor not ready",
    );
  });

  it("recovers a stalled editor in place and opens the design chosen while waiting", async () => {
    vi.useFakeTimers();

    try {
      state.deferReady = true;
      const ref = createRef<LegacyUnlayerEditorHandle>();
      const onReady = vi.fn<() => void>();
      render(
        <LegacyUnlayerEmailEditor
          ref={ref}
          mode="document"
          onReady={onReady}
        />,
      );
      act(() => ref.current?.loadDesign(state.design));
      await act(() => vi.advanceTimersByTime(30_000));
      expect(screen.getByRole("alert").textContent).toMatch(/document editor/i);
      expect(state.loadDesign).not.toHaveBeenCalled();
      state.deferReady = false;
      fireEvent.click(screen.getByRole("button", { name: "Retry editor" }));
      expect(onReady).toHaveBeenCalledOnce();
      expect(state.loadDesign).toHaveBeenCalledWith(state.design);
      expect(screen.queryByRole("alert")).toBeNull();
      await act(() => vi.advanceTimersByTime(60_000));
      expect(screen.queryByRole("button", { name: "Retry editor" })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers recovery immediately when the embed script fails, ignoring other page resources", () => {
    state.deferReady = true;
    render(<LegacyUnlayerEmailEditor />);
    const script = document.createElement("script");
    document.head.append(script);

    try {
      script.src = "/unrelated.js";
      fireEvent.error(script);
      expect(screen.queryByRole("alert")).toBeNull();
      script.src = "https://editor.unlayer.com/embed.js?2";
      fireEvent.error(script);
      expect(screen.getByRole("alert").textContent).toMatch(/email editor/i);
      state.deferReady = false;
      fireEvent.click(screen.getByRole("button", { name: "Retry editor" }));
      expect(script.isConnected).toBe(false);
      expect(state.loadDesign).toHaveBeenCalledOnce();
    } finally {
      script.remove();
    }
  });
});
