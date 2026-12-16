// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import path from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Media } from "../../../../apps/admin/src/cms/collections/media";
import { Navigation } from "../../../../apps/admin/src/cms/collections/navigation";
import { Pages } from "../../../../apps/admin/src/cms/collections/pages";
import { STUDIO_DOCUMENT_TAB_COMPONENT } from "../../../../apps/admin/src/cms-ui/web-studio/shell/document-tabs";
import { StudioDocumentTab } from "../../../../apps/admin/src/cms-ui/web-studio/shell/studio-document-tab";

import { postgresAdapter } from "../../../../apps/admin/node_modules/@payloadcms/db-postgres/dist/index.js";
import {
  BasePayload,
  buildConfig,
  createPayloadRequest,
} from "../../../../apps/admin/node_modules/payload/dist/index.js";
import type { DocumentTabServerProps } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import type { ReactNode } from "react";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Payload tab links and version counts read the active editor route and versions provider, absent from this server tab render.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js")
    >()),
    DocumentTabLink: ({
      adminRoute,
      baseClass,
      children,
      href,
    }: {
      adminRoute: string;
      baseClass: string;
      children?: ReactNode;
      href: string;
    }) => (
      <a className={baseClass} href={`${adminRoute}/doc${href}`}>
        {children}
      </a>
    ),
    VersionsPill: () => <span data-testid="versions-pill">3</span>,
  }),
);

afterEach(cleanup);

const COLLECTIONS = [
  ["media", Media],
  ["navigation", Navigation],
  ["pages", Pages],
] satisfies [string, typeof Pages][];

const payload = new BasePayload();

payload.config = await buildConfig({
  secret: "",
  db: postgresAdapter({ pool: {} }),
  telemetry: false,
  routes: { admin: "/web-studio" },
});

const req = await createPayloadRequest({ payload, user: null });

function unexpected(): never {
  throw new Error("Unexpected server operation while rendering a Studio tab");
}

function tabProps(viewPath: string): DocumentTabServerProps {
  return {
    path: viewPath,
    permissions: {},
    req,
    i18n: req.i18n,
    payload: req.payload,
    server: {
      forbidden: unexpected,
      getCookies: unexpected,
      getHeaders: () => req.headers,
      notFound: unexpected,
      permanentRedirect: unexpected,
      redirect: unexpected,
      setCookie: unexpected,
      unauthorized: unexpected,
    },
  };
}

function renderInTabList(viewPath: string) {
  return render(
    <ul data-testid="tabs">{StudioDocumentTab(tabProps(viewPath))}</ul>,
  );
}

describe("Studio document tabs", () => {
  it.each(COLLECTIONS)(
    "%s renders its Edit, Versions and API tabs with the Studio tab (D-18: WP6 part 2b leaves three edited collections)",
    (file, collection) => {
      const edit = collection.admin?.components?.views?.edit;
      expect(edit).toHaveProperty(
        "default.Component",
        expect.stringMatching(/NativeEditView/),
      );

      for (const view of ["default", "versions", "api"]) {
        expect(edit, `${file} ${view}`).toHaveProperty(
          `${view}.tab.Component`,
          STUDIO_DOCUMENT_TAB_COMPONENT,
        );
      }

      // Payload keeps its stock Versions and API views only while these
      // entries carry no `Component` key.
      expect(edit).not.toHaveProperty("versions.Component");
      expect(edit).not.toHaveProperty("api.Component");
    },
  );

  it.each([
    ["/", "Edit", "/web-studio/doc"],
    ["/versions", "Versions", "/web-studio/doc/versions"],
    ["/api", "API", "/web-studio/doc/api"],
  ])(
    "renders the %s tab as a list item holding its link",
    (viewPath, label, href) => {
      renderInTabList(viewPath);
      const list = screen.getByTestId("tabs");
      expect([...list.children].map((child) => child.tagName)).toEqual(["LI"]);
      const link = screen.getByRole("link", { name: new RegExp(`^${label}`) });
      expect(link.getAttribute("href")).toBe(href);
      expect(link.closest("li")).not.toBeNull();
    },
  );

  it("shows the version count pill only on the Versions tab", () => {
    renderInTabList("/versions");
    expect(screen.getByTestId("versions-pill")).toBeTruthy();
    cleanup();
    renderInTabList("/api");
    expect(screen.queryByTestId("versions-pill")).toBeNull();
  });

  it("renders nothing for a view it does not know", () => {
    renderInTabList("/unknown");
    expect(screen.getByTestId("tabs").children).toHaveLength(0);
  });

  it("keeps the stock tab colors for tabs drawn in list items", () => {
    const css = readFileSync(
      path.join(
        process.cwd(),
        "apps/admin/src/cms-ui/web-studio/shell/studio-stock-views.css",
      ),
      "utf-8",
    ).replaceAll(/\s+/g, " ");

    expect(css).toContain(
      ".doc-tabs__tabs > li > .btn { color: var(--color-text-secondary);",
    );
    expect(css).toMatch(
      /\.doc-tabs__tabs > li > \.btn:hover, \.doc-tabs__tabs > li > \.btn--style-pill \{ color: var\(--color-text\);/,
    );
  });
});
