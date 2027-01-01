// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import path from "node:path";

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Activity } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Media } from "../../../../apps/admin/src/cms/collections/media";
import { Navigation } from "../../../../apps/admin/src/cms/collections/navigation";
import { Pages } from "../../../../apps/admin/src/cms/collections/pages";
import { STUDIO_DOCUMENT_TAB_COMPONENT } from "../../../../apps/admin/src/cms-ui/web-studio/shell/document-tabs";
import { StudioDocumentTab } from "../../../../apps/admin/src/cms-ui/web-studio/shell/studio-document-tab";
import { WebStudioDocument } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document";

import { postgresAdapter } from "../../../../apps/admin/node_modules/@payloadcms/db-postgres/dist/index.js";
import {
  BasePayload,
  buildConfig,
  createPayloadRequest,
} from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";

import type { DocumentTabServerProps } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import type { ReactNode } from "react";

const fixture = vi.hoisted(() => ({ info: {} }));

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
    useDocumentInfo: () => fixture.info,
    useModal: () => ({
      closeModal: vi.fn(),
      isModalOpen: () => false,
      modalState: {},
    }),
    useRouter: () => ({ push: vi.fn() }),
    useRouteTransition: () => ({ startRouteTransition: vi.fn() }),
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

      expect(edit).not.toHaveProperty("api.Component");
    },
  );

  it("uses page history for the list and comparison and keeps the other editors unchanged", () => {
    const edit = Pages.admin?.components?.views?.edit;
    expect(edit).toHaveProperty(
      "versions.Component",
      expect.stringContaining("PageHistory"),
    );
    expect(edit).toHaveProperty(
      "version.Component",
      expect.stringContaining("PageHistory"),
    );

    for (const collection of [Media, Navigation]) {
      expect(collection.admin?.components?.views?.edit).not.toHaveProperty(
        "versions.Component",
      );
    }
  });

  it.each([
    ["/", "Edit", "/web-studio/doc"],
    ["/versions", "Versions", "/web-studio/doc/versions"],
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
    expect(screen.queryByRole("link")).toBeNull();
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

describe("AL-2671: restoring from the Versions view", () => {
  const DOC = "11111111-1111-4111-8111-111111111111";
  const VERSION = "77777777-7777-4777-8777-777777777777";
  const OPENED = "2026-12-01T08:00:00.000Z";
  const VERSION_PAGE = `/web-studio/collections/pages/${DOC}/versions/${VERSION}`;
  const WRAPPED = Symbol.for("asym.webStudio.documentFetch");
  const originalFetch = window.fetch;

  afterEach(() => {
    Reflect.deleteProperty(window, WRAPPED);
    window.fetch = originalFetch;
    fixture.info = {};
  });

  function showSavedAt(updatedAt: string) {
    fixture.info = {
      collectionSlug: "pages",
      id: DOC,
      data: { id: DOC, updatedAt },
    };
  }

  function openVersions(pathname: string) {
    window.history.replaceState(null, "", pathname);
    showSavedAt(OPENED);

    const network = vi.fn<typeof fetch>(async () =>
      Response.json({ id: DOC, updatedAt: "2026-12-01T08:01:00.000Z" }),
    );

    Reflect.deleteProperty(window, WRAPPED);
    window.fetch = network;

    const studio = (mode: "hidden" | "visible") => (
      <WebStudioDocument
        scope={{
          userId: "00000000-0000-4000-8000-0000000000c1",
          tenantId: "00000000-0000-0000-0000-000000000001",
          assignmentId: "00000000-0000-4000-8000-0000000000a1",
          addressPrefix: "",
        }}
        organization={{
          name: "Alpha Mission",
          canSwitch: false,
          missionControlHref: "/",
        }}
      >
        <Activity mode={mode}>
          <PathnameContext.Provider value={pathname}>
            <ul>{StudioDocumentTab(tabProps("/versions"))}</ul>
          </PathnameContext.Provider>
        </Activity>
      </WebStudioDocument>
    );

    const view = render(studio("visible"));

    const sent = (header: string) =>
      network.mock.calls.map(([, init]) =>
        new Headers(init?.headers).get(`x-asym-web-studio-${header}`),
      );

    return {
      network,
      sent,
      returnAt: (updatedAt: string) => {
        view.rerender(studio("hidden"));
        showSavedAt(updatedAt);
        view.rerender(studio("visible"));
      },
      restore: async () => {
        await act(async () => {
          await window.fetch(
            `/web-studio/api/pages/versions/${VERSION}?draft=true`,
            { method: "POST" },
          );
        });
      },
    };
  }

  function asksBeforeUnload() {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);

    return event.defaultPrevented;
  }

  it("guards a restore until the same version confirms the original request, however often the answer gets lost", async () => {
    const { network, restore, sent } = openVersions(VERSION_PAGE);

    for (let lost = 1; lost <= 7; lost += 1) {
      network.mockRejectedValueOnce(new Error("Disconnected"));
      await restore();
      expect(
        screen.getByText(/choose restore as a new draft again/i),
      ).toBeTruthy();
      expect(asksBeforeUnload()).toBe(true);
    }

    await restore();
    expect(
      screen.queryByText(/choose restore as a new draft again/i),
    ).toBeNull();
    expect(asksBeforeUnload()).toBe(false);
    expect(sent("save-key")[0]).toBeTruthy();
    expect(new Set(sent("save-key")).size).toBe(1);
    expect(new Set(sent("loaded-at"))).toEqual(new Set([OPENED]));
  });

  it.each([403, 404, 409, 410])(
    "keeps the restore through a %i until the receipt lookup confirms the refusal",
    async (status) => {
      const { network, restore, sent } = openVersions(VERSION_PAGE);

      network
        .mockRejectedValueOnce(new Error("Disconnected"))
        .mockResolvedValueOnce(Response.json({ errors: [] }, { status }))
        .mockResolvedValueOnce(
          status === 410
            ? Response.json(
                { errors: [{ data: { code: "saved_document_gone" } }] },
                { status },
              )
            : Response.json(
                { errors: [] },
                {
                  status,
                  headers: { "x-asym-web-studio-receipt-checked": "1" },
                },
              ),
        );

      await restore();
      expect(asksBeforeUnload()).toBe(true);
      await restore();
      expect(asksBeforeUnload()).toBe(true);
      await restore();
      expect(new Set(sent("save-key")).size).toBe(1);
      expect(asksBeforeUnload()).toBe(false);
    },
  );

  it("asks about a lost restore after returning to the same version, and forgets it once a newer one is shown", async () => {
    const { network, restore, returnAt, sent } = openVersions(VERSION_PAGE);
    const newer = "2026-12-01T09:00:00.000Z";
    network.mockRejectedValueOnce(new Error("Disconnected"));
    await restore();

    returnAt(OPENED);
    expect(
      screen.getByText(/choose restore as a new draft again/i),
    ).toBeTruthy();
    expect(asksBeforeUnload()).toBe(true);

    returnAt(newer);
    expect(
      screen.queryByText(/choose restore as a new draft again/i),
    ).toBeNull();
    expect(asksBeforeUnload()).toBe(false);
    await restore();
    expect(sent("loaded-at")).toEqual([OPENED, newer]);
    expect(new Set(sent("save-key")).size).toBe(2);
  });

  it("asks before the Versions tab leaves a restore without an answer", async () => {
    const { network, restore } = openVersions(VERSION_PAGE);
    network.mockRejectedValueOnce(new Error("Disconnected"));
    await restore();
    fireEvent.click(screen.getByRole("link", { name: /^Versions/ }));
    expect(screen.queryByText(/confirm the save before/i)).toBeNull();
    await expect(screen.findByRole("alertdialog")).resolves.toBeTruthy();
  });

  it.each(["/versions", `/versions/${VERSION}`])(
    "names the save %s was opened on, then its own restore",
    async (view) => {
      const { restore, sent } = openVersions(
        `/web-studio/collections/pages/${DOC}${view}`,
      );

      await restore();
      await restore();
      expect(sent("loaded-at")).toEqual([OPENED, "2026-12-01T08:01:00.000Z"]);
      expect(new Set(sent("save-key")).size).toBe(2);
    },
  );
});
