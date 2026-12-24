// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FragmentHistory } from "../../../../apps/donor/app/(public)/fragment-history";

const PLACE = "/#support-our-ministry";

function arrive(address: string, state: { __NA: true } | null) {
  window.history.replaceState(state, "", address);
  const written = vi.spyOn(window.history, "replaceState");
  window.dispatchEvent(new HashChangeEvent("hashchange"));

  return written.mock.calls;
}

describe("AL-2671 R38d: a link to a place on the same page makes a history entry the router does not know, and Back to it changed the address and left the other page standing", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.history.replaceState(null, "", "/");
  });

  it("hands such an entry to the router, at the address it has", () => {
    render(<FragmentHistory />);

    expect(arrive(PLACE, null)).toEqual([
      [null, "", new URL(PLACE, window.location.origin).href],
    ]);
  });

  it("leaves an entry alone that the router knows", () => {
    render(<FragmentHistory />);

    expect(arrive(PLACE, { __NA: true })).toEqual([]);
  });

  it("stops once the public pages are left", () => {
    render(<FragmentHistory />).unmount();

    expect(arrive(PLACE, null)).toEqual([]);
  });
});
