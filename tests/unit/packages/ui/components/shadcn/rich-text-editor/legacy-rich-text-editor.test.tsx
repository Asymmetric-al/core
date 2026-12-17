// @vitest-environment jsdom
/** #2407 PR (a) (B): LegacyRichTextEditor uploads through the server route. */
import { toast } from "sonner";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import React from "react";
import { assert, afterEach, describe, expect, it, vi } from "vitest";

import { LegacyRichTextEditor } from "../../../../../../../packages/ui/components/shadcn/rich-text-editor/legacy-rich-text-editor";
import type { EditorImagePurpose } from "../../../../../../../packages/ui/components/shadcn/rich-text-editor/legacy-rich-text-editor";

function upload(imagePurpose: EditorImagePurpose = "care-note") {
  const onChange = vi.fn<(value: string) => void>();

  const { container } = render(
    <LegacyRichTextEditor
      value=""
      onChange={onChange}
      imagePurpose={imagePurpose}
    />,
  );

  const file = new File([new Uint8Array([0x89, 0x50])], "a.png", {
    type: "image/png",
  });

  const input = container.querySelector('input[type="file"]');
  assert.instanceOf(input, HTMLInputElement);
  fireEvent.change(input, {
    target: { files: [file] },
  });

  return { onChange, file };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("#2407a LegacyRichTextEditor image upload (B)", () => {
  it("sends the mount's purpose and the file to the route", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        Response.json(
          { url: "/api/media/44444444-4444-4444-8444-444444444444", path: "p" },
          { status: 201 },
        ),
      );

    const { onChange, file } = upload("care-note");
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith(
        expect.stringContaining(
          "/api/media/44444444-4444-4444-8444-444444444444",
        ),
      ),
    );
    const request = fetch.mock.calls[0];
    assert.isDefined(request);
    const [url, init] = request;
    assert.isDefined(init);
    expect(url).toBe("/api/upload/editor-image");
    const { body } = init;
    assert.instanceOf(body, FormData);
    expect([body.get("purpose"), body.get("file")]).toEqual([
      "care-note",
      file,
    ]);
    expect(onChange.mock.calls.at(-1)?.[0]).toContain(
      "/api/media/44444444-4444-4444-8444-444444444444",
    );
  });

  it("keeps a public storage address out of a new care document", async () => {
    const toastStart = toast.getHistory().length;
    const notificationId: unknown = expect.any(Number);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json(
        { url: "https://legacy.example/editor/x.png" },
        { status: 201 },
      ),
    );
    const { onChange } = upload();
    await waitFor(() =>
      expect(toast.getHistory().slice(toastStart)).toContainEqual({
        type: "error",
        title: "Failed to upload image",
        dismissible: true,
        id: notificationId,
      }),
    );
    expect(JSON.stringify(onChange.mock.calls)).not.toContain("legacy.example");
  });

  it("shows the route's error and inserts nothing when it refuses the file", async () => {
    const toastStart = toast.getHistory().length;
    const notificationId: unknown = expect.any(Number);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json(
        { error: "Image file must be 5 MB or smaller." },
        { status: 413 },
      ),
    );
    const { onChange } = upload();
    await waitFor(() =>
      expect(toast.getHistory().slice(toastStart)).toContainEqual({
        type: "error",
        title: "Image file must be 5 MB or smaller.",
        dismissible: true,
        id: notificationId,
      }),
    );
    expect(JSON.stringify(onChange.mock.calls)).not.toContain("image");
  });

  it("reads no session in the page and sends no token, so the route reads the request's own cookie (D-18, AL-2671 N6 PR 1: no page script holds a session token)", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        Response.json(
          { url: "/api/media/44444444-4444-4444-8444-444444444444", path: "p" },
          { status: 201 },
        ),
      );

    const { onChange } = upload();
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith(
        expect.stringContaining(
          "/api/media/44444444-4444-4444-8444-444444444444",
        ),
      ),
    );
    const request = fetch.mock.calls[0];
    assert.isDefined(request);
    const [, init] = request;
    assert.isDefined(init);
    expect(new Headers(init.headers).has("authorization")).toBe(false);
  });
});
