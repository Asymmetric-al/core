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
  MediaContainButton,
  MediaDeleteButton,
  MediaUploadButton,
} from "../../../../apps/admin/src/cms-ui/web-studio/media/media-library-controls";
import { dropFocusLikeABrowser } from "./drop-focus-like-a-browser";

import type {
  deleteMediaFile,
  registerUploadedMedia,
  uploadMediaFile,
} from "../../../../apps/admin/src/cms-ui/web-studio/media/media-upload";

const UNDER_LOAD = { timeout: 10_000 };
const ASSET = "6b3b7f6e-9f0a-4c1d-8e2f-3a4b5c6d7e8f";
const TOO_LARGE = "Image exceeds 25 megapixel limit";
const NOT_ADDED = "The image was stored but not added to the library.";

const adapter = {
  upload: vi.fn<typeof uploadMediaFile>(),
  register: vi.fn<typeof registerUploadedMedia>(),
  remove: vi.fn<typeof deleteMediaFile>(),
};

function afterATrip<T>(answer: T) {
  return () =>
    new Promise<T>((resolve) => {
      setTimeout(() => resolve(answer), 5);
    });
}

let stopDropping: () => void;

beforeEach(() => {
  adapter.upload.mockReset();
  adapter.register.mockReset();
  adapter.remove.mockReset();
  stopDropping = dropFocusLikeABrowser();
});

afterEach(() => {
  stopDropping();
  cleanup();
  vi.unstubAllGlobals();
});

function press(button: HTMLElement) {
  button.focus();
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
}

async function focusedReason(dialog: HTMLElement) {
  const alert = await within(dialog).findByRole("alert", {}, UNDER_LOAD);
  await waitFor(() => expect(document.activeElement).toBe(alert), UNDER_LOAD);

  return alert.textContent;
}

async function openUpload() {
  render(
    <MediaUploadButton
      upload={adapter.upload}
      register={adapter.register}
      onUploaded={vi.fn<() => void>()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Upload image" }));
  const dialog = await screen.findByRole("dialog", { name: "Upload image" });

  await waitFor(
    () => expect(dialog.contains(document.activeElement)).toBe(true),
    UNDER_LOAD,
  );

  fireEvent.change(within(dialog).getByLabelText("Image file"), {
    target: {
      files: [
        new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], "well.jpg", {
          type: "image/jpeg",
        }),
      ],
    },
  });
  fireEvent.change(within(dialog).getByLabelText("Alt text"), {
    target: { value: "A new well" },
  });

  return dialog;
}

describe("FR-91: a refused media change puts focus on the reason, never on the page behind the dialog", () => {
  it("after a refused upload, and again when the same upload is refused in the same words", async () => {
    adapter.upload.mockImplementation(
      afterATrip({
        ok: false as const,
        stage: "finalize" as const,
        assetId: ASSET,
        message: TOO_LARGE,
      }),
    );
    const dialog = await openUpload();

    press(within(dialog).getByRole("button", { name: "Upload" }));
    await expect(focusedReason(dialog)).resolves.toContain(TOO_LARGE);

    press(within(dialog).getByRole("button", { name: "Upload" }));
    await waitFor(() => expect(adapter.upload).toHaveBeenCalledTimes(2));
    await expect(focusedReason(dialog)).resolves.toContain(TOO_LARGE);
  });

  it("after a stored image was not added to the library, and again when Try again is refused in the same words", async () => {
    adapter.upload.mockImplementation(
      afterATrip({
        ok: false as const,
        stage: "register" as const,
        assetId: ASSET,
        message: NOT_ADDED,
      }),
    );
    adapter.register.mockImplementation(
      afterATrip({
        ok: false as const,
        stage: "register" as const,
        assetId: ASSET,
        message: NOT_ADDED,
      }),
    );
    const dialog = await openUpload();

    press(within(dialog).getByRole("button", { name: "Upload" }));
    await expect(focusedReason(dialog)).resolves.toContain(NOT_ADDED);

    press(within(dialog).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(adapter.register).toHaveBeenCalledOnce());
    await expect(focusedReason(dialog)).resolves.toContain(NOT_ADDED);
  });

  it("after a refused containment", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        afterATrip(
          Response.json(
            { error: "You can’t contain this image." },
            { status: 403 },
          ),
        ),
      ),
    );
    render(
      <MediaContainButton
        id={ASSET}
        label="Well"
        onContained={vi.fn<() => void>()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Contain image" }));
    const dialog = await screen.findByRole("alertdialog");

    await waitFor(
      () => expect(dialog.contains(document.activeElement)).toBe(true),
      UNDER_LOAD,
    );

    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "Shows a protected place" },
    });

    press(within(dialog).getByRole("button", { name: "Contain now" }));
    await expect(focusedReason(dialog)).resolves.toContain(
      "Image containment could not finish",
    );
  });

  it("after a refused delete", async () => {
    adapter.remove.mockImplementation(
      afterATrip({
        ok: false as const,
        message: "A published page still uses this image.",
      }),
    );
    render(
      <MediaDeleteButton
        id={ASSET}
        label="Well"
        remove={adapter.remove}
        onDeleted={vi.fn<() => void>()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete image" }));
    const dialog = await screen.findByRole("alertdialog");

    await waitFor(
      () => expect(dialog.contains(document.activeElement)).toBe(true),
      UNDER_LOAD,
    );

    press(within(dialog).getByRole("button", { name: "Delete" }));
    await expect(focusedReason(dialog)).resolves.toContain(
      "A published page still uses this image.",
    );
  });
});
