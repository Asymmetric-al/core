// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import React from "react";
import { afterEach, assert, expect, test, vi } from "vitest";

const view = vi.hoisted(() => {
  const editorProps: { disabled?: boolean; readOnly?: boolean } = {};

  return {
    canWrite: true,
    editingPostId: null as string | null,
    selectedMedia: [] as { url: string; type: "image" }[],
    postContent: "",
    editorProps,
    handlePost: vi.fn(),
    setPostType: vi.fn(),
    setPostTitle: vi.fn(),
    setPostPrivacy: vi.fn(),
    setSelectedMedia: vi.fn(),
    cancelEditing: vi.fn(),
    saveHold: null as {
      message: string;
      refreshing: boolean;
      changed?: boolean;
    } | null,
    refreshHeldUpdate: vi.fn(),
    pendingEdit: null as { id: string; title: string } | null,
  };
});

// The editor loads lazily; the stand-in records its props and renders the
// shared editor the dynamic import would load.
vi.mock("next/dynamic", async () => {
  const { LegacyRichTextEditor } =
    await import("../../../../../../packages/ui/components/shadcn/rich-text-editor/legacy-rich-text-editor");

  return {
    default: () =>
      function EditorStandIn(
        props: React.ComponentProps<typeof LegacyRichTextEditor>,
      ) {
        view.editorProps = props;

        return <LegacyRichTextEditor {...props} />;
      },
  };
});

vi.mock(
  "../../../../../../apps/missionary/app/feed/feed-follow-requests",
  () => ({ FollowerRequestsCard: () => null }),
);

vi.mock(
  "../../../../../../apps/missionary/app/feed/use-worker-feed-page-view",
  async () => {
    const { useState } = await import("react");

    return {
      useWorkerFeedPageView: () => {
        const [editingPostId, setEditingPostId] = useState(view.editingPostId);

        return {
          canRead: true,
          canWrite: view.canWrite,
          hasUnsavedWriting: true,
          postType: "Update",
          setPostType: view.setPostType,
          postTitle: "Clinic opening",
          setPostTitle: view.setPostTitle,
          postContent: view.postContent,
          setPostContent: vi.fn(),
          activeTab: "published",
          setActiveTab: vi.fn(),
          editingPostId,
          postPrivacy: "public",
          setPostPrivacy: view.setPostPrivacy,
          selectedMedia: view.selectedMedia,
          setSelectedMedia: view.setSelectedMedia,
          lastSaved: null,
          isLoading: false,
          isSaving: false,
          isUploading: false,
          isLoadingRequests: false,
          isLoadingDrafts: false,
          isDeleting: false,
          deleteError: null,
          posts: [],
          drafts: [],
          pendingRequests: [],
          feedError: null,
          draftsError: false,
          requestsError: false,
          pendingEdit: view.pendingEdit,
          pendingDelete: null,
          reloadPosts: vi.fn(),
          reloadDrafts: vi.fn(),
          reloadRequests: vi.fn(),
          requestEditPost: vi.fn(),
          requestDeletePost: vi.fn(),
          cancelEditPost: vi.fn(),
          confirmEditPost: vi.fn(),
          cancelDeletePost: vi.fn(),
          confirmDeletePost: vi.fn(),
          cancelEditing: () => {
            view.cancelEditing();
            setEditingPostId(null);
          },
          handlePost: view.handlePost,
          handleResolveRequest: vi.fn(),
          saveHold: view.saveHold,
          refreshHeldUpdate: view.refreshHeldUpdate,
        };
      },
    };
  },
);

const { default: WorkerFeed } =
  await import("../../../../../../apps/missionary/app/feed/worker-feed-page-client");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  view.canWrite = true;
  view.editingPostId = null;
  view.selectedMedia = [];
  view.postContent = "";
  view.editorProps = {};
  view.saveHold = null;
  view.pendingEdit = null;
});

function describedBy(element: HTMLElement) {
  return (element.getAttribute("aria-describedby") ?? "").split(/\s+/);
}

function renderReadOnly() {
  view.canWrite = false;
  view.selectedMedia = [{ url: "/test-photo.png", type: "image" }];
  view.postContent = "<p>The clinic opens on Monday.</p>";
  render(<WorkerFeed />);
  const notice = screen.getByText(/Your updates are read-only/);
  expect(notice.id).not.toBe("");

  return notice;
}

test("sets the read-only notice in the composer's content, in the card's muted small text", () => {
  const notice = renderReadOnly();
  expect(notice.getAttribute("role")).toBe("status");
  // Inside the content spacing, ahead of the controls it describes.
  const content = notice.closest('[data-slot="card-content"]');
  expect(content).not.toBeNull();
  assert.isNotNull(content);
  expect(content.firstElementChild).toBe(notice);
  expect(notice.className.split(" ")).toEqual(
    expect.arrayContaining(["text-sm", "text-muted-foreground"]),
  );
});

test("makes the title read-only and says why when write access is revoked", () => {
  const notice = renderReadOnly();

  const title = screen.getByRole<HTMLInputElement>("textbox", {
    name: "Title",
  });

  expect(title.readOnly).toBe(true);
  expect(title.value).toBe("Clinic opening");
  expect(describedBy(title)).toContain(notice.id);
});

test("disables the type of update when write access is revoked", () => {
  renderReadOnly();
  const group = screen.getByRole("group", { name: "Type of update" });
  const chips = within(group).getAllByRole<HTMLButtonElement>("button");

  for (const chip of chips) {
    expect(chip.disabled).toBe(true);
  }

  const chip1 = chips[1];
  assert.isDefined(chip1);
  fireEvent.click(chip1);
  expect(view.setPostType).not.toHaveBeenCalled();
});

test("shows the kept draft read-only at full strength, described by the notice", async () => {
  const notice = renderReadOnly();

  const editor = await screen.findByRole("textbox", {
    name: "Ministry post content",
  });

  expect(editor.textContent).toBe("The clinic opens on Monday.");
  expect(editor.getAttribute("aria-readonly")).toBe("true");
  expect(editor.getAttribute("contenteditable")).toBe("false");
  expect(describedBy(editor)).toContain(notice.id);
  // Disabled would dim the whole editor, draft included, below readable contrast.
  expect(view.editorProps.disabled).toBeFalsy();
  expect(editor.closest(".opacity-50")).toBeNull();
  expect(document.querySelector(".opacity-50")).toBeNull();
});

test("keeps Save draft and Publish in the read-only editor, reachable but unusable, and says why", async () => {
  const notice = renderReadOnly();
  await screen.findByRole("textbox", { name: "Ministry post content" });
  // A read-only editor drops its formatting controls; its actions row stays.
  expect(screen.queryByRole("toolbar", { name: "Text formatting" })).toBeNull();

  for (const name of ["Save draft", "Publish"]) {
    const [action, ...extra] = screen.getAllByRole<HTMLButtonElement>(
      "button",
      { name, exact: true },
    );

    expect(extra).toHaveLength(0);
    assert.isDefined(action);
    expect(action.closest('[data-slot="editor-toolbar"]')).not.toBeNull();
    expect(action.getAttribute("aria-disabled")).toBe("true");
    expect(action.disabled).toBe(false);
    expect(describedBy(action)).toContain(notice.id);
    act(() => action.focus());
    expect(document.activeElement).toBe(action);
    fireEvent.click(action);
  }

  expect(view.handlePost).not.toHaveBeenCalled();
});

test("keeps the kept draft's word count readable while read-only", async () => {
  renderReadOnly();
  await screen.findByRole("textbox", { name: "Ministry post content" });
  const count = screen.getByText("5 words");
  expect(count.closest(".opacity-50")).toBeNull();
  // The editor counts its own words, as it does while writable.
  expect(count.closest('[data-slot="editor-toolbar"]')).not.toBeNull();
});

test("counts the read-only draft's words as the editor does", async () => {
  // Paragraphs part words; a mark inside a word does not.
  view.postContent = JSON.stringify({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "The clinic" }] },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "opens on Mon" },
          { type: "text", text: "day", marks: [{ type: "bold" }] },
          { type: "hardBreak" },
          { type: "text", text: "at nine." },
        ],
      },
    ],
  });
  const { unmount } = render(<WorkerFeed />);
  await expect(screen.findByText("7 words")).resolves.toBeTruthy();
  unmount();

  view.canWrite = false;
  render(<WorkerFeed />);
  await screen.findByRole("textbox", { name: "Ministry post content" });
  expect(screen.getByText("7 words")).toBeTruthy();
});

test("keeps Save draft in place, and focused, when write access is revoked under it", async () => {
  view.postContent = "<p>The clinic opens on Monday.</p>";
  const { rerender } = render(<WorkerFeed />);
  const save = await screen.findByRole("button", { name: "Save draft" });
  expect(save.closest('[data-slot="editor-toolbar"]')).not.toBeNull();
  act(() => save.focus());

  view.canWrite = false;
  rerender(<WorkerFeed />);
  expect(screen.getByRole("button", { name: "Save draft" })).toBe(save);
  expect(save.closest('[data-slot="editor-toolbar"]')).not.toBeNull();
  expect(save.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(save);
});

test("keeps the audience and photo controls focusable but unusable, and says why", () => {
  const notice = renderReadOnly();

  const audience = screen.getByRole<HTMLButtonElement>("button", {
    name: /Who can see this/,
  });

  expect(audience.getAttribute("aria-disabled")).toBe("true");
  expect(audience.disabled).toBe(false);
  expect(describedBy(audience)).toContain(notice.id);
  act(() => audience.focus());
  expect(document.activeElement).toBe(audience);
  fireEvent.click(audience);
  fireEvent.keyDown(audience, { key: "ArrowDown" });
  expect(screen.queryByRole("menu")).toBeNull();

  const remove = screen.getByRole<HTMLButtonElement>("button", {
    name: "Remove attached photo 1",
  });

  expect(remove.getAttribute("aria-disabled")).toBe("true");
  expect(remove.disabled).toBe(false);
  expect(describedBy(remove)).toContain(notice.id);
  fireEvent.click(remove);
  expect(view.setSelectedMedia).not.toHaveBeenCalled();
  expect(screen.getByAltText("Attached photo 1")).toBeTruthy();
});

test("leaves the composer usable and undescribed while write access holds", async () => {
  view.selectedMedia = [{ url: "/test-photo.png", type: "image" }];
  render(<WorkerFeed />);
  expect(screen.queryByText(/read-only/)).toBeNull();

  const title = screen.getByRole<HTMLInputElement>("textbox", {
    name: "Title",
  });

  expect(title.readOnly).toBe(false);
  expect(title.hasAttribute("aria-describedby")).toBe(false);
  expect(view.editorProps.disabled).toBeFalsy();
  expect(view.editorProps.readOnly).toBeFalsy();

  const editor = await screen.findByRole("textbox", {
    name: "Ministry post content",
  });

  expect(editor.hasAttribute("aria-describedby")).toBe(false);
  const audience = screen.getByRole("button", { name: /Who can see this/ });
  expect(audience.hasAttribute("aria-disabled")).toBe(false);
  expect(audience.hasAttribute("aria-describedby")).toBe(false);
  fireEvent.click(audience);
  await expect(screen.findByRole("menu")).resolves.toBeTruthy();
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  fireEvent.click(
    screen.getByRole("button", { name: "Remove attached photo 1" }),
  );
  expect(view.setSelectedMedia).toHaveBeenCalledOnce();
});

test("says in the composer that a save went through and the update needs a refresh, with a button that refreshes it, and keeps the writing (WP7 1b fix round, V1)", () => {
  const message =
    "Your last save went through. Refresh this update before you edit it again.";

  view.editingPostId = "draft-1";
  view.postContent = "<p>Two</p>";
  view.saveHold = { message, refreshing: false };
  const { rerender } = render(<WorkerFeed />);
  const notice = screen.getByText(message);
  expect(notice.getAttribute("role")).toBe("status");
  expect(notice.closest('[data-slot="card-content"]')).not.toBeNull();
  expect(view.editorProps.readOnly).toBeFalsy();
  fireEvent.click(screen.getByRole("button", { name: "Refresh update" }));
  expect(view.refreshHeldUpdate).toHaveBeenCalledOnce();
  view.saveHold = { message, refreshing: true };
  rerender(<WorkerFeed />);
  const refresh = screen.getByRole("button", { name: "Refresh update" });
  assert.instanceOf(refresh, HTMLButtonElement);
  expect(refresh.disabled).toBe(true);
});

test("keeps the hold's status region in the composer before any hold, so the hold's words are announced when they arrive (WP7 1d, item 18)", () => {
  const message =
    "Your last save went through. Refresh this update before you edit it again.";

  view.editingPostId = "draft-1";
  const { rerender } = render(<WorkerFeed />);
  const region = screen.getByTestId("save-hold-status");
  expect(region.getAttribute("role")).toBe("status");
  expect(region.textContent).toBe("");
  view.saveHold = { message, refreshing: false, changed: false };
  rerender(<WorkerFeed />);
  expect(screen.getByTestId("save-hold-status")).toBe(region);
  expect(region.textContent).toBe(message);
});

test("offers to reload an update whose stored words changed, with a button that loads it (WP7 1d, item 15)", () => {
  view.editingPostId = "draft-1";
  view.saveHold = {
    message:
      "This update changed while you were editing. Reload it before saving again.",
    refreshing: false,
    changed: true,
  };
  render(<WorkerFeed />);
  expect(screen.queryByRole("button", { name: "Refresh update" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Reload update" }));
  expect(view.refreshHeldUpdate).toHaveBeenCalledOnce();
});

test("does not tell a writer whose update is held to save a draft first, since that save would be held too (WP7 1d, item 15)", () => {
  view.editingPostId = "draft-1";
  view.saveHold = {
    message:
      "This update changed while you were editing. Reload it before saving again.",
    refreshing: false,
    changed: true,
  };
  view.pendingEdit = { id: "draft-1", title: "Clinic" };
  render(<WorkerFeed />);
  const dialog = screen.getByRole("alertdialog");
  expect(dialog.textContent).toContain(
    "Editing Clinic replaces what’s in the composer.",
  );
  expect(dialog.textContent).not.toContain("Save a draft first");
});

test.each([false, true])(
  "WP7 1e, issue 2850 item 30: a held page offers no save: Save draft and Publish are disabled while the hold stands (changed %s)",
  (changed) => {
    view.editingPostId = "draft-1";
    view.postContent = "<p>Two</p>";
    view.saveHold = {
      message: changed
        ? "This update changed while you were editing. Reload it before saving again."
        : "Your last save went through. Refresh this update before you edit it again.",
      refreshing: false,
      changed,
    };
    render(<WorkerFeed />);

    for (const name of ["Save draft", /^Publish/]) {
      const button = screen.getByRole<HTMLButtonElement>("button", { name });
      expect(button.disabled, String(name)).toBe(true);
    }

    const reload = screen.getByRole("button", {
      name: changed ? "Reload update" : "Refresh update",
    });

    assert.instanceOf(reload, HTMLButtonElement);
    expect(reload.disabled).toBe(false);
  },
);

test("moves focus to the composer heading when editing is cancelled", () => {
  view.editingPostId = "post-1";
  render(<WorkerFeed />);
  const cancel = screen.getByRole("button", { name: "Cancel editing" });
  act(() => cancel.focus());
  fireEvent.click(cancel);
  expect(view.cancelEditing).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "Cancel editing" })).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "Share an update" }),
  );
});
