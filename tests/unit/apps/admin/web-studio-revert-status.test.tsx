// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { NativeRevertToPublished } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/native-revert-status";

interface RevisionInfo {
  id?: number;
  collectionSlug?: string;
  hasPublishedDoc: boolean;
  unpublishedVersionCount: number;
  isTrashed: boolean;
  docPermissions: { update: boolean };
}

let info: RevisionInfo;

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Payload's document provider loads permissions and version state from the editor. Revert must stay disabled for a changed revision and disappear for each ineligible document.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  () => ({ useDocumentInfo: () => info }),
);

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  info = {
    id: 13,
    collectionSlug: "pages",
    hasPublishedDoc: true,
    unpublishedVersionCount: 2,
    isTrashed: false,
    docPermissions: { update: true },
  };

  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test("withholds unsafe revert until server-side revision fencing is available", () => {
  render(<NativeRevertToPublished />);
  expect(
    screen.queryByRole("button", { name: "Revert to published" }),
  ).toBeNull();

  const unavailable = screen.getByRole("button", {
    name: "Revert unavailable",
  });

  expect(unavailable.hasAttribute("disabled")).toBe(true);
  expect(unavailable.getAttribute("title")).toContain("newer saves");
  fireEvent.click(unavailable);
  expect(fetchMock).not.toHaveBeenCalled();
});

test.each([
  ["a published document with nothing newer", { unpublishedVersionCount: 0 }],
  ["a draft that was never published", { hasPublishedDoc: false }],
  ["a viewer who cannot edit", { docPermissions: { update: false } }],
  ["a trashed document", { isTrashed: true }],
  ["a collection without a slug", { collectionSlug: undefined }],
  ["an unsaved document", { id: undefined }],
])("stays out of the bar for %s", (_label, override) => {
  info = { ...info, ...override };
  const view = render(<NativeRevertToPublished />);
  expect(view.container.textContent).toBe("");
  expect(fetchMock).not.toHaveBeenCalled();
});
