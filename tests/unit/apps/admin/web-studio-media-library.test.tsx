// @vitest-environment jsdom

import { DocumentScopeProvider } from "@asym/database/document-scope";
import { rememberUpload } from "../../../../apps/admin/src/cms-ui/web-studio/media/media-upload";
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

import { loadWithLimits } from "../../../fixtures/cms-capacity";

import type {
  uploadMediaFile,
  registerUploadedMedia,
  deleteMediaFile,
  readUploads,
  MediaDeleteOutcome,
  RecoveryEntry,
} from "../../../../apps/admin/src/cms-ui/web-studio/media/media-upload";

const adapter = {
  upload: vi.fn<typeof uploadMediaFile>(),
  read: vi.fn<typeof readUploads>(),
  register: vi.fn<typeof registerUploadedMedia>(),
  remove: vi.fn<typeof deleteMediaFile>(),
};

const ASSET = "6b3b7f6e-9f0a-4c1d-8e2f-3a4b5c6d7e8f";

beforeEach(() => {
  localStorage.clear();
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
  const receipt = {
    assetId: ASSET,
    operationId: crypto.randomUUID(),
    details: { alt: "The river", credit: null, folder: null },
    byteSize: 1_572_864,
    mimeType: "image/jpeg",
    startedAt: new Date().toISOString(),
    resumeUntil: null,
    reason: null,
    registered: false,
  } as const;

  const scope = {
    tenantId: crypto.randomUUID(),
    userId: crypto.randomUUID(),
    assignmentId: crypto.randomUUID(),
    addressPrefix: "/web-studio",
  };

  const scoped = () => {
    window.history.replaceState(null, "", scope.addressPrefix);
    render(<DocumentScopeProvider scope={scope}>{null}</DocumentScopeProvider>);
    expect(rememberUpload(receipt.operationId)).toBe(receipt.operationId);
    localStorage.clear();
  };

  it("checks again on each open even if the previous answer was a retry", async () => {
    const retry = {
      ...receipt,
      status: "retry",
      reason: "service",
      next: "finish",
    } as const;

    adapter.read.mockResolvedValue([retry]);
    openUpload();
    await screen.findByText("Try again");

    for (const status of ["delayed", "ready"] as const) {
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      adapter.read.mockResolvedValue([
        { ...receipt, status, next: status === "ready" ? "library" : "finish" },
      ]);
      fireEvent.click(screen.getByRole("button", { name: /Upload image/ }));
      await screen.findByText(
        status === "ready"
          ? "Finish adding"
          : "This is taking longer than usual.",
      );
    }

    expect(adapter.read).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["failed", "choose"],
    ["expired", "choose"],
    ["support", "support"],
  ] as const)(
    "shows a %s result alongside the form until dismissed without counting it as unfinished",
    async (status, next) => {
      const rejected = {
        ...receipt,
        status,
        next,
        reason: status === "failed" ? "output_size" : null,
      } as const;

      adapter.read.mockResolvedValue([rejected]);
      openUpload();
      await screen.findByText("The river");
      expect(
        screen.queryByRole("button", { name: /unfinished/, hidden: true }),
      ).toBeNull();
      expect(screen.getByLabelText("Image file")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      fireEvent.click(screen.getByRole("button", { name: "Upload image" }));
      await waitFor(() => expect(adapter.read).toHaveBeenCalledTimes(2));
      expect(screen.queryByText("The river")).toBeNull();
      expect(screen.getByLabelText("Image file")).toBeTruthy();
    },
  );

  it("shows the smaller picture advice for oversized prepared bytes", async () => {
    adapter.read.mockResolvedValue([
      { ...receipt, status: "failed", reason: "output_size", next: "choose" },
    ]);
    openUpload();
    await expect(
      screen.findByText(
        "This picture is too large after we prepare it. Choose a smaller one.",
      ),
    ).resolves.toBeTruthy();
  });

  it.each([
    ["preparing", "check", "Check again"],
    ["failed", "choose", "We couldn’t use this image"],
    ["support", "support", "This keeps failing on our side"],
  ] as const)(
    "moves focus from the submitted form to its own new card for %s",
    async (status, next, name) => {
      openUpload();
      await waitFor(() => expect(adapter.read).toHaveBeenCalledOnce());
      adapter.upload.mockImplementationOnce(async (_file, details, options) => {
        adapter.read.mockResolvedValue([
          {
            ...receipt,
            details,
            operationId: options?.operationId ?? null,
            status,
            next,
            since: receipt.startedAt,
          },
        ]);

        return {
          ok: false,
          stage: "finalize",
          assetId: ASSET,
          checkStatus: true,
          message: "Preparing",
        };
      });
      fill();
      const submit = screen.getByRole("button", { name: "Upload" });
      submit.focus();
      fireEvent.click(submit);
      const role = status === "preparing" ? "button" : "heading";
      const target = await screen.findByRole(role, { name });
      expect(document.activeElement).toBe(target);
    },
  );

  it("shows when preparation started and moves focus to retry when our attempt fails", async () => {
    const since = new Date().toISOString();
    adapter.read
      .mockResolvedValueOnce([
        { ...receipt, status: "preparing", since, next: "check" },
      ])
      .mockResolvedValue([
        {
          ...receipt,
          status: "retry",
          since,
          next: "finish",
          reason: "service",
        },
      ]);
    openUpload();
    await screen.findByText(/Preparing your picture since/);
    const status = within(screen.getByRole("dialog")).getByRole("status");
    expect(status.textContent).toContain("Preparing your picture since");
    expect(status.textContent).toContain(new Date(since).toLocaleString());
    expect(screen.queryByText("Try again")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(document.activeElement).toBe(retry);
    expect(status.textContent).toContain("on our side");
    expect(adapter.upload).not.toHaveBeenCalled();
  });

  it("leaves the keyboard where it is when another picture changes by itself", async () => {
    const other = {
      ...receipt,
      assetId: crypto.randomUUID(),
      operationId: crypto.randomUUID(),
      status: "waiting",
      next: "send",
    } as const;

    adapter.read
      .mockResolvedValueOnce([
        {
          ...receipt,
          status: "preparing",
          since: receipt.startedAt,
          next: "check",
        },
        other,
      ])
      .mockResolvedValue([
        { ...receipt, status: "ready", next: "library" },
        other,
      ]);
    openUpload();
    const file = await screen.findByLabelText("Choose the original image");
    file.focus();
    fireEvent.focus(window);
    const finish = await screen.findByRole("button", { name: "Finish adding" });
    expect(document.activeElement).toBe(file);
    finish.focus();
    expect(document.activeElement).toBe(finish);
  });

  it.each([
    ["delayed", "finish", "This is taking longer than usual."],
    ["support", "support", "This keeps failing on our side"],
    ["contained", "none", "This image is unavailable"],
    ["failed", "choose", "We couldn’t use this image"],
  ] as const)(
    "shows only the next action for a %s picture",
    async (status, next, title) => {
      adapter.read.mockResolvedValue([
        {
          ...receipt,
          status,
          next,
          since: receipt.startedAt,
          reason: status === "failed" ? "animated" : null,
        },
      ]);
      openUpload();
      await screen.findByText(title);
      expect(screen.queryByText("Try again")).toBeNull();
      expect(screen.queryByText("Finish adding")).toBeNull();
      expect(Boolean(screen.queryByText("Check again"))).toBe(
        status === "delayed",
      );
      expect(Boolean(screen.queryByText("Choose another picture"))).toBe(
        status === "failed",
      );
      expect(Boolean(screen.queryByText(/moving pictures/))).toBe(
        status === "failed",
      );
      expect(Boolean(screen.queryByText(new RegExp(ASSET)))).toBe(
        status === "support",
      );
    },
  );

  it("waits until sending ends to check after focus and reconnect", async () => {
    const active =
      Promise.withResolvers<Awaited<ReturnType<typeof uploadMediaFile>>>();

    adapter.upload.mockReturnValueOnce(active.promise);
    openUpload();
    await waitFor(() => expect(adapter.read).toHaveBeenCalledOnce());
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    fireEvent(window, new Event("focus"));
    fireEvent(window, new Event("online"));
    expect(adapter.read).toHaveBeenCalledOnce();
    active.resolve({ ok: true, id: ASSET });
    await waitFor(() => expect(adapter.read).toHaveBeenCalledTimes(2));
  });

  it("retries the file still shown in the form when the start request never arrived", async () => {
    adapter.upload
      .mockResolvedValueOnce({
        ok: false,
        stage: "start",
        message: "Try sending again.",
      })
      .mockResolvedValueOnce({ ok: true, id: ASSET });
    const uploaded = openUpload();
    const file = photo();
    fill({ file });
    const send = screen.getByRole("button", { name: "Upload" });
    fireEvent.click(send);
    await screen.findByText("Try sending again.");
    fireEvent.click(send);
    await waitFor(() => expect(uploaded).toHaveBeenCalledWith(ASSET));
    expect(adapter.upload.mock.calls[1]?.[0]).toBe(file);
    expect(adapter.upload.mock.calls[1]?.[2]?.operationId).toBe(
      adapter.upload.mock.calls[0]?.[2]?.operationId,
    );
  });

  it("lets a person replace a retained file immediately after it becomes unreadable", async () => {
    openUpload();
    await waitFor(() => expect(adapter.read).toHaveBeenCalledOnce());
    adapter.upload
      .mockImplementationOnce(async (_file, details, options) => {
        adapter.read.mockResolvedValue([
          {
            ...receipt,
            details,
            operationId: options?.operationId ?? null,
            status: "waiting",
            next: "send",
          },
        ]);

        return { ok: false, stage: "upload", message: "Sending paused." };
      })
      .mockResolvedValueOnce({
        ok: false,
        stage: "start",
        message: "Choose the file again.",
      });
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    fireEvent.click(await screen.findByRole("button", { name: "Send again" }));
    await screen.findByText("Choose the file again.");
    const input = screen.getByLabelText("Choose the original image");
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it("shows the size in MB and makes finishing the main action", async () => {
    adapter.read.mockResolvedValue([
      { ...receipt, status: "waiting", next: "send" },
    ]);
    openUpload();
    await screen.findByText("Waiting for your image");
    expect(screen.getByText(/1.5 MB/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Upload another image" }).dataset
        .variant,
    ).toBe("outline");
  });

  it.each(["Cancel", "Upload another image"])(
    "clears the completed notice on %s",
    async (name) => {
      scoped();
      rememberUpload(receipt.operationId);
      adapter.read.mockResolvedValue([
        { ...receipt, registered: true, status: "added", next: "none" },
      ]);
      openUpload();
      await screen.findByText("Added to the library");
      fireEvent.click(screen.getByRole("button", { name }));
      expect(rememberUpload()).toBeNull();
      expect(screen.queryByText("Added to the library")).toBeNull();
    },
  );

  it("keeps a resumed registration error until the library confirms the upload", async () => {
    scoped();
    const ready = { ...receipt, status: "ready", next: "library" } as const;
    adapter.read.mockResolvedValue([ready]);
    adapter.register.mockResolvedValueOnce({
      ok: false,
      stage: "register",
      assetId: ASSET,
      message: "Check the library again.",
    });
    openUpload();
    fireEvent.click(
      await screen.findByRole("button", { name: "Finish adding" }),
    );
    await waitFor(() => expect(adapter.read).toHaveBeenCalledTimes(2));
    await screen.findByText("Check the library again.");
    expect(rememberUpload()).toBe(receipt.operationId);
    adapter.read.mockResolvedValue([
      { ...receipt, registered: true, status: "added", next: "none" },
    ]);
    fireEvent(window, new Event("online"));
    await screen.findByText("Added to the library");
    expect(screen.queryByText("Check the library again.")).toBeNull();
    expect(screen.queryByText("Try again")).toBeNull();
  });

  it("drops a pending retry as soon as the picture appears in the library", async () => {
    adapter.read
      .mockResolvedValueOnce([{ ...receipt, status: "ready", next: "library" }])
      .mockResolvedValueOnce([
        {
          ...receipt,
          status: "added",
          saved: receipt.details,
          next: "library",
        },
      ])
      .mockRejectedValueOnce(new Error("Offline"));
    adapter.register.mockResolvedValueOnce({
      ok: false,
      stage: "register",
      assetId: ASSET,
      message: "Check the library again.",
    });
    openUpload();
    fireEvent.click(
      await screen.findByRole("button", { name: "Finish adding" }),
    );
    await screen.findByRole("button", { name: "Confirm addition" });
    fireEvent(window, new Event("online"));
    await screen.findByText("We can’t check your uploads right now.");
    expect(screen.queryByText("Try again")).toBeNull();
  });

  it.each([
    ["Confirm addition", "added", receipt.details],
    ["Keep library details", "conflict", { ...receipt.details, alt: "Edited" }],
  ] as const)(
    "says why “%s” failed until the library confirms the upload",
    async (name, status, saved) => {
      const entry = { ...receipt, status, saved, next: "library" } as const;
      adapter.read
        .mockResolvedValueOnce([entry])
        .mockResolvedValueOnce([{ ...entry, byteSize: 2_097_152 }]);
      adapter.register.mockResolvedValueOnce({
        ok: false,
        stage: "register",
        assetId: ASSET,
        message: "Check the library again.",
      });
      openUpload();
      fireEvent.click(await screen.findByRole("button", { name }));
      await screen.findByText(/2 MB/);
      expect(screen.queryByText("Check the library again.")).not.toBeNull();
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name }).disabled,
      ).toBe(false);
      adapter.read.mockResolvedValue([
        { ...receipt, registered: true, status: "added", next: "none" },
      ]);
      fireEvent(window, new Event("online"));
      await waitFor(() =>
        expect(screen.queryByText("Check the library again.")).toBeNull(),
      );
    },
  );

  it.each([
    ["Confirm addition", "added", receipt.details],
    ["Keep library details", "conflict", { ...receipt.details, alt: "Edited" }],
  ] as const)(
    "never offers to add a picture again when “%s” fails without a connection",
    async (name, status, saved) => {
      adapter.read
        .mockResolvedValueOnce([{ ...receipt, status, saved, next: "library" }])
        .mockRejectedValue(new Error("Offline"));
      adapter.register.mockResolvedValueOnce({
        ok: false,
        stage: "register",
        assetId: ASSET,
        message: "Check your connection.",
      });
      openUpload();
      fireEvent.click(await screen.findByRole("button", { name }));
      await screen.findByText("We can’t check your uploads right now.");
      expect(screen.queryByText("Finish adding this stored image")).toBeNull();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    },
  );

  it("says why and lets go of a picture that was deleted somewhere else", async () => {
    adapter.read.mockResolvedValueOnce([
      { ...receipt, status: "added", saved: receipt.details, next: "library" },
    ]);
    adapter.register.mockResolvedValueOnce({
      ok: false,
      stage: "register",
      assetId: ASSET,
      message: "This image no longer exists.",
    });
    openUpload();
    fireEvent.click(
      await screen.findByRole("button", { name: "Confirm addition" }),
    );
    await screen.findByText("This image no longer exists.");
    await waitFor(() =>
      expect(screen.queryByText("Finish adding this stored image")).toBeNull(),
    );
    expect(screen.getByLabelText("Image file")).toBeTruthy();
    expect(screen.getByText("This image no longer exists.")).toBeTruthy();
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(adapter.read).toHaveBeenCalledTimes(3));
    expect(adapter.read.mock.calls[2]?.[0]).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Upload image" })).toBeTruthy();
  });

  it("still finds an unfinished upload when the dialog closes before the first check ends", async () => {
    const check =
      Promise.withResolvers<Awaited<ReturnType<typeof readUploads>>>();

    adapter.read.mockReturnValueOnce(check.promise);
    openUpload();
    await waitFor(() => expect(adapter.read).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    check.resolve([{ ...receipt, status: "ready", next: "library" }]);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Upload image (1 unfinished)",
      }),
    );
    await screen.findByRole("button", { name: "Finish adding" });
  });

  it("keeps a form that somebody has begun when an unfinished upload turns up late", async () => {
    const check =
      Promise.withResolvers<Awaited<ReturnType<typeof readUploads>>>();

    adapter.read.mockReturnValueOnce(check.promise);
    adapter.upload.mockResolvedValueOnce({ ok: true, id: ASSET });
    const uploaded = openUpload();
    await waitFor(() => expect(adapter.read).toHaveBeenCalledOnce());
    fill({ alt: "A new well" });

    const unfinished = {
      ...receipt,
      assetId: crypto.randomUUID(),
      status: "ready",
      next: "library",
    } as const;

    adapter.read.mockResolvedValue([unfinished]);
    check.resolve([unfinished]);
    await screen.findByRole("button", {
      name: "Upload image (1 unfinished)",
      hidden: true,
    });
    expect(screen.queryByRole("button", { name: "Finish adding" })).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>("Alt text").value).toBe(
      "A new well",
    );
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    await waitFor(() => expect(uploaded).toHaveBeenCalledWith(ASSET));
    fireEvent.click(
      screen.getByRole("button", { name: "Upload image (1 unfinished)" }),
    );
    await screen.findByRole("button", { name: "Finish adding" });
  });

  const unfinished = {
    ...receipt,
    assetId: crypto.randomUUID(),
    operationId: crypto.randomUUID(),
    status: "ready",
    next: "library",
  } as const;

  const openWhileChecking = async () => {
    const check =
      Promise.withResolvers<Awaited<ReturnType<typeof readUploads>>>();

    adapter.read.mockReturnValueOnce(check.promise);
    const uploaded = openUpload();
    await waitFor(() => expect(adapter.read).toHaveBeenCalledOnce());

    return { uploaded, answer: check.resolve };
  };

  it.each(["Image file", "Alt text", "Credit", "Folder"])(
    "keeps a form in which only “%s” is filled in",
    async (label) => {
      const { answer } = await openWhileChecking();

      fireEvent.change(screen.getByLabelText(label), {
        target:
          label === "Image file" ? { files: [photo()] } : { value: "A well" },
      });
      answer([unfinished]);
      await screen.findByRole("button", {
        name: "Upload image (1 unfinished)",
        hidden: true,
      });
      expect(screen.getByLabelText(label)).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Finish adding" }),
      ).toBeNull();
    },
  );

  it.each(["start", "finalize"] as const)(
    "keeps the form and what was typed when its file is refused at %s next to another unfinished upload",
    async (stage) => {
      const { uploaded, answer } = await openWhileChecking();

      adapter.read.mockResolvedValue([unfinished]);
      adapter.upload
        .mockResolvedValueOnce({
          ok: false,
          stage,
          message: "This file is empty. Choose another image.",
        })
        .mockResolvedValueOnce({ ok: true, id: ASSET });
      fill({ alt: "A new well" });
      answer([unfinished]);
      fireEvent.click(screen.getByRole("button", { name: "Upload" }));
      await screen.findByText("This file is empty. Choose another image.");
      await waitFor(() => expect(adapter.read).toHaveBeenCalledTimes(2));
      expect(screen.getByLabelText<HTMLInputElement>("Alt text").value).toBe(
        "A new well",
      );
      expect(
        screen.queryByRole("button", { name: "Finish adding" }),
      ).toBeNull();
      const other = photo();
      fireEvent.change(screen.getByLabelText("Image file"), {
        target: { files: [other] },
      });
      fireEvent.click(screen.getByRole("button", { name: "Upload" }));
      await waitFor(() => expect(uploaded).toHaveBeenCalledWith(ASSET));
      expect(adapter.upload.mock.calls[1]?.[0]).toBe(other);
    },
  );

  const failedUpload = (
    stage: "upload" | "finalize",
    message: string,
    own: Pick<RecoveryEntry, "status" | "next">,
  ) =>
    adapter.upload.mockImplementationOnce(async (_file, details, options) => {
      adapter.read.mockResolvedValueOnce([
        {
          ...receipt,
          ...own,
          details,
          operationId: options?.operationId ?? null,
        },
        unfinished,
      ]);

      return { ok: false, stage, assetId: ASSET, message };
    });

  it("keeps what was typed when the server cannot use the picture, and sends the next one as a new upload", async () => {
    const { uploaded, answer } = await openWhileChecking();
    failedUpload("finalize", "Image exceeds 25 megapixel limit", {
      status: "failed",
      next: "choose",
    });
    adapter.upload.mockResolvedValueOnce({ ok: true, id: ASSET });
    fill({ alt: "A new well" });
    fireEvent.change(screen.getByLabelText("Credit"), {
      target: { value: "Team" },
    });
    answer([unfinished]);
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    await screen.findByText("Image exceeds 25 megapixel limit");
    await screen.findByRole("button", {
      name: "Upload image (1 unfinished)",
      hidden: true,
    });
    expect(screen.getByText("Image exceeds 25 megapixel limit")).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>("Alt text").value).toBe(
      "A new well",
    );
    expect(screen.getByLabelText<HTMLInputElement>("Credit").value).toBe(
      "Team",
    );
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    await waitFor(() => expect(uploaded).toHaveBeenCalledWith(ASSET));
    expect(adapter.upload.mock.calls[1]?.[2]?.operationId).not.toBe(
      adapter.upload.mock.calls[0]?.[2]?.operationId,
    );
  });

  const editAfterUnansweredTry = async () => {
    const { uploaded, answer } = await openWhileChecking();
    answer([]);
    adapter.read.mockRejectedValueOnce(new Error("offline"));
    adapter.upload.mockResolvedValueOnce({
      ok: false,
      stage: "start",
      message: "The server could not be reached.",
    });
    fill({ alt: "A new well" });
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    await screen.findByText(/can’t check your uploads right now/);
    fireEvent.change(screen.getByLabelText("Alt text"), {
      target: { value: "The new well in Kisumu" },
    });
    fireEvent.change(screen.getByLabelText("Credit"), {
      target: { value: "Team" },
    });
    adapter.upload.mockImplementationOnce(async (_file, _details, options) => {
      adapter.read.mockResolvedValue([
        {
          ...receipt,
          details: { alt: "A new well", credit: null, folder: null },
          operationId: options?.operationId ?? null,
          status: "waiting",
          next: "send",
        },
      ]);

      return { ok: false, stage: "start", message: "Nothing was replaced." };
    });
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    await screen.findByText(/Your changes are still in the form/);

    return uploaded;
  };

  it("keeps changed details when the unanswered first try turns up, and adds them only as a new upload", async () => {
    const uploaded = await editAfterUnansweredTry();
    expect(screen.getByLabelText<HTMLInputElement>("Alt text").value).toBe(
      "The new well in Kisumu",
    );
    expect(screen.getByLabelText<HTMLInputElement>("Credit").value).toBe(
      "Team",
    );
    expect(screen.queryByRole("button", { name: "Stop upload" })).toBeNull();
    adapter.upload.mockResolvedValueOnce({ ok: true, id: ASSET });
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    await waitFor(() => expect(uploaded).toHaveBeenCalledWith(ASSET));

    const [first, refused, added] = adapter.upload.mock.calls;
    expect(refused?.[2]?.operationId).toBe(first?.[2]?.operationId);
    expect(added?.[2]?.operationId).not.toBe(first?.[2]?.operationId);
    expect(added?.[1]).toEqual({
      alt: "The new well in Kisumu",
      credit: "Team",
      folder: null,
    });
  });

  it("offers the unanswered first try with its own details once somebody cancels the changed form", async () => {
    await editAfterUnansweredTry();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Upload image (1 unfinished)",
      }),
    );
    await screen.findByLabelText("Choose the original image");
    expect(screen.getByText("A new well")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop upload" })).toBeTruthy();
  });

  it("keeps showing the other uploads when a paused one is finished in another tab", async () => {
    openUpload();
    await waitFor(() => expect(adapter.read).toHaveBeenCalledOnce());
    failedUpload("upload", "Sending paused.", {
      status: "waiting",
      next: "send",
    });
    fill({ alt: "A new well" });
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    const again = await screen.findByRole("button", { name: "Send again" });
    expect(again).toHaveProperty("disabled", false);
    adapter.read.mockResolvedValue([unfinished]);
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(screen.queryByText("A new well")).toBeNull());
    expect(screen.getByRole("button", { name: "Finish adding" })).toBeTruthy();
    expect(screen.queryByLabelText("Image file")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Upload another image" }),
    );
    expect(screen.getByLabelText<HTMLInputElement>("Alt text").value).toBe("");
  });

  it("lets go of a picture that another tab added and then deleted", async () => {
    adapter.read.mockResolvedValueOnce([
      { ...receipt, status: "ready", next: "library" },
    ]);
    adapter.register.mockResolvedValueOnce({
      ok: false,
      stage: "register",
      assetId: ASSET,
      message: "This image no longer exists.",
    });
    openUpload();
    fireEvent.click(
      await screen.findByRole("button", { name: "Finish adding" }),
    );
    await screen.findByText("This image no longer exists.");
    await screen.findByLabelText("Image file");
    expect(screen.getByText("This image no longer exists.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Upload image" })).toBeTruthy();
  });

  it("never shows the refusal of an earlier picture on a form for a new one", async () => {
    const entry = {
      ...receipt,
      status: "conflict",
      saved: { ...receipt.details, alt: "Edited" },
      next: "library",
    } as const;

    adapter.read
      .mockResolvedValueOnce([entry])
      .mockResolvedValueOnce([{ ...entry, byteSize: 2_097_152 }]);
    adapter.register.mockResolvedValueOnce({
      ok: false,
      stage: "register",
      assetId: ASSET,
      message: "The saved details are different.",
    });
    openUpload();
    fireEvent.click(
      await screen.findByRole("button", { name: "Keep library details" }),
    );
    await screen.findByText(/2 MB/);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent(window, new Event("focus"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Upload image" }),
    );
    expect(screen.getByLabelText("Image file")).toBeTruthy();
    expect(screen.queryByText("The saved details are different.")).toBeNull();
  });

  it("keeps a finished notice that arrived behind a form until somebody has seen it", async () => {
    scoped();
    rememberUpload(receipt.operationId);
    const { answer } = await openWhileChecking();
    fill();
    answer([{ ...receipt, registered: true, status: "added", next: "none" }]);

    const recent = await screen.findByRole("button", {
      name: "Upload image · Recent uploads",
      hidden: true,
    });

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(rememberUpload()).toBe(receipt.operationId);
    fireEvent.click(recent);
    await screen.findByText("Added to the library");
  });

  it("uses a check that was still running when the dialog closed over an unfinished upload", async () => {
    const waiting = { ...receipt, status: "waiting", next: "send" } as const;

    const later =
      Promise.withResolvers<Awaited<ReturnType<typeof readUploads>>>();

    adapter.read
      .mockResolvedValueOnce([waiting])
      .mockReturnValueOnce(later.promise);
    openUpload();
    await screen.findByText("Waiting for your image");
    fireEvent(window, new Event("focus"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    const arrived = { ...receipt, status: "uploaded", next: "finish" } as const;
    adapter.read.mockResolvedValue([arrived]);
    later.resolve([arrived]);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Upload image (1 unfinished)",
      }),
    );
    await screen.findByText("Your image arrived");
    expect(adapter.read).toHaveBeenCalledTimes(3);
  });

  it("can confirm an existing library record without resending the image", async () => {
    adapter.read.mockResolvedValue([
      { ...receipt, status: "added", saved: receipt.details, next: "library" },
    ]);
    adapter.register.mockResolvedValueOnce({ ok: true, id: ASSET });
    const uploaded = openUpload();
    fireEvent.click(
      await screen.findByRole("button", { name: "Confirm addition" }),
    );
    await waitFor(() => expect(uploaded).toHaveBeenCalledWith(ASSET));
    expect(adapter.register).toHaveBeenCalledExactlyOnceWith(
      ASSET,
      receipt.details,
    );
    expect(adapter.upload).not.toHaveBeenCalled();
  });

  it("lets the uploader accept a colleague's saved details without replacing them", async () => {
    const saved = { ...receipt.details, alt: "Edited" };
    adapter.read.mockResolvedValue([
      { ...receipt, status: "conflict", saved, next: "library" },
    ]);
    adapter.register.mockResolvedValueOnce({ ok: true, id: ASSET });
    const uploaded = openUpload();
    fireEvent.click(
      await screen.findByRole("button", { name: "Keep library details" }),
    );
    await waitFor(() => expect(uploaded).toHaveBeenCalledWith(ASSET));
    expect(adapter.register).toHaveBeenCalledExactlyOnceWith(
      ASSET,
      receipt.details,
      saved,
    );
  });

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
    const recovered = {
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
      .mockResolvedValueOnce([
        { ...recovered, status: "unknown", next: "check" },
      ])
      .mockResolvedValue([{ ...recovered, status: "waiting", next: "send" }]);
    openUpload();
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
    const file = await screen.findByLabelText("Choose the original image");
    await waitFor(() => expect(document.activeElement).toBe(file));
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

  it("still offers to finish a picture that became ready while somebody was asked about stopping it", async () => {
    adapter.read
      .mockResolvedValueOnce([
        { ...receipt, status: "uploaded", next: "finish" },
      ])
      .mockResolvedValue([{ ...receipt, status: "ready", next: "library" }]);
    openUpload();
    fireEvent.click(await screen.findByRole("button", { name: "Stop upload" }));
    screen.getByRole("button", { name: "Keep upload" });
    fireEvent(window, new Event("focus"));
    const finish = await screen.findByRole("button", { name: "Finish adding" });
    expect(document.activeElement).toBe(finish);
    expect(screen.queryByRole("button", { name: "Keep upload" })).toBeNull();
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

  it("shows the profile limits for new, expired and oversized uploads", async () => {
    const { MediaUploadButton: Upload } = await loadWithLimits(
      [
        ["picture.uploadBytes", 2 * 1024 * 1024],
        ["picture.pixels", 9_000_000],
        ["picture.resumeHours", 6],
      ],
      () =>
        import("../../../../apps/admin/src/cms-ui/web-studio/media/media-library-controls"),
    );

    adapter.read.mockResolvedValue([
      { ...receipt, status: "expired", next: "choose" },
      {
        ...receipt,
        assetId: crypto.randomUUID(),
        operationId: crypto.randomUUID(),
        status: "failed",
        reason: "pixels",
        next: "choose",
      },
    ]);
    render(<Upload read={adapter.read} onUploaded={vi.fn<() => void>()} />);
    fireEvent.click(screen.getByRole("button", { name: "Upload image" }));
    await screen.findByText(/hours for sending/);

    const dialog = screen.getByRole("dialog", { name: "Upload image" });

    expect.soft(dialog.textContent).toContain("up to 2 MB and 9 megapixels.");
    expect
      .soft(dialog.textContent)
      .toContain("The 6 hours for sending this image have passed");
    expect(dialog.textContent).toContain(
      "This picture has more than 9 million pixels.",
    );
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
    adapter.upload.mockImplementationOnce(async (_file, details, options) => {
      adapter.read.mockResolvedValueOnce([
        {
          ...receipt,
          details,
          operationId: options?.operationId ?? null,
          status: "ready",
          next: "library",
        },
      ]);

      return {
        ok: false,
        stage: "register",
        assetId: ASSET,
        message: "Something went wrong.",
      };
    });
    adapter.register.mockResolvedValueOnce({ ok: true, id: ASSET });
    const onUploaded = openUpload();
    fill();
    fireEvent.click(await screen.findByRole("button", { name: "Upload" }));
    const finish = await screen.findByRole("button", { name: "Finish adding" });
    expect(screen.getByText("Something went wrong.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    fireEvent.click(finish);
    await waitFor(() => expect(onUploaded).toHaveBeenCalledWith(ASSET));
    expect(adapter.register).toHaveBeenCalledWith(ASSET, {
      alt: "A new well",
      credit: null,
      folder: null,
    });
    expect(adapter.upload).toHaveBeenCalledOnce();
  });

  it("offers a stored image for retry after the dialog is closed and opened again, and never uploads it twice", async () => {
    scoped();
    adapter.read.mockRejectedValue(new Error("Offline"));
    adapter.upload.mockImplementationOnce(async (_file, _details, options) => {
      rememberUpload(options?.operationId);

      return {
        ok: false,
        stage: "register",
        assetId: ASSET,
        message: "The library did not answer.",
      };
    });
    adapter.register.mockResolvedValueOnce({ ok: true, id: ASSET });
    const onUploaded = openUpload();
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    await screen.findByRole("button", { name: "Try again" });
    expect(rememberUpload()).toBeTruthy();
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
    expect(rememberUpload()).toBeNull();
    expect(adapter.upload).toHaveBeenCalledOnce();
  });

  it("keeps a stored image available after closing, even while another upload succeeds", async () => {
    const second = "bae75cd7-9229-46e8-8d5f-e1282f7a99f1";
    adapter.read.mockRejectedValue(new Error("Offline"));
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

  it("still says why a delete failed when somebody has taken the image over since", async () => {
    const answer = Promise.withResolvers<MediaDeleteOutcome>();
    adapter.remove.mockReturnValueOnce(answer.promise);

    const control = (isHeld: boolean) => (
      <MediaDeleteButton
        remove={adapter.remove}
        id={ASSET}
        isHeld={isHeld}
        label="A new well"
        onDeleted={vi.fn<() => void>()}
      />
    );

    const { rerender } = render(control(false));
    fireEvent.click(screen.getByRole("button", { name: "Delete image" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    rerender(control(true));
    answer.resolve({ ok: false, message: "Forbidden" });
    await expect(
      within(screen.getByRole("alertdialog")).findByRole("alert"),
    ).resolves.toHaveProperty(
      "textContent",
      expect.stringContaining("Forbidden"),
    );
    expect(
      screen.getByRole("button", { name: "Delete" }).hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Delete image" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(adapter.remove).toHaveBeenCalledOnce();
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
    adapter.read.mockRejectedValue(new Error("Offline"));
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
    {
      heading: "We couldn’t confirm the deletion",
      isUnknown: true,
      message:
        "We don’t know yet whether the image was deleted. Check your connection, then try again.",
    },
    {
      heading: "Image deletion could not finish",
      isUnknown: false,
      message: "We could not confirm removal from the library. Try again.",
    },
  ])(
    "heads the failure “$message” with a heading true before and after the file is gone",
    async ({ heading, isUnknown, message }) => {
      adapter.remove.mockResolvedValueOnce({ isUnknown, message, ok: false });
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

      expect(alert.textContent).toBe(`${heading}${message}`);
      expect(alert.textContent).not.toContain("The image was not deleted");
    },
  );
});
