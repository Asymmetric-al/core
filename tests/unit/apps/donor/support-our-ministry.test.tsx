// @vitest-environment jsdom
import {
  DonorPolicyBoundary,
  observeDocumentLoads,
} from "./donor-policy-navigation-fixture";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { act, cleanup, render, screen, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";

import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import type { PublicOrganizationFund } from "../../../../packages/api/src/donate/public-organization-funds";

type FundRow = PublicOrganizationFund & {
  description?: string;
  restriction_class?: string;
};

const state = { funds: new Array<FundRow>(), hosts: new Array<string>() };

async function readFunds(host: string) {
  state.hosts.push(host);

  return state.funds;
}

const { SupportOurMinistry } =
  await import("../../../../apps/donor/app/(public)/(solid)/[[...cmsSlug]]/support-our-ministry");

const HOST = "give.example.test";
const GENERAL = "aaaaaaaa-0000-4000-8000-000000000001";
const BUILDING = "aaaaaaaa-0000-4000-8000-000000000002";

beforeEach(() => {
  state.funds = [];
  state.hosts = [];

  window.history.replaceState(null, "", "/");

  const navigation = {
    name: "http://localhost:3000/",
    type: "navigate",
    entryType: "navigation",
    duration: 0,
    startTime: 0,
    toJSON() {
      return { ...this };
    },
  };

  vi.spyOn(performance, "getEntriesByType").mockReturnValue([navigation]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderSection(host = HOST) {
  const node = await SupportOurMinistry({ readFunds, host });

  if (node === null) {
    return null;
  }

  return render(<DonorPolicyBoundary>{node}</DonorPolicyBoundary>);
}

describe("AL-2681 PR 2: Support our ministry lists the organization's own listed funds (D-18, AL-2680 WP7 4e: on the home page, given the admitted name, each offered only where checkout takes the gift; D-18, AL-2680 fix round: through givableOrganizationFunds, which reads no list with giving closed, asks about twelve funds at most and bounds every read by the public read deadline, as tests/unit/packages/api/donate/giving-accepted.test.ts holds; the anchor is the page's)", () => {
  it("shows each fund the host's reader returns, in its order, with its name, its public note and a link to give to it by id", async () => {
    state.funds = [
      {
        id: GENERAL,
        name: "General Fund",
        publicNote: "Where help is needed most.",
      },
      { id: BUILDING, name: "Building Fund", publicNote: null },
    ];

    const view = await renderSection();
    assert.isNotNull(view);

    expect(state.hosts).toEqual([HOST]);

    const section = screen.getByRole("region", {
      name: "Support our ministry",
    });

    expect(section.id).toBe("");
    expect(section.hasAttribute("data-release-section")).toBe(true);
    const list = within(section).getByRole("list");
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    const item = items[0];
    assert.isDefined(item);
    expect(
      within(item).getByRole("heading", { name: "General Fund" }),
    ).toBeTruthy();
    const item1 = items[0];
    assert.isDefined(item1);
    expect(within(item1).getByText("Where help is needed most.")).toBeTruthy();
    const item2 = items[1];
    assert.isDefined(item2);
    expect(
      within(item2).getByRole("heading", { name: "Building Fund" }),
    ).toBeTruthy();
    const item3 = items[0];
    assert.isDefined(item3);
    expect(
      within(item3)
        .getByRole("link", { name: "Give to General Fund" })
        .getAttribute("href"),
    ).toBe(`/checkout?fund_id=${GENERAL}`);
    const item4 = items[1];
    assert.isDefined(item4);
    expect(
      within(item4)
        .getByRole("link", { name: "Give to Building Fund" })
        .getAttribute("href"),
    ).toBe(`/checkout?fund_id=${BUILDING}`);
    expect(within(section).getAllByRole("link")).toHaveLength(2);
    expect(within(section).queryAllByRole("button")).toEqual([]);
    expect(view.container.querySelectorAll("h1")).toHaveLength(0);
  });

  it("asks once, for the admitted name, which funds checkout takes a gift to now, and draws exactly those", async () => {
    state.funds = [{ id: BUILDING, name: "Building Fund", publicNote: null }];
    await renderSection();
    expect(state.hosts).toEqual([HOST]);
    expect(screen.queryByText("General Fund")).toBeNull();
    expect(
      screen.getByRole("link", { name: "Give to Building Fund" }),
    ).toBeTruthy();
  });

  it("links each fund into checkout through the real TenantLink and loads checkout as its own document (AL-2671 N6 part 3d)", async () => {
    state.funds = [{ id: GENERAL, name: "General Fund", publicNote: null }];

    await renderSection();
    const { loadDocument } = observeDocumentLoads();
    act(() =>
      screen.getByRole("link", { name: "Give to General Fund" }).click(),
    );
    expect(loadDocument).toHaveBeenCalledWith(`/checkout?fund_id=${GENERAL}`, {
      replace: false,
    });
  });

  it("renders only the safe fields: a description or any other field on a row never reaches the page", async () => {
    state.funds = [
      {
        id: GENERAL,
        name: "General Fund",
        publicNote: null,
        description: "Internal care notes about this fund",
        restriction_class: "purpose_restricted",
      },
    ];

    const view = await renderSection();
    assert.isNotNull(view);

    const text = view.container.textContent ?? "";
    expect(text).toContain("General Fund");
    expect(text).not.toContain("Internal care notes");
    expect(text).not.toContain("purpose_restricted");
  });

  describe("AL-2671 R38d: when no fund can be given to now (guest giving closed, no payment account, every fund hidden or closed, a host of no organization, or a failed or late read), whoever followed a Give link here is told so (the section was left out, so that link led to nothing)", () => {
    const SENTENCE =
      "Support our ministryGifts to the organization can’t be made here right now.";

    const listedPage = () => new Response(null, { status: 200 });

    const linkOnlyPage = () =>
      new Response(null, { headers: { "x-robots-tag": "noindex" } });

    const noPage = () =>
      new Response(null, {
        status: 404,
        headers: { "x-robots-tag": "noindex" },
      });

    const failedPage = () => new Response(null, { status: 503 });

    const noAnswer = () => {
      throw new TypeError("Failed to fetch");
    };

    const visit = async (fragment: string, answers: (() => Response)[]) => {
      const asked: string[] = [];
      vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
        asked.push(`${init?.method} ${address} ${init?.cache}`);
        const answer = answers.shift();
        assert.isDefined(answer);

        return answer();
      });
      window.history.replaceState(null, "", `/${fragment}`);
      await renderSection();
      await act(async () => undefined);
      expect(state.hosts).toEqual([HOST]);

      return {
        asked,
        section: screen.getByRole("region", { name: "Support our ministry" }),
      };
    };

    const follow = async (fragment: string) => {
      window.history.replaceState(null, "", `/${fragment}`);
      await act(async () => {
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      });
    };

    const linksIn = (section: HTMLElement) =>
      within(section)
        .queryAllByRole("link")
        .map((link) => link.getAttribute("href"));

    it("says so, promises no gift, and leads on to the missionaries where that page is listed", async () => {
      const { asked, section } = await visit("#support-our-ministry", [
        listedPage,
      ]);

      expect(section.textContent).toBe(`${SENTENCE}Meet our missionaries`);
      expect(linksIn(section)).toEqual(["/missionaries"]);
      expect(asked).toEqual(["HEAD /missionaries no-store"]);
    });

    it.each([
      ["only a link reaches the missionaries page", linkOnlyPage],
      ["there is no missionaries page", noPage],
      ["the site fails to say", failedPage],
      ["the site does not answer", noAnswer],
    ])("leads nowhere while %s", async (_name, answer) => {
      const { asked, section } = await visit("#support-our-ministry", [answer]);
      expect(section.textContent).toBe(SENTENCE);
      expect(linksIn(section)).toEqual([]);
      expect(asked).toEqual(["HEAD /missionaries no-store"]);
    });

    it("stays out of the home page, and asks nothing, until a visitor follows a link to it, and asks again at each visit", async () => {
      const { asked, section } = await visit("", [listedPage, noPage]);
      expect(section.classList).toContain("hidden");
      expect(asked).toEqual([]);

      await follow("#support-our-ministry");
      expect(section.classList).not.toContain("hidden");
      expect(linksIn(section)).toEqual(["/missionaries"]);
      await follow("#elsewhere");
      expect(section.classList).toContain("hidden");
      expect(asked).toHaveLength(1);
      await follow("#support-our-ministry");
      expect(section.classList).not.toContain("hidden");
      expect(asked).toHaveLength(2);
      expect(linksIn(section)).toEqual([]);
    });

    it("AL-2671 FR-168: believes the newest visit's answer, whichever answer comes last, and gives up the older question", async () => {
      const questions: {
        signal: AbortSignal;
        answer: (response: Response) => void;
      }[] = [];

      vi.stubGlobal(
        "fetch",
        async (_address: string, init: { signal: AbortSignal }) =>
          await new Promise<Response>((resolve) => {
            questions.push({ signal: init.signal, answer: resolve });
          }),
      );
      window.history.replaceState(null, "", "/#support-our-ministry");
      await renderSection();
      await follow("#elsewhere");
      await follow("#support-our-ministry");

      const [older, newer] = questions;
      assert.isDefined(older);
      assert.isDefined(newer);
      expect(older.signal.aborted).toBe(true);
      expect(newer.signal.aborted).toBe(false);

      const section = screen.getByRole("region", {
        name: "Support our ministry",
      });

      await act(async () => newer.answer(noPage()));
      await act(async () => older.answer(listedPage()));
      expect(linksIn(section)).toEqual([]);

      await follow("#support-our-ministry");
      const newest = questions[2];
      assert.isDefined(newest);
      await act(async () => newest.answer(listedPage()));
      expect(linksIn(section)).toEqual(["/missionaries"]);
      cleanup();
      expect(newest.signal.aborted).toBe(true);
    });

    it("AL-2671 FR-168: an older question that is given up takes no link away from the newer answer", async () => {
      vi.stubGlobal(
        "fetch",
        async (_address: string, init: { signal: AbortSignal }) =>
          await new Promise<Response>((resolve, reject) => {
            if (window.history.state === "second visit") {
              resolve(listedPage());
            }

            init.signal.addEventListener("abort", () => {
              setTimeout(() => reject(new Error("given up")), 0);
            });
          }),
      );
      window.history.replaceState(null, "", "/#support-our-ministry");
      await renderSection();
      window.history.replaceState("second visit", "", "/#support-our-ministry");
      await act(async () => {
        window.dispatchEvent(new HashChangeEvent("hashchange"));
        await sleep(5);
      });

      expect(
        linksIn(screen.getByRole("region", { name: "Support our ministry" })),
      ).toEqual(["/missionaries"]);
    });

    it("shows a visitor who arrives at its address, whatever the browser marks as the place asked for (the browser marks the streamed copy, and React may draw its own in its stead)", async () => {
      const { section } = await visit("#support-our-ministry", [noPage]);

      expect(section.classList).not.toContain("hidden");
    });

    it("shows a visitor who comes Back to its address on a page drawn anew, and nobody who comes Back to the plain home page", async () => {
      const { section } = await visit("#support-our-ministry", [
        noPage,
        noPage,
      ]);

      cleanup();
      expect(section.isConnected).toBe(false);
      await renderSection();
      await act(async () => undefined);
      expect(
        screen.getByRole("region", { name: "Support our ministry" }).classList,
      ).not.toContain("hidden");

      cleanup();
      window.history.replaceState(null, "", "/");
      await renderSection();
      expect(
        screen.getByRole("region", { name: "Support our ministry" }).classList,
      ).toContain("hidden");
    });

    describe("AL-2671 FR-181: a visitor who leaves the address without a fragment, as the logo does", () => {
      const browser = new EventTarget();
      const scrollThere = vi.fn<Element["scrollIntoView"]>();

      const goThroughRouter = async (address: string) => {
        window.history.pushState(null, "", address);
        await act(async () => {
          browser.dispatchEvent(new Event("currententrychange"));
        });
      };

      beforeEach(() => {
        vi.stubGlobal("navigation", browser);
        const place = document.createElement("div");
        place.id = "support-our-ministry";
        place.scrollIntoView = scrollThere;
        document.body.append(place);

        return () => place.remove();
      });

      it("no longer sees the sentence, also while the browser still marks the place, and sees it again at the next visit", async () => {
        const { section } = await visit("#support-our-ministry", [
          noPage,
          noPage,
        ]);

        await goThroughRouter("/");
        scrollThere.mockClear();
        expect(section.classList).toContain("hidden");
        expect(section.className).not.toContain("group-target");

        await follow("#support-our-ministry");
        expect(section.classList).not.toContain("hidden");
        expect(scrollThere).toHaveBeenCalledWith({ block: "start" });
      });

      it.each([
        ["leaves a reader who comes Back where they were", 400, false],
        [
          "goes there when the page without the section was too short to show it",
          2000,
          true,
        ],
      ])("%s", async (_name, scrollY, goesThere) => {
        await visit("#support-our-ministry", [noPage, noPage]);
        await goThroughRouter("/");
        scrollThere.mockClear();

        const place = document.querySelector("#support-our-ministry");
        assert.isNotNull(place);
        vi.spyOn(place, "getBoundingClientRect").mockReturnValue(
          new DOMRect(0, 0, 1000, 500),
        );
        vi.spyOn(
          document.documentElement,
          "scrollHeight",
          "get",
        ).mockReturnValue(3200);
        vi.stubGlobal("innerHeight", 700);
        vi.stubGlobal("scrollY", scrollY);

        await follow("#support-our-ministry");
        expect(scrollThere).toHaveBeenCalledTimes(goesThere ? 1 : 0);
      });

      it("keeps it while the router moves within the same address", async () => {
        const { section } = await visit("#support-our-ministry", [noPage]);

        await goThroughRouter("/?from=letter#support-our-ministry");
        expect(section.classList).not.toContain("hidden");
      });
    });

    it("AL-2671 FR-181: knows its address also when the link writes a letter as a code, and no broken one", async () => {
      const { asked, section } = await visit("#support%2Dour-ministry", [
        listedPage,
      ]);

      expect(section.classList).not.toContain("hidden");
      expect(linksIn(section)).toEqual(["/missionaries"]);
      expect(asked).toHaveLength(1);

      await follow("#support%E0%A4%A");
      expect(section.classList).toContain("hidden");
    });

    it("reads the sentence out when it appears: the polite region stands before it, and stays silent for everyone else", async () => {
      const { section } = await visit("", [noPage]);
      const region = section.closest('[aria-live="polite"]');
      assert.isNotNull(region);
      expect(region.classList).not.toContain("hidden");
      await follow("#support-our-ministry");
      expect(section.closest('[aria-live="polite"]')).toBe(region);
      expect(section.classList).not.toContain("hidden");
    });

    it("starts from the markup the server sent, with no hydration warning, and shows the section then", async () => {
      vi.stubGlobal("fetch", async () => noPage());
      window.history.replaceState(null, "", "/#support-our-ministry");
      const complaints = vi.spyOn(console, "error");
      const recovered = vi.fn<(error: unknown) => void>();
      const node = await SupportOurMinistry({ readFunds, host: HOST });
      const page = <DonorPolicyBoundary>{node}</DonorPolicyBoundary>;
      const container = document.createElement("div");
      container.innerHTML = renderToString(page);
      document.body.append(container);
      const sent = container.querySelector("section");
      assert.isNotNull(sent);
      expect(sent.classList).toContain("hidden");

      const view = render(page, {
        container,
        hydrate: true,
        onRecoverableError: recovered,
      });

      await act(async () => undefined);
      expect(container.querySelector("section")).toBe(sent);
      expect(sent.classList).not.toContain("hidden");
      expect(complaints).not.toHaveBeenCalled();
      expect(recovered).not.toHaveBeenCalled();
      view.unmount();
      container.remove();
    });
  });

  it("is left out without asking for funds when there is no host", async () => {
    state.funds = [{ id: GENERAL, name: "General Fund", publicNote: null }];

    await expect(
      SupportOurMinistry({ readFunds, host: "  " }),
    ).resolves.toBeNull();
    expect(state.hosts).toEqual([]);
  });
});

const PUBLIC_SOURCES = [
  "apps/donor/app/(public)",
  "packages/ui/components/public",
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);

    if (statSync(full).isDirectory()) {
      return sourceFiles(full);
    }

    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

describe("AL-2681 PR 2, #2857 item 49 (D-18, AL-2680 WP7 4e: the frames and the home page's list carry the calls to give)", () => {
  it("every call to give the website's pages draw, outside checkout's own route, addresses checkout by an ID a read returned", () => {
    const files = PUBLIC_SOURCES.flatMap(sourceFiles).filter(
      (file) => !file.split(path.sep).includes("checkout"),
    );

    const calls = files.flatMap((file) =>
      [...readFileSync(file, "utf-8").matchAll(/\/checkout\?[^`"'\s]*/g)].map(
        (match) => `${path.relative(".", file)}: ${match[0]}`,
      ),
    );

    expect(calls.length).toBeGreaterThan(0);

    for (const call of calls) {
      expect(call).toMatch(
        /: \/checkout\?(fund_id|missionary_id)=\$\{encodeURIComponent\([\w.]+\.(id|fundId|workerId)\)\}$/,
      );
    }
  });

  it("no public call to give names a fund in its address", () => {
    const files = PUBLIC_SOURCES.flatMap(sourceFiles);
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const source = readFileSync(file, "utf-8");
      expect(source, file).not.toMatch(
        /[?&](fund|fund_id|missionary_id)=(?!\$\{encodeURIComponent\()/,
      );
      expect(source, file).not.toMatch(/fund=general/i);
    }
  });
});

test("uses the default closed giving gate without reading funds", async () => {
  vi.stubEnv("GUEST_GIVING_ENABLED", "false");

  const fetchFunds = vi.fn(() => {
    throw new Error("Unexpected funds request");
  });

  vi.stubGlobal("fetch", fetchFunds);

  try {
    render(
      <DonorPolicyBoundary>
        {await SupportOurMinistry({ host: HOST })}
      </DonorPolicyBoundary>,
    );
    expect(
      screen.getByText(
        "Gifts to the organization can’t be made here right now.",
      ),
    ).toBeTruthy();
    expect(fetchFunds).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
  }
});
