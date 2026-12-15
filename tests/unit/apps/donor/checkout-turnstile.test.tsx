// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

type Turnstile = NonNullable<Window["turnstile"]>;

const RETRY_MS = 2000;

const fakeTurnstile = () => ({
  render: vi.fn<Turnstile["render"]>(() => "widget-1"),
  reset: vi.fn<Turnstile["reset"]>(),
  remove: vi.fn<Turnstile["remove"]>(),
});

const scripts = () => [...document.head.querySelectorAll("script")];

function install(api: Window["turnstile"]) {
  window.turnstile = api;
}

async function mount(onToken = vi.fn<(token: string | null) => void>()) {
  const { CheckoutTurnstile } =
    await import("../../../../apps/donor/app/(public)/(solid)/checkout/checkout-turnstile");

  await act(async () => {
    render(
      <CheckoutTurnstile
        siteKey="1x00000000000000000000AA"
        onToken={onToken}
        resetSignal={0}
      />,
    );
  });

  return onToken;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  document.head.innerHTML = "";
  install(undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("AL-2681 B fix round X2: the challenge recovers by itself", () => {
  it("a challenge script that failed to load is tried again, and the widget then renders", async () => {
    await mount();
    expect(scripts()).toHaveLength(1);
    await act(async () => {
      const entry = scripts()[0];
      assert.isDefined(entry);
      entry.dispatchEvent(new Event("error"));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RETRY_MS);
    });
    const retried = scripts();
    expect(retried).toHaveLength(1);
    const turnstile = fakeTurnstile();
    install(turnstile);
    await act(async () => {
      const retried1 = retried[0];
      assert.isDefined(retried1);
      retried1.dispatchEvent(new Event("load"));
    });
    expect(turnstile.render).toHaveBeenCalledOnce();
  });

  it("a widget in its error state gives up its token and is reset", async () => {
    const turnstile = fakeTurnstile();
    install(turnstile);
    const onToken = await mount();

    const firstCall = turnstile.render.mock.calls[0];
    assert.isDefined(firstCall);

    const options = firstCall[1];

    await act(async () => {
      options["error-callback"]();
    });
    expect(onToken).toHaveBeenLastCalledWith(null);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RETRY_MS);
    });
    expect(turnstile.reset).toHaveBeenCalledWith("widget-1");
  });
});

describe("AL-2681 part C item 53: a security check that could not load offers a way to try again", () => {
  async function failEveryLoad() {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const current = scripts();
      expect(current).toHaveLength(1);
      await act(async () => {
        const current1 = current[0];
        assert.isDefined(current1);
        current1.dispatchEvent(new Event("error"));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(RETRY_MS);
      });
    }
  }

  it("after three failed loads the page says so and offers to try again, and no charge is claimed either way", async () => {
    await mount();
    expect(
      screen.queryByRole("button", { name: "Try the security check again" }),
    ).toBeNull();
    await failEveryLoad();
    expect(scripts()).toHaveLength(0);
    expect(
      screen.getByText("We couldn't load our quick security check."),
    ).toBeTruthy();
    expect(screen.queryByText(/charged/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Try the security check again" }),
    ).toBeTruthy();
  });

  it("trying again loads the script anew, and the widget renders once it loads", async () => {
    await mount();
    await failEveryLoad();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Try the security check again" }),
      );
    });
    const again = scripts();
    expect(again).toHaveLength(1);
    const turnstile = fakeTurnstile();
    install(turnstile);
    await act(async () => {
      const again1 = again[0];
      assert.isDefined(again1);
      again1.dispatchEvent(new Event("load"));
    });
    expect(turnstile.render).toHaveBeenCalledOnce();
    expect(
      screen.queryByText("We couldn't load our quick security check."),
    ).toBeNull();
  });
});

describe("AL-2681 part C fix round F5: 'Try the security check again' really tries again, and its message is announced", () => {
  async function loadWithoutTheApi() {
    const current = scripts();
    expect(current).toHaveLength(1);
    await act(async () => {
      const current2 = current[0];
      assert.isDefined(current2);
      current2.dispatchEvent(new Event("load"));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RETRY_MS);
    });

    return current[0]!;
  }

  it("a script that loads without defining the check's API is a failed load: its tag is removed and the next attempt requests the script again", async () => {
    await mount();
    const first = await loadWithoutTheApi();
    expect(first.isConnected).toBe(false);
    expect(scripts()).toHaveLength(1);
    expect(scripts()[0]).not.toBe(first);
  });

  it("after three such loads, the button requests the script again, and the widget renders once it defines the API", async () => {
    await mount();

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await loadWithoutTheApi();
    }

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Try the security check again" }),
      );
    });
    expect(scripts()).toHaveLength(1);
    const turnstile = fakeTurnstile();
    install(turnstile);
    await act(async () => {
      const entry1 = scripts()[0];
      assert.isDefined(entry1);
      entry1.dispatchEvent(new Event("load"));
    });
    expect(turnstile.render).toHaveBeenCalledOnce();
  });

  it("the status region is there, empty, before the message appears in it", async () => {
    await mount();
    const region = screen.getByRole("status");
    expect(region.textContent).toBe("");

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const current = scripts();
      await act(async () => {
        const current3 = current[0];
        assert.isDefined(current3);
        current3.dispatchEvent(new Event("error"));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(RETRY_MS);
      });
    }

    expect(screen.getByRole("status")).toBe(region);
    expect(region.textContent).toBe(
      "We couldn't load our quick security check.",
    );
  });
});
