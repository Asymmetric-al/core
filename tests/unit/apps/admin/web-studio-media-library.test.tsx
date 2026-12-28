// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MediaDeleteButton,
  MediaUploadButton,
  mediaThumbnail,
} from "../../../../apps/admin/src/cms-ui/web-studio/media/media-library-controls";

import type {
  uploadMediaFile,
  registerUploadedMedia,
  deleteMediaFile,
  readUploads,
} from "../../../../apps/admin/src/cms-ui/web-studio/media/media-upload";

const adapter = {
  upload: vi.fn<typeof uploadMediaFile>(),
  read: vi.fn<typeof readUploads>(),
  register: vi.fn<typeof registerUploadedMedia>(),
  remove: vi.fn<typeof deleteMediaFile>(),
};

const ASSET = "6b3b7f6e-9f0a-4c1d-8e2f-3a4b5c6d7e8f";

beforeEach(() => {
  adapter.upload.mockReset();
  adapter.read.mockReset().mockResolvedValue([]);
  adapter.register.mockReset();
  adapter.remove.mockReset();
});

afterEach(cleanup);

const photo = () =>
  new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], "well.jpg", {
    type: "image/jpeg",
  });

function openUpload(
  onUploaded = vi.fn<
    NonNullable<Parameters<typeof MediaUploadButton>[0]["onUploaded"]>
  >(),
) {
  render(
    <MediaUploadButton
      read={adapter.read}
      upload={adapter.upload}
      register={adapter.register}
      onUploaded={onUploaded}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Upload image" }));

  return onUploaded;
}

function fill({ file = photo(), alt = "A new well" } = {}) {
  fireEvent.change(screen.getByLabelText("Image file"), {
    target: { files: [file] },
  });
  fireEvent.change(screen.getByLabelText("Alt text"), {
    target: { value: alt },
  });
}

describe("the media library's upload control (WP6 rest, pull request 2)", () => {
  it("finds the original details after remount and only adds the missing library record", async () => {
    const details = { alt: "Across the river", credit: "Team", folder: null };
    adapter.read.mockResolvedValue([
      {
        assetId: ASSET,
        operationId: crypto.randomUUID(),
        details,
        startedAt: new Date().toISOString(),
        resumeUntil: null,
        status: "ready",
        registered: false,
        reason: null,
        next: "library",
        byteSize: 50,
        mimeType: "image/jpeg",
      },
    ]);
    adapter.register.mockResolvedValueOnce({ ok: true, id: ASSET });
    const onUploaded = openUpload();

    fireEvent.click(
      await screen.findByRole("button", { name: "Finish adding" }),
    );
    await waitFor(() => expect(onUploaded).toHaveBeenCalledWith(ASSET));
    expect(adapter.register).toHaveBeenCalledExactlyOnceWith(ASSET, details);
    expect(adapter.upload).not.toHaveBeenCalled();
  });

  it("announces a recovered check and returns focus after keeping the upload", async () => {
    const receipt = {
      assetId: ASSET,
      operationId: crypto.randomUUID(),
      details: { alt: "The garden", credit: null, folder: null },
      startedAt: new Date().toISOString(),
      resumeUntil: null,
      registered: false,
      reason: null,
      byteSize: 50,
      mimeType: "image/jpeg",
    } satisfies Omit<
      Awaited<ReturnType<typeof readUploads>>[number],
      "status" | "next"
    >;

    adapter.read
      .mockResolvedValueOnce([{ ...receipt, status: "unknown", next: "check" }])
      .mockResolvedValue([{ ...receipt, status: "waiting", next: "send" }]);
    openUpload();
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
    const file = await screen.findByLabelText("Choose the original image");
    expect(document.activeElement).toBe(file);
    expect(
      within(screen.getByRole("dialog")).getByRole("status").textContent,
    ).toContain("Waiting for your image");
    fireEvent.click(screen.getByRole("button", { name: "Stop upload" }));
    const keep = screen.getByRole("button", { name: "Keep upload" });
    expect(document.activeElement).toBe(keep);
    fireEvent.click(keep);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Stop upload" }),
    );
  });

  it("keeps an unavailable check distinct from an empty list", async () => {
    adapter.read.mockRejectedValue(new Error("offline"));
    openUpload();
    await expect(
      screen.findByText(/can’t check your uploads right now/),
    ).resolves.toBeTruthy();
    expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
  });

  it("is a named button that opens a form with a named file field and alt text", async () => {
    openUpload();
    await expect(
      screen.findByRole("dialog", { name: "Upload image" }),
    ).resolves.toBeTruthy();
    expect(screen.getByLabelText("Image file")).toBeTruthy();
    expect(screen.getByLabelText("Alt text")).toBeTruthy();
    expect(screen.getByLabelText("Credit")).toBeTruthy();
    expect(screen.getByLabelText("Folder")).toBeTruthy();
  });

  it("says when visitors can see the image", async () => {
    openUpload();

    const dialog = await screen.findByRole("dialog", { name: "Upload image" });

    expect(dialog.textContent).toContain(
      "A JPEG, PNG or WebP image up to 15 MB and 25 megapixels. Visitors can see it once a page that uses it is published.",
    );
    expect(dialog.textContent).not.toContain("until publishing arrives");
  });

  it("asks for a file and alt text before it sends anything", async () => {
    openUpload();
    fireEvent.click(await screen.findByRole("button", { name: "Upload" }));
    await expect(
      screen.findByText("Choose an image to upload."),
    ).resolves.toBeTruthy();
    expect(
      screen.getByText("Describe the image for people who cannot see it."),
    ).toBeTruthy();
    expect(adapter.upload).not.toHaveBeenCalled();
  });

  it("shows that it is uploading, then closes and tells the library", async () => {
    const { promise, resolve: finish } =
      Promise.withResolvers<Awaited<ReturnType<typeof uploadMediaFile>>>();

    adapter.upload.mockReturnValueOnce(promise);
    const onUploaded = openUpload();
    fill();
    fireEvent.click(await screen.findByRole("button", { name: "Upload" }));
    const busy = await screen.findByRole("button", { name: "Uploading…" });
    expect(
      busy.hasAttribute("disabled") ||
        busy.getAttribute("aria-disabled") === "true",
    ).toBe(true);
    expect(adapter.upload).toHaveBeenCalledWith(
      expect.any(File),
      {
        alt: "A new well",
        credit: null,
        folder: null,
      },
      expect.any(Object),
    );
    expect(adapter.upload.mock.calls[0]?.[2]?.operationId).toMatch(
      /^[0-9a-f-]{36}$/,
    );
    finish({ ok: true, id: ASSET });
    await waitFor(() => expect(onUploaded).toHaveBeenCalledWith(ASSET));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows a refusal (an image over the limit) and keeps the form open", async () => {
    adapter.upload.mockResolvedValueOnce({
      ok: false,
      stage: "finalize",
      assetId: ASSET,
      message: "Image exceeds 25 megapixel limit",
    });
    const onUploaded = openUpload();
    fill();
    fireEvent.click(await screen.findByRole("button", { name: "Upload" }));
    await expect(
      within(screen.getByRole("dialog")).findByRole("alert"),
    ).resolves.toHaveProperty(
      "textContent",
      expect.stringContaining("Image exceeds 25 megapixel limit"),
    );
    expect(onUploaded).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("offers to finish a registration that failed after the file was stored, without uploading again", async () => {
    adapter.upload.mockResolvedValueOnce({
      ok: false,
      stage: "register",
      assetId: ASSET,
      message: "Something went wrong.",
    });
    adapter.register.mockResolvedValueOnce({ ok: true, id: ASSET });
    const onUploaded = openUpload();
    fill();
    fireEvent.click(await screen.findByRole("button", { name: "Upload" }));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(onUploaded).toHaveBeenCalledWith(ASSET));
    expect(adapter.register).toHaveBeenCalledWith(ASSET, {
      alt: "A new well",
      credit: null,
      folder: null,
    });
    expect(adapter.upload).toHaveBeenCalledOnce();
  });

  it("offers a stored image for retry after the dialog is closed and opened again, and never uploads it twice", async () => {
    adapter.upload.mockResolvedValueOnce({
      ok: false,
      stage: "register",
      assetId: ASSET,
      message: "The library did not answer.",
    });
    adapter.register.mockResolvedValueOnce({ ok: true, id: ASSET });
    const onUploaded = openUpload();
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    await screen.findByRole("button", { name: "Try again" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: /^Upload image/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));

    await waitFor(() => expect(onUploaded).toHaveBeenCalledWith(ASSET));
    expect(adapter.register).toHaveBeenCalledExactlyOnceWith(ASSET, {
      alt: "A new well",
      credit: null,
      folder: null,
    });
    expect(adapter.upload).toHaveBeenCalledOnce();
  });

  it("keeps a stored image available after closing, even while another upload succeeds", async () => {
    const second = "bae75cd7-9229-46e8-8d5f-e1282f7a99f1";
    adapter.upload
      .mockResolvedValueOnce({
        ok: false,
        stage: "register",
        assetId: ASSET,
        message: "The library did not answer.",
      })
      .mockResolvedValueOnce({ ok: true, id: second });
    adapter.register.mockResolvedValueOnce({ ok: true, id: ASSET });
    const onUploaded = openUpload();
    fill();
    fireEvent.change(screen.getByLabelText("Credit"), {
      target: { value: " Team " },
    });
    fireEvent.change(screen.getByLabelText("Folder"), {
      target: { value: " Wells " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    await screen.findByRole("button", { name: "Try again" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /Upload image/ }));
    expect(screen.getByText("A new well")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Upload another image" }),
    );
    expect(screen.queryByText("Choose an image to upload.")).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText("Image file"));
    fill({ alt: "Another image" });
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    await waitFor(() => expect(onUploaded).toHaveBeenCalledWith(second));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /1 unfinished/ }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(onUploaded).toHaveBeenCalledWith(ASSET));
    expect(adapter.register).toHaveBeenCalledExactlyOnceWith(ASSET, {
      alt: "A new well",
      credit: "Team",
      folder: "Wells",
    });
    expect(adapter.upload).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Upload image" }));
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});

describe("the media library's delete control (WP6 rest, pull request 2)", () => {
  it("offers to finish a deletion whose file is already gone", async () => {
    adapter.remove.mockResolvedValueOnce({
      ok: false,
      message: "Not yet.",
      fileDeleted: true,
    });
    const onFileDeleted = vi.fn<() => void>();

    const control = (fileDeleted: boolean) => (
      <MediaDeleteButton
        remove={adapter.remove}
        id={ASSET}
        label="A new well"
        fileDeleted={fileDeleted}
        onFileDeleted={onFileDeleted}
        onDeleted={vi.fn<() => void>()}
      />
    );

    const { rerender } = render(control(false));
    fireEvent.click(screen.getByRole("button", { name: "Delete image" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(onFileDeleted).toHaveBeenCalledOnce());
    rerender(control(true));
    expect(
      screen.getByRole("alertdialog", { name: "Finish deleting this image?" })
        .textContent,
    ).toContain("The file is already deleted.");
  });

  it("asks first, then deletes and tells the library", async () => {
    adapter.remove.mockResolvedValueOnce({ ok: true });
    const onDeleted = vi.fn<() => void>();
    render(
      <MediaDeleteButton
        remove={adapter.remove}
        id={ASSET}
        label="A new well"
        onDeleted={onDeleted}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete image" }));
    await expect(
      screen.findByRole("alertdialog", { name: "Delete this image?" }),
    ).resolves.toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith());
    expect(adapter.remove).toHaveBeenCalledWith(ASSET);
  });

  it("shows why a delete failed and deletes nothing more", async () => {
    adapter.remove.mockResolvedValueOnce({ ok: false, message: "Forbidden" });
    const onDeleted = vi.fn<() => void>();
    render(
      <MediaDeleteButton
        remove={adapter.remove}
        id={ASSET}
        label="A new well"
        onDeleted={onDeleted}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete image" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await expect(
      within(screen.getByRole("alertdialog")).findByRole("alert"),
    ).resolves.toHaveProperty(
      "textContent",
      expect.stringContaining("Forbidden"),
    );
    expect(onDeleted).not.toHaveBeenCalled();
  });
});

describe("the media library's dialogs are never left busy, and keep a stored file's retry (fix round F4)", () => {
  it("ends an upload whose request throws: the failure shows, Upload works again and the dialog closes", async () => {
    adapter.upload.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    openUpload();
    fill();
    fireEvent.click(await screen.findByRole("button", { name: "Upload" }));
    await expect(
      within(screen.getByRole("dialog")).findByRole("alert"),
    ).resolves.toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Upload" }).hasAttribute("disabled"),
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps Try again when the registration retry throws", async () => {
    adapter.upload.mockResolvedValueOnce({
      ok: false,
      stage: "register",
      assetId: ASSET,
      message: "Something went wrong.",
    });
    adapter.register.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    openUpload();
    fill();
    fireEvent.click(await screen.findByRole("button", { name: "Upload" }));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Try again" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    expect(adapter.upload).toHaveBeenCalledOnce();
  });

  it("ends a delete whose request throws: the failure shows and Delete and Cancel work again", async () => {
    adapter.remove.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    render(
      <MediaDeleteButton
        remove={adapter.remove}
        id={ASSET}
        label="A new well"
        onDeleted={vi.fn<() => void>()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete image" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await expect(
      within(screen.getByRole("alertdialog")).findByRole("alert"),
    ).resolves.toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Delete" }).hasAttribute("disabled"),
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });
});

describe("the media library's dialogs open from the shared triggers and close with Cancel (fix round F6)", () => {
  it("returns focus to Upload image when the dialog closes, and its Cancel closes it", async () => {
    openUpload();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Upload image" }),
      ),
    );
  });

  it("disables Cancel while an upload is running", async () => {
    adapter.upload.mockReturnValueOnce(new Promise(() => {}));
    openUpload();
    fill();
    fireEvent.click(await screen.findByRole("button", { name: "Upload" }));
    await screen.findByRole("button", { name: "Uploading…" });
    expect(
      screen.getByRole("button", { name: "Cancel" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("returns focus to Delete image when the confirmation closes", async () => {
    render(
      <MediaDeleteButton
        remove={adapter.remove}
        id={ASSET}
        label="A new well"
        onDeleted={vi.fn<() => void>()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete image" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Delete image" }),
      ),
    );
  });
});

describe("the upload form checks what the registration checks, and leads to the first field to fix (fix rounds F8 and F9)", () => {
  it.each([
    ["Alt text", "Alt text"],
    ["Credit", "Credit"],
    ["Folder", "Folder"],
  ])(
    "refuses %s over 500 characters before anything is sent, and focuses it",
    async (label) => {
      openUpload();
      fill();
      fireEvent.change(screen.getByLabelText(label), {
        target: { value: "x".repeat(501) },
      });
      fireEvent.click(await screen.findByRole("button", { name: "Upload" }));
      const field = screen.getByLabelText(label);
      await waitFor(() => expect(document.activeElement).toBe(field));
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(screen.getByText(/at most 500 characters/)).toBeTruthy();
      expect(adapter.upload).not.toHaveBeenCalled();
    },
  );

  it("focuses the file field first when the file and the alt text are both missing", async () => {
    openUpload();
    const upload = await screen.findByRole("button", { name: "Upload" });
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText("Image file")),
    );
    upload.focus();
    fireEvent.click(upload);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText("Image file")),
    );
  });

  it("focuses the alt text when only it is missing", async () => {
    openUpload();
    fill({ alt: "  " });
    fireEvent.click(await screen.findByRole("button", { name: "Upload" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText("Alt text")),
    );
  });
});

describe("the upload dialog fits a short viewport and 200% zoom (round 2, G4)", () => {
  it("scrolls its content inside the dialog, with the shared dialog's own option", async () => {
    openUpload();
    const dialog = await screen.findByRole("dialog", { name: "Upload image" });
    expect(dialog.className).toContain("overflow-y-auto");
    expect(dialog.className).toContain("max-h-[calc(100dvh");
  });
});

describe("the media library's thumbnails (invariant 5)", () => {
  it("come from the signed-in media route's smallest variant", () => {
    expect(mediaThumbnail({ id: ASSET.toUpperCase(), alt: "x" })).toBe(
      `/api/media/${ASSET}?variant=w320`,
    );
    expect(mediaThumbnail({ id: 7 })).toBeNull();
    expect(
      mediaThumbnail({ id: ASSET, url: "https://x.supabase.co/storage/a.jpg" }),
    ).toBe(`/api/media/${ASSET}?variant=w320`);
  });
});

describe("the delete dialog says what is true at each stage (WP7 item zero, #2839 10:03)", () => {
  it.each([
    "The image could not be deleted. Check your connection and try again.",
    "We could not confirm removal from the library. Try again.",
  ])(
    "heads the failure “%s” with a heading true before and after the file is gone",
    async (message) => {
      adapter.remove.mockResolvedValueOnce({ ok: false, message });
      render(
        <MediaDeleteButton
          remove={adapter.remove}
          id={ASSET}
          label="A new well"
          onDeleted={vi.fn<() => void>()}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Delete image" }));
      fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

      const alert = await within(screen.getByRole("alertdialog")).findByRole(
        "alert",
      );

      expect(alert.textContent).toContain("Image deletion could not finish");
      expect(alert.textContent).toContain(message);
      expect(alert.textContent).not.toContain("The image was not deleted");
    },
  );
});
