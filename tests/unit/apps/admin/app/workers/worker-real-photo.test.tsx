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

import { WorkerRealPhoto } from "../../../../../../apps/admin/features/mission-control/workers/worker-real-photo";
import type { Worker } from "../../../../../../apps/admin/features/mission-control/workers/workers-api";

const WORKER: Worker = {
  assignmentId: "00000000-0000-4000-8000-00000000c0c1",
  partyId: "00000000-0000-4000-8000-00000000d0d1",
  displayName: "Worker Kestrel",
  publicAlias: null,
  securityLevel: "sensitive",
  securityLevelSource: "manual",
  doNotPublish: false,
  hasLegalIdentity: true,
  hasLogin: true,
  createdAt: "2026-11-26T00:00:00+00:00",
};

const PATH = `/api/admin/workers/${WORKER.assignmentId}/real-photo`;
const photo = new File(["x"], "passport.png", { type: "image/png" });

const sent = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>();

beforeEach(() => {
  sent
    .mockReset()
    .mockResolvedValue(Response.json({ hasRealPhoto: true, changed: true }));
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path === "/api/auth/session"
      ? Promise.resolve(Response.json({ user: null }))
      : sent(path, init),
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open(name: string) {
  render(<WorkerRealPhoto worker={WORKER} />);
  fireEvent.click(screen.getByRole("button", { name }));

  return await screen.findByRole("dialog");
}

const reason = (dialog: HTMLElement, value: string) =>
  fireEvent.change(within(dialog).getByLabelText("Reason"), {
    target: { value },
  });

const press = (dialog: HTMLElement, name: string) =>
  fireEvent.click(within(dialog).getByRole("button", { name }));

describe("AL-2687 WP14: a worker's real photo in Mission Control", () => {
  it("sends the chosen picture and the reason once, then says it is saved", async () => {
    const dialog = await open("Set real photo for Worker Kestrel");
    fireEvent.change(within(dialog).getByLabelText("Photo"), {
      target: { files: [photo] },
    });
    reason(dialog, "New passport");
    press(dialog, "Save photo");
    press(dialog, "Saving…");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent).toHaveBeenCalledOnce();
    const [path, init] = sent.mock.calls[0] ?? [];
    expect(path).toBe(PATH);
    expect(init?.method).toBe("POST");
    const body = init?.body;

    if (!(body instanceof FormData)) {
      throw new TypeError("Expected a form");
    }

    expect(body.get("reason")).toBe("New passport");
    expect(body.get("file")).toBeInstanceOf(File);
    expect(new Headers(init?.headers).has("content-type")).toBe(false);
    expect(screen.getByRole("status").textContent).toBe("Real photo saved.");
  });

  it("asks for a picture and a reason before it sends anything, and moves focus to the first", async () => {
    const dialog = await open("Set real photo for Worker Kestrel");
    press(dialog, "Save photo");
    const field = within(dialog).getByLabelText("Photo");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(field);
    expect(within(dialog).getByText("Choose a photo.")).toBeTruthy();
    expect(within(dialog).getByText("Give a reason.")).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
  });

  it("refuses a picture of another type or over 4 MB without sending it", async () => {
    const dialog = await open("Set real photo for Worker Kestrel");
    reason(dialog, "New passport");

    for (const [file, text] of [
      [
        new File(["x"], "x.gif", { type: "image/gif" }),
        "Choose a JPEG, PNG or WebP picture.",
      ],
      [
        new File([new Uint8Array(4_000_001)], "x.png", { type: "image/png" }),
        "Choose a picture of 4 MB or less.",
      ],
    ] as const) {
      fireEvent.change(within(dialog).getByLabelText("Photo"), {
        target: { files: [file] },
      });
      press(dialog, "Save photo");
      expect(within(dialog).getByText(text)).toBeTruthy();
    }

    expect(sent).not.toHaveBeenCalled();
  });

  it("keeps the dialog open with the route's own words when the change is refused", async () => {
    sent.mockResolvedValue(
      Response.json(
        {
          error: "The photo could not be stored. Nothing was changed.",
          code: "PHOTO_NOT_STORED",
        },
        { status: 503 },
      ),
    );
    const dialog = await open("Set real photo for Worker Kestrel");
    fireEvent.change(within(dialog).getByLabelText("Photo"), {
      target: { files: [photo] },
    });
    reason(dialog, "New passport");
    press(dialog, "Save photo");
    await expect(
      within(dialog).findByText(
        "The photo could not be stored. Nothing was changed.",
      ),
    ).resolves.toBeTruthy();
  });

  it.each([
    [true, "Real photo removed."],
    [false, "No real photo was recorded."],
  ])("removes the photo with a reason (changed: %s)", async (changed, text) => {
    sent.mockResolvedValue(Response.json({ hasRealPhoto: false, changed }));
    const dialog = await open("Remove real photo for Worker Kestrel");
    press(dialog, "Remove photo");
    expect(within(dialog).getByText("Give a reason.")).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
    reason(dialog, "Asked to remove it");
    press(dialog, "Remove photo");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent).toHaveBeenCalledExactlyOnceWith(
      PATH,
      expect.objectContaining({
        method: "DELETE",
        body: JSON.stringify({ reason: "Asked to remove it" }),
      }),
    );
    expect(screen.getByRole("status").textContent).toBe(text);
  });
});
