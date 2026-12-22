import "next/dist/server/node-environment-baseline";
import { isValidElement, Suspense } from "react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resolveAsyncElement } from "../../helpers/resolve-async-element";
import { portalRequest, USER, TENANT, ROW } from "./portal-request";
import MonthlyGiftsPage from "../../../../apps/donor/app/auth/monthly-gifts/page";
import { SuspendedMonthlyGifts } from "../../../../apps/donor/app/auth/monthly-gifts/suspended-monthly-gifts";

const portal = portalRequest();

function elementsIn(node: ReactNode): ReactElement[] {
  if (Array.isArray(node)) {
    return node.flatMap(elementsIn);
  }

  if (!isValidElement<{ children?: ReactNode }>(node)) {
    return [];
  }

  return [node, ...elementsIn(node.props.children)];
}

function gate() {
  const boundary = elementsIn(MonthlyGiftsPage()).find(
    (el) => el.type === Suspense,
  );

  if (!isValidElement<React.SuspenseProps>(boundary)) {
    throw new Error("Expected the page's Suspense boundary");
  }

  return boundary.props.children;
}

async function openGate() {
  return await portal.inPortal(() => resolveAsyncElement(gate()));
}

beforeEach(portal.begin);

afterEach(portal.end);

describe("the suspended organization's one monthly-gifts page", () => {
  it("scopes the list to the donor's one suspended-organization membership", async () => {
    portal.state.role = "suspended";

    const page = await openGate();

    if (
      !isValidElement<React.ComponentProps<typeof SuspendedMonthlyGifts>>(page)
    ) {
      throw new Error("Expected the suspended monthly gifts");
    }

    expect(page.type).toBe(SuspendedMonthlyGifts);
    expect(page.props.scope).toEqual({
      userId: USER,
      tenantId: TENANT,
      assignmentId: ROW,
      addressPrefix: "",
      sessionSignal: null,
    });
    expect(portal.seen.suspended).toHaveBeenCalledOnce();
    expect(portal.seen.assignments).not.toHaveBeenCalled();
    expect(portal.seen.links).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a signed-out visitor goes to sign in and back",
      "out",
      "/login?next=%2Fauth%2Fmonthly-gifts",
    ],
    ["an active organization's donor is refused", "donor", "/no-access"],
    ["a staff member is refused", "staff", "/no-access"],
    ["a person with no membership is refused", "none", "/no-access"],
  ] as const)("%s", async (_case, role, destination) => {
    portal.state.role = role;

    await expect(openGate()).rejects.toMatchObject({
      digest: `NEXT_REDIRECT;replace;${destination};307;`,
    });
    expect(portal.seen.assignments).not.toHaveBeenCalled();
  });
});
