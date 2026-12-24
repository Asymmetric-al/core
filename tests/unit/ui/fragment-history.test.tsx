// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FragmentHistory } from "../../../packages/ui/components/fragment-history";
import { shieldPageWhile } from "../../../packages/ui/lib/page-shield";
import { hearTraversalsFirst } from "../../../packages/ui/lib/traversals";

hearTraversalsFirst();

const PLACE = "/#support-our-ministry";

function arrive(address: string, state: { __NA: true } | null) {
  window.history.replaceState(state, "", address);
  const written = vi.spyOn(window.history, "replaceState");
  window.dispatchEvent(new HashChangeEvent("hashchange"));

  return written.mock.calls;
}

function pressAgain(
  navigation: EventTarget,
  navigationType: NavigationType,
  state: { __NA: true } | null,
) {
  window.history.replaceState(state, "", PLACE);
  const written = vi.spyOn(window.history, "replaceState");
  navigation.dispatchEvent(
    Object.assign(new Event("currententrychange"), { navigationType }),
  );

  return written.mock.calls;
}

describe("AL-2671 R38d: a link to a place on the same page makes a history entry the router does not know, and Back to it changed the address and left the other page standing", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  it("hands such an entry to the router, at the address it has", () => {
    render(<FragmentHistory />);

    expect(arrive(PLACE, null)).toEqual([
      [{}, "", new URL(PLACE, window.location.origin).href],
    ]);
  });

  it("leaves an entry alone that the router knows", () => {
    render(<FragmentHistory />);

    expect(arrive(PLACE, { __NA: true })).toEqual([]);
  });

  it("hands the entry over again when a second press emptied it without a hashchange, as Firefox does", () => {
    const navigation = new EventTarget();
    vi.stubGlobal("navigation", navigation);
    render(<FragmentHistory />);

    expect(pressAgain(navigation, "replace", null)).toEqual([
      [{}, "", new URL(PLACE, window.location.origin).href],
    ]);
  });

  it("leaves a second press alone when the entry kept the router's state", () => {
    const navigation = new EventTarget();
    vi.stubGlobal("navigation", navigation);
    render(<FragmentHistory />);

    expect(pressAgain(navigation, "replace", { __NA: true })).toEqual([]);
  });

  it("leaves a new entry to its hashchange", () => {
    const navigation = new EventTarget();
    vi.stubGlobal("navigation", navigation);
    render(<FragmentHistory />);

    expect(pressAgain(navigation, "push", null)).toEqual([]);
  });

  it("stops hearing a second press once its pages are left", () => {
    const navigation = new EventTarget();
    vi.stubGlobal("navigation", navigation);
    render(<FragmentHistory />).unmount();

    expect(pressAgain(navigation, "replace", null)).toEqual([]);
  });

  it("stops once its pages are left", () => {
    render(<FragmentHistory />).unmount();

    expect(arrive(PLACE, null)).toEqual([]);
  });

  it("leaves history to the idle cover while it stands, and hears the page again after it", () => {
    const { container } = render(
      <>
        <FragmentHistory />
        <span data-concealed="" />
      </>,
    );

    const dropCover = shieldPageWhile(
      container.querySelector("[data-concealed]"),
      "data-concealed",
    );

    expect(arrive(PLACE, null)).toEqual([]);

    dropCover();
    vi.restoreAllMocks();
    expect(arrive(PLACE, null)).toHaveLength(1);
  });
});
