/** @vitest-environment jsdom */
/**
 * #2407 PR (a) criterion 15 [A]: LegacyRichTextEditor with `imagePurpose`
 * posts FormData { file, purpose } with the session bearer to
 * /api/upload/editor-image and inserts the returned url; it never calls
 * storage.from(...) (M20); without the prop (and without onImageClick) no
 * upload button renders (OQ19). Mount checks are static reads of the four
 * mount files. Seams: @asym/database/supabase createBrowserClient and fetch.
 *
 * D-18 (AL-2671 N6 PR 1, invariant 3): no page script holds a session token,
 * so criterion 15's post carries the session in the HttpOnly cookie of a
 * same-origin request, with no Authorization header, and the editor reads no
 * session in the page, where it checked the bearer.
 */
import { readFileSync } from "node:fs";

import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  LegacyRichTextEditor,
  type LegacyRichTextEditorProps,
} from "../../../../packages/ui/components/shadcn/rich-text-editor/legacy-rich-text-editor";

const h = vi.hoisted(() => ({ from: vi.fn(), getSession: vi.fn() }));
vi.mock("@asym/database/supabase", () => ({
  createBrowserClient: () => ({
    auth: { getSession: h.getSession },
    storage: { from: h.from },
  }),
}));

const TOKEN = "session-access-token";
const URL = "https://storage.example/document-uploads/editor/t/u/x.webp";
const fileInput = (c: HTMLElement) => c.querySelector('input[type="file"]');
function mount(extra: Record<string, unknown>) {
  const onChange = vi.fn();
  const props = {
    "aria-label": "Editor",
    value: "",
    onChange,
    ...extra,
  } as LegacyRichTextEditorProps;
  return { onChange, ...render(<LegacyRichTextEditor {...props} />) };
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("#2407a criterion 15 [A] editor component", () => {
  it("#2407a criterion 15 (WP7 2a: care purposes only): with imagePurpose it posts { file, purpose } with the session bearer to /api/upload/editor-image, inserts the returned url and never calls storage.from (M20; D-18, AL-2671 N6 PR 1: the session rides in the cookie, never as a bearer)", async () => {
    h.getSession.mockResolvedValue({
      data: { session: { access_token: TOKEN } },
      error: null,
    });
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ url: URL, path: "editor/t/u/x.webp" }), {
        status: 201,
        headers: { "content-type": "application/json" },
      }),
    );
    const { container, onChange } = mount({ imagePurpose: "care-thread" });
    const input = fileInput(container);
    expect(input, "upload button with imagePurpose").not.toBeNull();
    const file = new File([new Uint8Array([0x89, 0x50])], "photo.png", {
      type: "image/png",
    });
    fireEvent.change(input!, { target: { files: [file] } });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const [url, init] = fetch.mock.calls[0]! as [
      string | URL | Request,
      RequestInit,
    ];
    expect(String(url instanceof Request ? url.url : url)).toMatch(
      /(^|\/)api\/upload\/editor-image$/,
    );
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    expect(init.credentials).toBe("same-origin");
    expect(h.getSession).not.toHaveBeenCalled();
    expect(init.body).toBeInstanceOf(FormData);
    const body = init.body as FormData;
    expect(body.get("purpose")).toBe("care-thread");
    expect(body.get("file")).toBe(file);
    await waitFor(() => expect(onChange.mock.calls.at(-1)?.[0]).toContain(URL));
    expect(h.from).not.toHaveBeenCalled();
  });
  it("refuses an empty update image before starting an upload", async () => {
    const { uploadUpdateImage } =
      await import("../../../../packages/ui/components/shadcn/rich-text-editor/update-image-upload");
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 400 }));
    await expect(
      uploadUpdateImage(new File([], "empty.png", { type: "image/png" })),
    ).rejects.toThrow(/empty/i);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("WP7 2a: the feed purpose uploads through media custody (start, signed PUT, finalize) and inserts the custody address; it never posts to /api/upload/editor-image", async () => {
    const ASSET = "0b9f8a52-3c1e-4d7a-9e21-5f6a7b8c9d0e";
    const SIGNED =
      "http://127.0.0.1:54321/storage/v1/upload/sign/cms-media/tmp";
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.endsWith("/api/updates/media/start"))
          return Response.json(
            { assetId: ASSET, signedUrl: SIGNED },
            { status: 201 },
          );
        if (url === SIGNED) return new Response(null, { status: 200 });
        if (url.endsWith("/api/updates/media/finalize"))
          return Response.json({ assetId: ASSET });
        throw new Error(`unexpected ${init?.method ?? "GET"} ${url}`);
      });
    const { container, onChange } = mount({ imagePurpose: "feed" });
    const file = new File([new Uint8Array([0x89, 0x50])], "photo.png", {
      type: "image/png",
    });
    fireEvent.change(fileInput(container)!, { target: { files: [file] } });
    await waitFor(() =>
      expect(onChange.mock.calls.at(-1)?.[0]).toContain(`/api/media/${ASSET}`),
    );
    const urls = fetch.mock.calls.map(([input]) =>
      String(input instanceof Request ? input.url : input),
    );
    expect(urls.some((url) => url.endsWith("/api/upload/editor-image"))).toBe(
      false,
    );
    expect(
      urls.filter((url) => url.endsWith("/api/updates/media/start")),
    ).toHaveLength(1);
    const put = fetch.mock.calls.find(([input]) => String(input) === SIGNED)!;
    expect((put[1] as RequestInit).method).toBe("PUT");
    expect((put[1] as RequestInit).body).toBe(file);
    expect(
      urls.filter((url) => url.endsWith("/api/updates/media/finalize")),
    ).toHaveLength(1);
    expect(h.from).not.toHaveBeenCalled();
  });
  it("WP7 2a: the editor shows an update's custody image at the app's own address and keeps its canonical address in the text", async () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "/missionary");
    try {
      const ASSET = "0b9f8a52-3c1e-4d7a-9e21-5f6a7b8c9d0e";
      const value = JSON.stringify({
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Hello" }] },
          { type: "image", attrs: { src: `/api/media/${ASSET}` } },
        ],
      });
      const { container } = mount({ imagePurpose: "feed", value });
      await waitFor(() =>
        expect(container.querySelector("img")?.getAttribute("src")).toBe(
          `/missionary/api/media/${ASSET}`,
        ),
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("#2407a criterion 15: without imagePurpose (and without onImageClick) no upload button renders", () => {
    const { container, queryByText } = mount({});
    expect(fileInput(container)).toBeNull();
    expect(queryByText("Upload image")).toBeNull();
  });
  it("#2407a criterion 15: onImageClick still renders the click button, not the upload input", () => {
    const { container, getByLabelText } = mount({ onImageClick: vi.fn() });
    expect(getByLabelText("Insert image")).toBeDefined();
    expect(fileInput(container)).toBeNull();
  });
  it.each([
    [
      "apps/admin/features/mission-control/care/components/PersonnelProfile.tsx",
      "Care thread update",
      "care-thread",
    ],
    [
      "apps/admin/features/mission-control/care/components/PersonnelProfile.tsx",
      "Private care note",
      "care-note",
    ],
    [
      "apps/missionary/app/feed/worker-feed-page-client.tsx",
      "Ministry post content",
      "feed",
    ],
  ])(
    "#2407a criterion 15: mount %s '%s' passes imagePurpose=%s",
    (path, label, purpose) => {
      const src = readFileSync(path, "utf8");
      const at = src.indexOf(`aria-label="${label}"`);
      expect(at, `${label} mount`).toBeGreaterThan(-1);
      const open = src.lastIndexOf("<", at);
      const element = src.slice(open, src.indexOf(">", at));
      expect(element).toMatch(/^<(Legacy)?RichTextEditor\b/);
      expect(element).toContain(`imagePurpose="${purpose}"`);
    },
  );
  it("keeps organization publishing unavailable until it has a real publishing path", () => {
    const source = readFileSync(
      "apps/admin/app/(app)/feed/org-updates/page-client.tsx",
      "utf8",
    );
    expect(source).not.toContain("<RichTextEditor");
    expect(source).not.toContain("onSubmit");
    expect(source).toContain(
      "Organization updates cannot be published or saved here yet",
    );
    expect(source).toContain("Publishing is not connected yet");
  });
});
