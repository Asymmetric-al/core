// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  PathParamsContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { useContext } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { RouterAdapterContext } from "../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import { NextRouterAdapter } from "../../../apps/admin/src/cms/payload-next-router-adapter";

import type { RouterAdapterContextValue } from "../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";

/**
 * Payload's router adapter with the real document load behind it (council on
 * the joined release, JC1 and JC8):
 *
 * - its `Link` loads a document wherever its router does, so Payload's links
 *   to the Web Studio chooser, to Mission Control or to a REST route never
 *   render on this document;
 * - a document load it begins carries slice A's mark (AR14), so the
 *   `push(outside); refresh()` Payload makes in one task does not render the
 *   current page again on the document that is going away.
 *
 * jsdom cannot navigate: the shared document load is observed.
 */

const next = {
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  refresh: vi.fn(),
  prefetch: vi.fn(),
  forward: vi.fn(),
  bfcacheId: "studio",
};

const assign = vi.fn<(href: string) => void>();
const replace = vi.fn<(href: string) => void>();

const PAGE = "/web-studio/collections/pages/7";

beforeEach(() => {
  window.history.replaceState(null, "", PAGE);
  const { href, origin, pathname, search, hash } = window.location;

  vi.stubGlobal(
    "window",
    Object.create(window, {
      location: {
        value: { href, origin, pathname, search, hash, assign, replace },
      },
    }),
  );
});

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  // Each case begins in a task of its own.
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
});

function adapter(): RouterAdapterContextValue {
  let value: RouterAdapterContextValue | null = null;

  function Probe() {
    value = useContext(RouterAdapterContext);

    return null;
  }

  render(
    <AppRouterContext value={next}>
      <PathnameContext value="/web-studio/collections/pages/7">
        <PathParamsContext value={{}}>
          <SearchParamsContext value={new URLSearchParams()}>
            <NextRouterAdapter>
              <Probe />
            </NextRouterAdapter>
          </SearchParamsContext>
        </PathParamsContext>
      </PathnameContext>
    </AppRouterContext>,
  );

  if (value === null) {
    throw new Error("no router adapter");
  }

  return value;
}

test.each([
  ["the organization chooser", "/web-studio/organization?next=%2Fweb-studio"],
  ["Mission Control", "/"],
  ["a Mission Control page", "/people"],
  ["a REST route", "/web-studio/api/pages/7/preview"],
])("makes Payload's link to %s a document load", (_label, href) => {
  const { Link } = adapter();
  render(<Link href={href}>Out</Link>);

  act(() => screen.getByText("Out").click());

  expect(assign).toHaveBeenCalledExactlyOnceWith(href);
  expect(replace).not.toHaveBeenCalled();
});

test("keeps Payload's link to a Web Studio page a client navigation", () => {
  const { Link } = adapter();
  render(<Link href="/web-studio/collections/pages/8">Next</Link>);

  act(() => screen.getByText("Next").click());

  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test("leaves a link opened in a new tab to the browser", () => {
  const { Link } = adapter();
  render(<Link href="/web-studio/organization">Out</Link>);

  act(() => {
    screen.getByText("Out").dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
      }),
    );
  });

  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test("does not refresh in the task in which its router began a document load", async () => {
  const { router } = adapter();
  router.push("/");
  router.refresh();
  expect(assign).toHaveBeenCalledExactlyOnceWith("/");
  expect(replace).not.toHaveBeenCalled();
  expect(next.refresh).not.toHaveBeenCalled();

  // A document still here after that task refreshes again (AR14).
  await act(
    () =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      }),
  );
  router.refresh();
  expect(next.refresh).toHaveBeenCalledOnce();
});
