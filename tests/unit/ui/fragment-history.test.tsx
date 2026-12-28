// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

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

describe("FR-178: Back to an entry that was left before the router had finished it", () => {
  const PAGE_TREE = { renderedSearch: "", tree: ["", {}] };
  const KNOWN = { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: PAGE_TREE };
  const IN_THE_ORDER_ADDED = { capture: true };
  const heard: unknown[] = [];

  const router = (event: PopStateEvent) => {
    heard.push(event.state);
  };

  const press = (address: string) => {
    fireEvent.click(document.body);
    History.prototype.pushState.call(window.history, null, "", address);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  };

  const entryNow = () =>
    z.record(z.string(), z.unknown()).parse(window.history.state);

  const arriveBack = (state: unknown) => {
    window.history.replaceState(state, "");
    window.dispatchEvent(new PopStateEvent("popstate", { state }));
  };

  beforeEach(() => {
    heard.length = 0;
    window.history.replaceState(KNOWN, "", "/");
    window.addEventListener("popstate", router, IN_THE_ORDER_ADDED);
  });

  afterEach(() => {
    cleanup();
    window.removeEventListener("popstate", router, IN_THE_ORDER_ADDED);
    window.history.replaceState(null, "", "/");
  });

  it("gives the router the page it was made on, once, and keeps what others wrote in it", () => {
    render(<FragmentHistory />);
    press(PLACE);
    const unfinished = entryNow();
    expect(unfinished).not.toHaveProperty("__NA");

    arriveBack({ ...unfinished, coreShellIndex: 3 });
    expect(heard).toHaveLength(1);
    expect(heard[0]).toMatchObject({ ...KNOWN, coreShellIndex: 3 });
    expect(window.history.state).toMatchObject({
      ...KNOWN,
      coreShellIndex: 3,
    });
    expect(window.location.hash).toBe("#support-our-ministry");
  });

  it("does so for the first of two links pressed before the router had finished either", () => {
    render(<FragmentHistory />);
    press("#first");
    const first = entryNow();
    press("#second");

    arriveBack(first);
    expect(heard).toEqual([expect.objectContaining(KNOWN)]);

    arriveBack(entryNow());
    expect(heard).toHaveLength(2);
  });

  it("does so for an entry whose address its page wrote first, as Eve's settings do", () => {
    const writeAddress = () => {
      window.history.replaceState({ coreShellIndex: 2 }, "", "/?tab=people#a");
    };

    window.addEventListener("hashchange", writeAddress, { once: true });
    render(<FragmentHistory />);
    press("#a");
    expect(window.location.search).toBe("?tab=people");

    arriveBack(entryNow());
    expect(heard).toEqual([
      expect.objectContaining({ ...KNOWN, coreShellIndex: 2 }),
    ]);
    expect(window.location.search).toBe("?tab=people");
  });

  it("never gives an entry the page of another address", () => {
    render(<FragmentHistory />);
    fireEvent.click(document.body);
    window.history.replaceState({}, "", "/another");
    press("#a");

    const other = entryNow();
    arriveBack(other);
    expect(heard).toEqual([other]);
    expect(other).toEqual({});
  });

  it.each([
    ["the router finished", KNOWN],
    ["belongs to no page it knows", { coreShellIndex: 1 }],
    ["has no state", null],
  ])("leaves an entry alone that %s", (_name, state) => {
    render(<FragmentHistory />);
    arriveBack(state);
    expect(heard).toEqual([state]);
  });

  it("adds nothing to an entry that the router finished already", () => {
    render(<FragmentHistory />);
    window.history.replaceState(KNOWN, "", "/#a");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(window.history.state).toEqual(KNOWN);
  });

  it("stops once its pages are left", () => {
    const { unmount } = render(<FragmentHistory />);
    press(PLACE);
    const unfinished = entryNow();
    unmount();

    arriveBack(unfinished);
    expect(heard).toEqual([unfinished]);
  });
});
