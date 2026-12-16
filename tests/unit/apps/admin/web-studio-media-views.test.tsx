// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MediaNativeEditView } from "../../../../apps/admin/src/cms-ui/web-studio/media/document/MediaNativeEditView";
import { MediaNativeListView } from "../../../../apps/admin/src/cms-ui/web-studio/media/list/MediaNativeListView";

import type { ReactNode } from "react";

type UpdatePermission =
  | boolean
  | { permission: boolean; where: { tenant: { equals: string } } };

type Access = {
  permissions: { collections?: { media: { update: UpdatePermission } } };
  docPermissions: { update?: boolean };
};

const state = vi.hoisted((): Access => ({
  permissions: {},
  docPermissions: {},
}));

vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  () => ({
    useAuth: () => ({ permissions: state.permissions }),
    useDocumentInfo: () => ({
      id: "6b3b7f6e-9f0a-4c1d-8e2f-3a4b5c6d7e8f",
      data: { alt: "A new well" },
      docPermissions: state.docPermissions,
    }),
  }),
);

vi.mock(
  "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/list-workspace/NativeCollectionListView",
  () => ({
    NativeCollectionListView: ({
      studioActions,
    }: {
      studioActions?: ReactNode;
    }) => <div>{studioActions}</div>,
  }),
);

vi.mock(
  "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/NativeCollectionEditView",
  () => ({
    NativeCollectionEditView: ({
      documentActions,
    }: {
      documentActions?: ReactNode;
    }) => <div>{documentActions}</div>,
  }),
);

vi.mock("next/navigation", () => ({
  usePathname: () => "/web-studio/collections/media",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

beforeEach(() => {
  state.permissions = {};
  state.docPermissions = {};
});

afterEach(cleanup);

describe("the media library offers its controls only to people who may edit (WP6 rest, pull request 2)", () => {
  it.each([
    ["an unrestricted update", true],
    [
      "a tenant-scoped update, as Payload keeps it",
      { permission: true, where: { tenant: { equals: "t" } } },
    ],
  ] satisfies [string, UpdatePermission][])(
    "shows Upload image to an editor holding %s",
    (_label, update) => {
      state.permissions = { collections: { media: { update } } };
      render(
        <MediaNativeListView
          columnState={[]}
          hasCreatePermission={false}
          newDocumentURL="/web-studio/collections/media/create"
          viewType="list"
        />,
      );
      expect(screen.getByRole("button", { name: "Upload image" })).toBeTruthy();
    },
  );

  it("shows no Upload image to a reader", () => {
    state.permissions = { collections: { media: { update: false } } };
    render(
      <MediaNativeListView
        columnState={[]}
        hasCreatePermission={false}
        newDocumentURL="/web-studio/collections/media/create"
        viewType="list"
      />,
    );
    expect(screen.queryAllByRole("button", { name: "Upload image" })).toEqual(
      [],
    );
  });

  it("shows Delete image to an editor of the record and not to a reader", () => {
    state.docPermissions = { update: true };

    const { unmount } = render(
      <MediaNativeEditView
        documentSubViewType="default"
        formState={{}}
        viewType="document"
      />,
    );

    expect(screen.getByRole("button", { name: "Delete image" })).toBeTruthy();
    unmount();
    state.docPermissions = { update: false };
    render(
      <MediaNativeEditView
        documentSubViewType="default"
        formState={{}}
        viewType="document"
      />,
    );
    expect(screen.queryAllByRole("button", { name: "Delete image" })).toEqual(
      [],
    );
  });
});
