// @vitest-environment jsdom
import "next/dist/server/node-environment-baseline";
import { cleanup, render, screen } from "@testing-library/react";
import { isValidElement, Suspense } from "react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveAsyncElement } from "../../helpers/resolve-async-element";
import { portalRequest, USER, TENANT, ROW } from "./portal-request";
import { PortalDocument } from "@asym/auth/portal-document";
import DonorDashboardLayout from "../../../../apps/donor/app/(dashboard)/donor-dashboard/layout";
import { DonorPortalFrameSkeleton } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/donor-portal-frame-skeleton";
import { DonorPortalHeader } from "../../../../apps/donor/features/donor/components/donor-portal-header";
import { SkipLink } from "../../../../packages/ui/components/primitives/skip-link";

/**
 * The donor portal renders inside a document scope taken from the person's
 * one live donor membership (WP2b, AL-2675; plan 12, WP2 "Interim rules until
 * WP3"), so the own-API wrapper, the browser client and the query cache read
 * the same scope as in Mission Control and the missionary workspace. The role
 * gate stays in the layout as defence in depth behind the proxy, which
 * remains the primary gate.
 *
 * Council round 1 on slice B, SB10: this reads what the layout returns, not
 * its source. The layout's element tree is walked, its async gate is called
 * with the request's auth context, and the skeleton frame is rendered.
 */

const portal = portalRequest();

/** Every element in `node`'s subtree, through `children` only. */
function elementsIn(node: ReactNode): ReactElement[] {
  if (Array.isArray(node)) {
    return node.flatMap(elementsIn);
  }

  if (!isValidElement<{ children?: ReactNode }>(node)) {
    return [];
  }

  const { children } = node.props;

  return [node, ...elementsIn(children)];
}

const page = <p>the page</p>;

function layoutTree() {
  const tree = DonorDashboardLayout({ children: page });
  const boundary = elementsIn(tree).find((el) => el.type === Suspense);
  expect(boundary, "the layout's Suspense boundary").toBeDefined();

  if (!isValidElement<React.SuspenseProps>(boundary)) {
    throw new Error("Expected the layout Suspense boundary");
  }

  const { fallback, children: gate } = boundary.props;

  if (!isValidElement<{ children: ReactNode }>(gate)) {
    throw new Error("Expected the donor gate inside Suspense");
  }

  return { tree, boundary, fallback, gate };
}

async function openGate(gate: ReactElement<{ children: ReactNode }>) {
  const result = await portal.inPortal(() => resolveAsyncElement(gate));

  if (!isValidElement<React.ComponentProps<typeof PortalDocument>>(result)) {
    throw new Error("Expected the donor gate to render the portal document");
  }

  return result;
}

beforeEach(portal.begin);

afterEach(async () => {
  cleanup();
  await portal.end();
});

describe("the donor portal layout", () => {
  it("renders the header and the pages behind one boundary, with the skeleton frame as its fallback", () => {
    const { tree, boundary, fallback, gate } = layoutTree();

    expect(isValidElement(fallback) && fallback.type).toBe(
      DonorPortalFrameSkeleton,
    );
    const insideGate = elementsIn(gate.props.children);
    expect(insideGate.some((el) => el.type === DonorPortalHeader)).toBe(true);
    expect(insideGate).toContain(page);

    // Nothing that reads portal data, and no page, renders outside it.
    const outside = elementsIn(tree).filter(
      (el) => !elementsIn(boundary).includes(el),
    );

    expect(outside.some((el) => el.type === DonorPortalHeader)).toBe(false);
    expect(outside).not.toContain(page);
  });

  it("scopes the document to the donor's one live membership, and keys retained drafts by it", async () => {
    portal.state.role = "donor";
    const { gate } = layoutTree();

    const document = await openGate(gate);

    expect(portal.seen.assignments).toHaveBeenCalledOnce();
    expect(portal.seen.links).toHaveBeenCalledWith({
      userId: USER,
      tenantId: TENANT,
      assignmentId: ROW,
    });
    expect(document.type).toBe(PortalDocument);

    const { scope, children } = document.props;

    expect(scope).toEqual({
      userId: USER,
      tenantId: TENANT,
      assignmentId: ROW,
      addressPrefix: "",
      sessionSignal: null,
    });
    const scoped = elementsIn(children);
    // Retained drafts read this scope once fixed; nothing publishes a copy
    // (JB10).
    expect(scoped.some((el) => el.type === DonorPortalHeader)).toBe(true);
    expect(scoped).toContain(page);
  });

  it("opens the resolved portal with one skip link ahead of the header, landing on the focusable main area", async () => {
    portal.state.role = "donor";

    const document = await openGate(layoutTree().gate);
    const scoped = elementsIn(document.props.children);
    const skips = scoped.filter((el) => el.type === SkipLink);
    const main = scoped.find((el) => el.type === "main");

    expect(skips.map((el) => el.props)).toEqual([{ targetId: "main-content" }]);
    expect(scoped.findIndex((el) => el.type === SkipLink)).toBeLessThan(
      scoped.findIndex((el) => el.type === DonorPortalHeader),
    );
    expect(main?.props).toMatchObject({ id: "main-content", tabIndex: -1 });
  });

  it("sends unlinked donors and verified unassigned givers to claim behind the shell", async () => {
    portal.state.role = "donor";
    portal.state.destination = "/auth/claim";
    await expect(openGate(layoutTree().gate)).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/auth/claim;307;",
    });
    portal.state.role = "none";
    await expect(openGate(layoutTree().gate)).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/auth/claim;307;",
    });
    expect(portal.seen.history).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "a signed-out visitor goes to sign in",
      "out",
      "/login?next=/donor-dashboard",
    ],
    ["a staff member is refused", "staff", "/no-access"],
    [
      "a donor with live memberships in two tenants is refused until WP3",
      "two",
      "/no-access",
    ],
  ] as const)("%s", async (_case, auth, destination) => {
    portal.state.role = auth;
    const { gate } = layoutTree();

    await expect(openGate(gate)).rejects.toMatchObject({
      digest: `NEXT_REDIRECT;replace;${destination};307;`,
    });
  });

  it("holds the header's place with a frame that keeps the skip target and reads no portal data", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    render(<DonorPortalFrameSkeleton />);

    expect(document.querySelector("main#main-content")).not.toBeNull();
    expect(
      screen.getByRole("status", { name: "Loading your portal" }),
    ).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
