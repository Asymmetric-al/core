// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import path from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, assert, describe, expect, it, test, vi } from "vitest";

import { RenderServerComponent } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/elements/RenderServerComponent/index.js";

import { RouterAdapterContext } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import Link from "next/link";
import { isObjectValue } from "../../../../apps/admin/lib/value-guards";

const router = {
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  prefetch: vi.fn(),
  bfcacheId: "admin-test",
};

/*
 * `/web-studio/account` renders the configured `views.account` component
 * twice: once as the whole route view (no `doc`), and again from inside
 * Payload's AccountView as its edit form (with `doc`), where Payload's
 * document context exists. Rendering Payload's form outside that context
 * crashed the route in round 12 while a component-only test passed, so these
 * tests go through Payload's own RenderServerComponent and import map entry.
 */

const root = process.cwd();
const adminDir = path.join(root, "apps/admin");
const payloadUiDir = path.join(adminDir, "node_modules/@payloadcms/ui/dist");

const payloadConfigSource = readFileSync(
  path.join(adminDir, "payload.config.ts"),
  "utf-8",
);

const accountComponentPath = /account:\s*{\s*Component:\s*"([^"]+)"/.exec(
  payloadConfigSource,
)?.[1];

const { DocumentInfoContext } = await vi.hoisted(async () => {
  const { createContext } = await import("react");

  return {
    DocumentInfoContext: createContext<{
      docConfig: { fields: unknown[] };
    } | null>(null),
  };
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The account form must read fields from its document provider. Payload form initialization requires an admin server and saved preferences.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  async (importOriginal) => {
    const React = await import("react");

    const actual =
      await importOriginal<
        typeof import("../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js")
      >();

    function DefaultEditView() {
      // Payload's form reads the collection config from DocumentInfoProvider;
      // outside it this is the TypeError the round 12 route threw.
      const info = React.useContext(DocumentInfoContext);
      assert.isNotNull(info);

      return (
        <main>
          <form data-testid="account-form">
            {info.docConfig.fields.length} account fields
          </form>
        </main>
      );
    }

    return {
      ...actual,
      DefaultEditView,
      useConfig: () => ({
        config: {
          admin: { routes: { account: "/account" } },
          routes: { admin: "/web-studio" },
        },
      }),
      useAuth: () => ({ user: { email: "staff@example.org" } }),
      usePreferences: () => ({
        getPreference: async () => undefined,
        setPreference: vi.fn(),
      }),
      useServerFunctions: () => ({}),
    };
  },
);

const { accountDocumentInfo } = vi.hoisted(() => ({
  accountDocumentInfo: { docConfig: { fields: ["email", "role"] } },
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Payload loads the account document on the server. Reproduce its nested render with a document provider and check the installed view contract offline.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/views/Account/index.js",
  async () => {
    const { DefaultEditView } =
      await import("../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js");

    function AccountForm() {
      return (
        <DefaultEditView
          documentSubViewType="default"
          formState={{}}
          viewType="document"
        />
      );
    }

    // The shape of Payload's AccountView (dist/views/Account/index.js): a
    // document provider, Payload's document header, then the configured
    // account component as the edit form with `doc` in its server props.
    function AccountView(props: {
      initPageResult: {
        req: {
          payload: {
            config: {
              admin: {
                components: { views: { account: { Component: string } } };
              };
            };
            importMap: Parameters<typeof RenderServerComponent>[0]["importMap"];
          };
        };
      };
      user: { email: string };
    }) {
      const { payload } = props.initPageResult.req;

      return (
        <DocumentInfoContext.Provider value={accountDocumentInfo}>
          <h1 className="doc-header__title">{props.user.email}</h1>
          {RenderServerComponent({
            Component: payload.config.admin.components.views.account.Component,
            Fallback: AccountForm,
            importMap: payload.importMap,
            serverProps: {
              ...props,
              doc: { email: props.user.email },
              hasPublishedDoc: false,
              routeSegments: [],
            },
          })}
        </DocumentInfoContext.Provider>
      );
    }

    return { AccountView };
  },
);

const adapter = {
  Link,
  pathname: "/web-studio/account",
  params: {},
  searchParams: new URLSearchParams(),
  router,
};

function studio(children: React.ReactNode) {
  return (
    <RouterAdapterContext.Provider value={adapter}>
      {children}
    </RouterAdapterContext.Provider>
  );
}

afterEach(cleanup);

async function renderAccountRoute() {
  if (!accountComponentPath) {
    throw new Error("No account view configured");
  }

  const [file, exportName] = accountComponentPath.split("#");
  assert.isDefined(file);
  assert.isDefined(exportName);

  const module: unknown = await import(
    /* @vite-ignore */ path.join(adminDir, file)
  );

  if (
    !isObjectValue(module) ||
    exportName !== "StudioAccountView" ||
    !(exportName in module)
  ) {
    throw new TypeError("Account view missing from configured module");
  }

  const accountView = module[exportName];
  assert.isFunction(accountView);

  const importMap = { [accountComponentPath]: accountView };

  const initPageResult = {
    req: {
      payload: {
        config: {
          admin: {
            components: {
              views: { account: { Component: accountComponentPath } },
            },
          },
        },
        importMap,
      },
    },
  };

  // What Payload's Root view passes a custom one-segment view: client props
  // plus server props, and no `doc`.
  const view = RenderServerComponent({
    clientProps: { viewType: "account" },
    Component: accountComponentPath,
    importMap,
    serverProps: {
      initPageResult,
      params: { segments: ["account"] },
      searchParams: {},
      user: { email: "staff@example.org" },
    },
  });

  return render(studio(view));
}

describe("Web Studio account route", () => {
  it("registers a server view, so Payload passes it the page data", () => {
    expect(accountComponentPath).toBe(
      "/src/cms-ui/web-studio/shell/studio-account-view.tsx#StudioAccountView",
    );

    const source = readFileSync(
      path.join(
        adminDir,
        "src/cms-ui/web-studio/shell/studio-account-view.tsx",
      ),
      "utf-8",
    );

    expect(source).not.toMatch(/^["']use client["']/m);
  });

  it("renders Payload's account form inside the Studio shell", async () => {
    await renderAccountRoute();

    expect(
      screen.getByRole("heading", { name: "Account", level: 1 }),
    ).toBeTruthy();
    expect(
      screen.getByText("Your sign-in details and Web Studio preferences."),
    ).toBeTruthy();
    expect(screen.getByTestId("account-form").textContent).toBe(
      "2 account fields",
    );
    expect(document.querySelectorAll("main")).toHaveLength(1);
    expect(document.querySelectorAll("[data-web-studio-shell]")).toHaveLength(
      1,
    );
    // Payload's own header (the email) is hidden by payloadStyles.css under
    // the native-document marker, leaving one page title.
    expect(
      document
        .querySelector(".doc-header__title")
        ?.closest("[data-web-studio-native-document]"),
    ).toBeTruthy();
  });

  it("still matches how the installed Payload renders the account form", () => {
    const accountView = readFileSync(
      path.join(payloadUiDir, "views/Account/index.js"),
      "utf-8",
    );

    expect(accountView).toMatch(
      /Component: config\.admin\?\.components\?\.views\?\.account\?\.Component,\s*Fallback: DefaultEditView/,
    );
    expect(accountView).toMatch(/serverProps: {\s*doc: data,/);
  });
});

test("keeps the main landmark for ordinary Studio pages", async () => {
  const { StudioLayout } =
    await import("../../../../apps/admin/src/cms-ui/web-studio/shell/studio-layout");

  render(
    studio(
      <StudioLayout>
        <p>Studio work</p>
      </StudioLayout>,
    ),
  );
  expect(screen.getByRole("main").textContent).toContain("Studio work");
});
