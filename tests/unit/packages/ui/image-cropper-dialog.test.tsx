// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ImageCropper } from "@asym/ui/components/primitives/image-cropper";

const LOAD_ERROR = "Failed to load image. Please try a different file.";

function stubImageThatFires(outcome: "load" | "error") {
  vi.stubGlobal(
    "Image",
    class ImageThatFires extends EventTarget {
      onload: ((event: Event) => void) | null = null;

      onerror: ((event: Event) => void) | null = null;

      source = "";

      constructor() {
        super();
        this.addEventListener("load", (event) => {
          this.onload?.(event);
        });
        this.addEventListener("error", (event) => {
          this.onerror?.(event);
        });
      }

      get src() {
        return this.source;
      }

      set src(value: string) {
        this.source = value;
        queueMicrotask(() => {
          this.dispatchEvent(new Event(outcome));
        });
      }
    },
  );
}

function renderCropper(onCancel: () => void) {
  render(
    <ImageCropper
      image="data:image/png;base64,iVBORw0KGgo="
      open
      onCancel={onCancel}
      onCropComplete={vi.fn<(croppedImage: Blob) => void>()}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ImageCropper", () => {
  it("shows the load error when the image fails, and Close cancels", async () => {
    stubImageThatFires("error");

    const onCancel = vi.fn<() => void>();

    renderCropper(onCancel);
    await screen.findByText(LOAD_ERROR, {}, { timeout: 5000 });

    const closeButton = screen
      .getAllByRole("button", { name: "Close" })
      .find((button) => button.dataset.slot !== "dialog-close");

    if (closeButton === undefined) {
      throw new Error("The load error has no Close button.");
    }

    fireEvent.click(closeButton);

    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("keeps the crop dialog when the image loads", async () => {
    stubImageThatFires("load");
    renderCropper(vi.fn<() => void>());

    await expect(
      screen.findByRole("dialog", { name: "Crop Image" }),
    ).resolves.toBeTruthy();
    await new Promise((resolve) => {
      setTimeout(resolve, 200);
    });
    expect(screen.queryByText(LOAD_ERROR)).toBeNull();
  });

  it("cancels when the dialog is dismissed with Escape", async () => {
    stubImageThatFires("load");

    const onCancel = vi.fn<() => void>();

    renderCropper(onCancel);
    fireEvent.keyDown(
      await screen.findByRole("dialog", { name: "Crop Image" }),
      { key: "Escape" },
    );

    await waitFor(() => {
      expect(onCancel).toHaveBeenCalledOnce();
    });
  });

  it("moves zoom and rotation from the keyboard", async () => {
    stubImageThatFires("load");
    renderCropper(vi.fn<() => void>());

    const zoom = await screen.findByRole("slider", { name: "Zoom" });
    const rotation = screen.getByRole("slider", { name: "Rotation" });

    fireEvent.keyDown(zoom, { key: "ArrowRight" });
    fireEvent.keyDown(rotation, { key: "ArrowRight" });

    await waitFor(() => {
      expect(zoom.getAttribute("aria-valuetext")).toBe("1.1 times");
    });
    expect(rotation.getAttribute("aria-valuetext")).toBe("1 degrees");
    expect(screen.getByText("1°")).toBeTruthy();
  });
});
