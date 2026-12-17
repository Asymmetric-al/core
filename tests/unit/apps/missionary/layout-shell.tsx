import { onTestFinished, vi } from "vitest";
import { getQueryClient } from "@asym/database/providers";
import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";
import { createElement, isValidElement } from "react";
import { isCallable } from "../../../../packages/ui/lib/guards";
import type { ReactElement, ReactNode } from "react";

/**
 * The missionary shell exactly as `apps/missionary/app/layout.tsx` composes
 * it (council round 1, A24): the layout's own `MissionaryLayoutShell`, with
 * its workspace slot replaced by what the layout's own gate renders for a
 * workspace page, `TenantDocument` around `MissionaryWorkspaceChrome` around
 * the page. A test that builds the slot by hand would pass even if the
 * layout stopped wiring in the chrome; this one fails.
 *
 * The gate is an async server component, so it is resolved once, before the
 * tests render. The test file mocks what it reads: `next/headers` (a
 * workspace address in `x-asym-pathname`), `@asym/auth/context`,
 * `@asym/auth/tenant-server` (the scope below), `@asym/ui/fonts` and
 * `@asym/database/supabase/config`.
 */

export const LAYOUT_TENANT = "00000000-0000-0000-0000-000000000001";
export const LAYOUT_PREFIX = `/${LAYOUT_TENANT}`;

export const LAYOUT_SCOPE = {
  userId: "00000000-0000-4000-8000-0000000e2e40",
  tenantId: LAYOUT_TENANT,
  assignmentId: "00000000-0000-4000-8000-0000000e2e41",
  addressPrefix: LAYOUT_PREFIX,
};

function nameOf(element: ReactElement): string | undefined {
  return isCallable(element.type) ? element.type.name : undefined;
}

type LayoutProps = { children?: ReactNode; workspace?: ReactNode };

/** The first element in a tree whose component is called `name`. */
function findElement(
  node: unknown,
  name: string,
): ReactElement<LayoutProps> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, name);

      if (found) {
        return found;
      }
    }

    return null;
  }

  if (!isValidElement<LayoutProps>(node)) {
    return null;
  }

  if (nameOf(node) === name) {
    return node;
  }

  for (const value of Object.values(node.props)) {
    const found = findElement(value, name);

    if (found) {
      return found;
    }
  }

  return null;
}

function expectComposed(value: ReactElement<LayoutProps> | null, what: string) {
  if (value === null) {
    throw new Error(`app/layout.tsx no longer composes ${what}`);
  }

  return value;
}

export async function shellFromLayout(): Promise<
  (children: ReactNode) => ReactElement
> {
  const { default: RootLayout } =
    await import("../../../../apps/missionary/app/layout");

  const page = <i data-layout-page />;

  const shell = expectComposed(
    findElement(RootLayout({ children: page }), "MissionaryLayoutShell"),
    "MissionaryLayoutShell",
  );

  const shellProps = shell.props;

  if (shellProps.children !== page) {
    throw new Error("app/layout.tsx no longer hands the page to the shell");
  }

  const gate = expectComposed(
    findElement(shellProps.workspace, "MissionaryWorkspace"),
    "the workspace gate in the shell's workspace slot",
  );

  if (!isCallable(gate.type)) {
    throw new Error("Expected a callable workspace gate");
  }

  const rendered = await gate.type(gate.props);

  if (
    !isValidElement<LayoutProps>(rendered) ||
    nameOf(rendered) !== "TenantDocument"
  ) {
    throw new Error("the workspace gate no longer renders TenantDocument");
  }

  const chrome = expectComposed(
    findElement(rendered.props.children, "MissionaryWorkspaceChrome"),
    "MissionaryWorkspaceChrome inside the document scope",
  );

  if (chrome.props.children !== page) {
    throw new Error("the workspace chrome no longer wraps the page");
  }

  return (children) =>
    createElement(
      shell.type,
      {
        ...shell.props,
        workspace: createElement(
          rendered.type,
          rendered.props,
          createElement(chrome.type, chrome.props, children),
        ),
      },
      children,
    );
}

type Answer = (
  path: string,
  init: RequestInit,
) => Response | Promise<Response> | undefined;

export function serveWorkspace(profileId: string, answer: Answer) {
  const unexpected: string[] = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";

    if (method === "GET" && path === "/api/auth/session?profile=1") {
      return Response.json({
        user: { id: "user-1", email: null },
        profile: {
          id: profileId,
          user_id: "user-1",
          first_name: null,
          last_name: null,
          display_name: null,
          email: null,
          avatar_url: null,
        },
      });
    }

    try {
      const response = await answer(path, init);

      if (response instanceof Response) {
        return response;
      }
    } catch (error) {
      unexpected.push(`${method} ${path}: ${String(error)}`);
      throw error;
    }

    unexpected.push(`${method} ${path}`);
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();

    if (unexpected.length > 0) {
      throw new Error(unexpected.join(", "));
    }
  });
}

export function servePartners(
  profileId: string,
  rows: Donor[],
  write?: Answer,
) {
  const client = getQueryClient();
  const page = { donors: rows, hasMore: false, nextOffset: null };
  client.setQueryData(["donors", "missionary", profileId, "redacted"], {
    pages: [page],
    pageParams: [0],
  });
  serveWorkspace(profileId, (path, init) => {
    if (
      (init.method ?? "GET") === "GET" &&
      path === "/api/missionary/donors?limit=50&offset=0"
    ) {
      return Response.json(page);
    }

    return write?.(path, init);
  });
  onTestFinished(() => client.clear());

  return client;
}
