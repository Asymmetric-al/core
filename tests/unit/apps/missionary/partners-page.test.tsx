// @vitest-environment jsdom

import { servePartners } from "./layout-shell";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { DataTable } from "@asym/ui/components/shadcn/data-table";

import { createDonorColumns } from "../../../../apps/missionary/app/donors/donors-page-columns";
import { DonorsPageDetail } from "../../../../apps/missionary/app/donors/donors-page-detail";
import { DonorsPageRoster } from "../../../../apps/missionary/app/donors/donors-page-roster";
import { DonorsPageStats } from "../../../../apps/missionary/app/donors/donors-page-stats";
import { DonorsPageViewProvider } from "../../../../apps/missionary/app/donors/use-donors-page-view";
import { QueryClientProvider } from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";

import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

const fixture = vi.hoisted<{ rows: Donor[]; width: number }>(() => ({
  rows: [],
  width: 1440,
}));

if (!Reflect.has(Element.prototype, "scrollIntoView")) {
  Element.prototype.scrollIntoView = () => {};
}

function partner(id: string, name: string): Donor {
  return {
    id,
    name,
    initials: name.slice(0, 2).toUpperCase(),
    type: "Person",
    status: "Active",
    total_given: 20_400,
    last_gift_date: null,
    last_gift_amount: null,
    has_gift_history: false,
    frequency: "One-time",
    email: `${id}@example.test`,
    phone: "555-0100",
    preferred_contact: "email",
    location: "Fixture City",
    address: {},
    joined_date: "2026-01-01T12:00:00Z",
    tags: [],
    score: 0,
    activities: [],
    recurring_donations: [],
    has_active_pledge: false,
  };
}

function matchesWidth(query: string, width: number) {
  const min = /min-width:\s*(\d+)px/.exec(query);
  const max = /max-width:\s*(\d+)px/.exec(query);

  return (!min || width >= Number(min[1])) && (!max || width <= Number(max[1]));
}

beforeEach(() => {
  fixture.rows = [
    partner("r21-a", "Roster Partner A"),
    partner("r21-b", "Roster Partner B"),
  ];
  fixture.width = 1440;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: matchesWidth(query, fixture.width),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderPartners(children: React.ReactNode) {
  await act(async () => {
    render(
      <QueryClientProvider
        client={servePartners("r21-missionary", fixture.rows, (path, init) => {
          if (path === "/api/missionary/portal" && init.method === "GET") {
            return new Promise<Response>(() => {});
          }

          if (/^\/api\/missionary\/donors\/[^/]+\/gifts$/u.test(path)) {
            return Response.json({ gifts: [] });
          }

          throw new Error(`Unexpected request ${init.method} ${path}`);
        })}
      >
        <DonorsPageViewProvider>{children}</DonorsPageViewProvider>
      </QueryClientProvider>,
    );
  });
}

/** The virtualized desktop table needs a measured scroll box to render rows. */
function giveTheTableRoom() {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(640);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(560);
}

function openControl(name: string) {
  return screen.getByRole("button", { name: new RegExp(`^${name}`) });
}

describe("open partner in the desktop roster", () => {
  it("names the roster region and table for partners", async () => {
    giveTheTableRoom();
    await renderPartners(<DonorsPageRoster />);

    const roster = await screen.findByRole("region", { name: "Partners" });
    expect(
      within(roster).getByRole("table", { name: "Partners" }),
    ).toBeTruthy();
  });

  it("marks only the open partner, quietly and without the keyboard ring", async () => {
    giveTheTableRoom();
    await renderPartners(<DonorsPageRoster />);

    // Each partner is a real control, so the keyboard can reach the list.
    const openB = await screen.findByRole("button", {
      name: /^Roster Partner B/,
    });

    expect(openB.getAttribute("aria-current")).toBeNull();
    act(() => openB.focus());
    fireEvent.click(openB);

    await waitFor(() =>
      expect(openControl("Roster Partner B").getAttribute("aria-current")).toBe(
        "true",
      ),
    );
    const openRow = openControl("Roster Partner B").closest("tr");
    assert.isNotNull(openRow);
    const otherRow = openControl("Roster Partner A").closest("tr");
    assert.isNotNull(otherRow);
    expect(
      openControl("Roster Partner A").getAttribute("aria-current"),
    ).toBeNull();
    // The table's own selected row: a muted fill.
    expect(openRow.getAttribute("data-state")).toBe("selected");
    expect(otherRow.getAttribute("data-state")).not.toBe("selected");

    // Like the Tasks page's active card, a primary edge rather than a solid
    // primary disc.
    const avatar = openRow.querySelector('[data-slot="avatar"]');
    assert.isNotNull(avatar);
    expect(avatar.className).toContain("border-primary");
    const fallback = openRow.querySelector('[data-slot="avatar-fallback"]');
    assert.isNotNull(fallback);
    expect(fallback.className).not.toContain("bg-primary");

    // Clicking a partner leaves no keyboard ring on its row.
    for (const row of [openRow, otherRow]) {
      expect(row.className).not.toMatch(/\bring-2\b/);
    }
  });

  it("gives every partner a native button in the tab order", async () => {
    giveTheTableRoom();
    await renderPartners(<DonorsPageRoster />);

    const openA = await screen.findByRole("button", {
      name: /^Roster Partner A/,
    });

    // Native buttons turn Enter and Space into a click.
    expect(openA.tagName).toBe("BUTTON");
    expect(openA.tabIndex).toBe(0);
    // The photo and initials stay out of the name; the partner's name leads.
    expect(openA.textContent).toContain("RO");
    // No second, unreachable row-by-row model competes with it.
    expect(openA.closest("tr")).toHaveProperty("tabIndex", -1);
    act(() => openA.focus());
    fireEvent.click(openA);
    await waitFor(() =>
      expect(openControl("Roster Partner A").getAttribute("aria-current")).toBe(
        "true",
      ),
    );
    expect(document.activeElement).toBe(openControl("Roster Partner A"));
  });
});

describe("open partner's giving summary", () => {
  function statValue(label: string) {
    return screen.getByText(label, { selector: "p" }).nextElementSibling
      ?.textContent;
  }

  it("shows no unqualified amounts and gives the last gift's date", async () => {
    fixture.rows = [
      { ...partner("r21-a", "Roster Partner A"), total_given: 75_500 },
      {
        ...partner("r21-b", "Roster Partner B"),
        total_given: 70_667,
        last_gift_amount: 7550,
        last_gift_date: "2026-03-11T12:00:00Z",
        has_gift_history: true,
      },
      // Added by hand: the Add partner dialog stores 0 and no date.
      {
        ...partner("r21-c", "Roster Partner C"),
        last_gift_amount: 0,
        last_gift_date: null,
      },
    ];
    giveTheTableRoom();
    await renderPartners(
      <>
        <DonorsPageRoster />
        <DonorsPageDetail />
      </>,
    );

    const row = await screen.findByRole("button", {
      name: /^Roster Partner A/,
    });

    expect(row.textContent).not.toMatch(/lifetime|given|unavailable|\$/i);

    fireEvent.click(row);
    await screen.findByRole("heading", { name: "Roster Partner A" });
    expect(screen.queryByText("Lifetime", { selector: "p" })).toBeNull();
    // No gift on record: say so rather than show a $0.00 gift.
    expect(statValue("Last gift")).toBe("No gifts yet");

    fireEvent.click(openControl("Roster Partner B"));
    await screen.findByRole("heading", { name: "Roster Partner B" });
    await waitFor(() => expect(statValue("Last gift")).toBe("Mar 11, 2026"));
    expect(screen.queryByText("Unavailable")).toBeNull();
    expect(screen.queryByText(/\$75|\$70|\$7/)).toBeNull();
    expect(screen.queryByText(/Currency is not established/)).toBeNull();

    fireEvent.click(openControl("Roster Partner C"));
    await screen.findByRole("heading", { name: "Roster Partner C" });
    await waitFor(() => expect(statValue("Last gift")).toBe("No gifts yet"));
  });

  it.each([
    ["Monthly", "Monthly"],
    ["Irregular", "Irregular or not known"],
    ["", "Not known"],
  ])(
    "shows a stored frequency of %j as the missionary's expectation, never as giving (FR-99)",
    async (frequency, shown) => {
      fixture.rows = [{ ...partner("r21-a", "Roster Partner A"), frequency }];
      giveTheTableRoom();
      await renderPartners(
        <>
          <DonorsPageRoster />
          <DonorsPageDetail />
        </>,
      );
      fireEvent.click(
        await screen.findByRole("button", { name: /^Roster Partner A/ }),
      );
      await screen.findByRole("heading", { name: "Roster Partner A" });
      expect(statValue("Expected giving")).toBe(shown);
      expect(screen.queryByText("Gives", { selector: "p" })).toBeNull();
    },
  );

  it("heads the roster's frequency column as an expectation and never leaves it blank (FR-99)", async () => {
    fixture.rows = [
      { ...partner("r21-a", "Roster Partner A"), frequency: "" },
      { ...partner("r21-b", "Roster Partner B"), frequency: "Irregular" },
    ];
    await renderPartners(
      <DataTable columns={createDonorColumns()} data={fixture.rows} />,
    );

    expect(
      screen.getByRole("columnheader", { name: "Expected giving" }),
    ).toBeTruthy();
    expect(screen.queryByText("Frequency")).toBeNull();
    expect(
      openControl("Roster Partner A").closest("tr")?.textContent,
    ).toContain("Not known");
    expect(
      openControl("Roster Partner B").closest("tr")?.textContent,
    ).toContain("Irregular or not known");
  });
});

describe("partner open on a phone", () => {
  function rowFor(name: string) {
    const row = screen
      .getByText(name)
      .closest<HTMLElement>('button, [tabindex="0"]');

    assert.isNotNull(row);

    return row;
  }

  it("keeps the roster mounted without rendering other cards on each note edit", async () => {
    fixture.width = 390;
    const readInitials = vi.fn(() => "RC");
    fixture.rows.push({
      ...partner("r21-c", "Roster Partner C"),
      get initials() {
        return readInitials();
      },
    });
    await renderPartners(
      <>
        <DonorsPageRoster />
        <DonorsPageDetail />
      </>,
    );
    const otherCard = rowFor("Roster Partner C");
    expect(otherCard.textContent).toContain("RC");
    fireEvent.click(rowFor("Roster Partner A"));
    const note = await screen.findByLabelText("Activity note");
    act(() => note.focus());
    readInitials.mockClear();

    fireEvent.change(note, { target: { value: "Follow up" } });

    expect(note).toHaveProperty("value", "Follow up");
    expect(document.activeElement).toBe(note);
    expect(rowFor("Roster Partner C")).toBe(otherCard);
    expect(readInitials).not.toHaveBeenCalled();
  });

  it("steps the summary aside for the open partner and restores it on Back", async () => {
    fixture.width = 390;
    await renderPartners(
      <>
        <DonorsPageStats />
        <DonorsPageRoster />
        <DonorsPageDetail />
      </>,
    );

    const summary = screen.getByRole("button", {
      name: /Monthly partners/,
    }).parentElement;

    assert.isNotNull(summary);

    expect(summary.className.split(/\s+/)).not.toContain("max-lg:hidden");

    // Totals carry cents, so the figures step down a size on phones to stay
    // inside two-up tiles.
    const card = screen
      .getByText("Partners", { selector: '[data-slot="card-description"]' })
      .closest('[data-slot="card"]');

    assert.isNotNull(card);
    const total = card.querySelector('[data-slot="card-content"] p');
    assert.isNotNull(total);

    expect(total.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["text-xl", "sm:text-2xl"]),
    );

    const row = rowFor("Roster Partner B");
    act(() => row.focus());
    fireEvent.click(row);

    const back = await screen.findByRole("button", {
      name: "Back to partner list",
    });

    // Below lg the detail starts at the top: the tiles hide like the list.
    expect(summary.className.split(/\s+/)).toContain("max-lg:hidden");
    expect(summary.className.split(/\s+/)).not.toContain("hidden");
    await waitFor(() => expect(document.activeElement).toBe(back));

    fireEvent.click(back);
    await waitFor(() =>
      expect(document.activeElement).toBe(rowFor("Roster Partner B")),
    );
    expect(summary.className.split(/\s+/)).not.toContain("max-lg:hidden");
  });

  it("labels a missing kind without suggesting the partner is a person", async () => {
    fixture.width = 390;
    fixture.rows = [
      { ...partner("r21-a", "Roster Partner A"), type: null },
      { ...partner("r21-b", "Roster Partner B"), type: "Church" },
    ];
    await renderPartners(
      <>
        <DonorsPageRoster />
        <DonorsPageDetail />
      </>,
    );

    fireEvent.click(rowFor("Roster Partner A"));

    const heading = await screen.findByRole("heading", {
      name: "Roster Partner A",
    });

    const facts = heading.nextElementSibling;
    assert.isOk(facts);
    expect(facts.textContent).toBe("Fixture CityKind not known");
    expect(facts.querySelectorAll("svg")).toHaveLength(1);

    fireEvent.click(
      screen.getByRole("button", { name: "Back to partner list" }),
    );
    await waitFor(() => expect(screen.queryByRole("tablist")).toBeNull());
    fireEvent.click(rowFor("Roster Partner B"));
    await screen.findByRole("heading", { name: "Roster Partner B" });
    expect(screen.getByText("Church")).toBeTruthy();
  });

  it.each(["Person", "Household", "Organization"] as const)(
    "shows the documented %s badge without a subtype",
    async (type) => {
      fixture.width = 390;
      fixture.rows = [{ ...partner("r21-a", "Pat"), type }];
      await renderPartners(
        <>
          <DonorsPageRoster />
          <DonorsPageDetail />
        </>,
      );
      fireEvent.click(rowFor("Pat"));
      await screen.findByRole("heading", { name: "Pat" });
      expect(screen.getByText(type)).toBeTruthy();
    },
  );

  it("shows no kind or unknown badge for an anonymous partner", async () => {
    fixture.width = 390;
    fixture.rows = [{ ...partner("r21-a", "Hidden"), is_anonymous: true }];
    await renderPartners(
      <>
        <DonorsPageRoster />
        <DonorsPageDetail />
      </>,
    );
    fireEvent.click(rowFor("Anonymous partner"));
    await screen.findByRole("heading", { name: "Anonymous partner" });
    expect(screen.queryByText(/^(Person|Kind not known)$/)).toBeNull();
  });

  it("shows the organization subtype and its legal name on the contact tab", async () => {
    fixture.width = 390;
    fixture.rows = [
      {
        ...partner("r21-a", "Maple Grove"),
        type: "Organization",
        org_type: "foundation",
        legal_name: "Maple Grove Foundation",
        title: "Treasurer",
      },
    ];
    await renderPartners(
      <>
        <DonorsPageRoster />
        <DonorsPageDetail />
      </>,
    );

    fireEvent.click(rowFor("Maple Grove"));
    await expect(
      screen.findByText("Organization (Foundation)"),
    ).resolves.toBeTruthy();
    fireEvent.click(await screen.findByRole("tab", { name: "Contact" }));
    await expect(
      screen.findByText("Maple Grove Foundation"),
    ).resolves.toBeTruthy();
    expect(screen.getByText("Legal name")).toBeTruthy();
    expect(
      screen.getByText("Treasurer").previousElementSibling?.textContent,
    ).toBe("Title");
  });

  it("shows an edge cue for tabs past either end of the rail", async () => {
    fixture.width = 390;
    await renderPartners(
      <>
        <DonorsPageRoster />
        <DonorsPageDetail />
      </>,
    );
    fireEvent.click(rowFor("Roster Partner A"));
    const tablist = await screen.findByRole("tablist");
    expect(
      within(tablist)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Overview", "Tasks", "Contact", "Recurring", "Giving"]);

    const railRoot = tablist.closest<HTMLElement>('[data-slot="scroll-area"]');
    assert.isNotNull(railRoot);
    const frame = railRoot.parentElement;
    assert.isNotNull(frame);
    // Phones get a narrower inset so more of the rail shows.
    expect(frame.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["px-4", "sm:px-6"]),
    );

    const cues = [
      ...frame.querySelectorAll<HTMLElement>(":scope > [aria-hidden='true']"),
    ];

    expect(cues).toHaveLength(2);
    const [start, end] = cues;
    assert.isDefined(start);
    assert.isDefined(end);
    // Base UI marks the rail root while tabs are hidden past an edge.
    expect(start.className).toContain(
      "group-has-data-[overflow-x-start]/tab-rail:flex",
    );
    expect(end.className).toContain(
      "group-has-data-[overflow-x-end]/tab-rail:flex",
    );

    for (const cue of cues) {
      expect(cue.className.split(/\s+/)).toContain("hidden");
      expect(cue.className).toContain("pointer-events-none");
      // The fade is a transparency mask, so a bare chevron would sit on
      // half-faded tab text; a solid disc in the card colour keeps it clean.
      const icon = cue.querySelector("svg");
      assert.isNotNull(icon);
      const disc = icon.parentElement;
      assert.isNotNull(disc);
      expect(disc).not.toBe(cue);
      expect(disc.className.split(/\s+/)).toEqual(
        expect.arrayContaining(["rounded-full", "bg-card"]),
      );
    }

    expect(frame.className).toContain("group/tab-rail");
  });

  it("scrolls the chosen tab into the rail when the next partner opens", async () => {
    fixture.width = 390;
    const RAIL = { left: 33, width: 324 };
    const TABS = ["Overview", "Tasks", "Contact", "Recurring", "Giving"];
    const WIDTHS = [79, 54, 71, 77.56, 59.8];
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function measureRail(this: Element) {
        if (this.getAttribute("data-slot") === "scroll-area-viewport") {
          return new DOMRect(RAIL.left, 220, RAIL.width, 44);
        }

        const viewport = this.closest<HTMLElement>(
          '[data-slot="scroll-area-viewport"]',
        );

        const index = TABS.indexOf(this.textContent ?? "");

        if (this.getAttribute("role") === "tab" && viewport && index !== -1) {
          const offset = WIDTHS.slice(0, index).reduce((a, b) => a + b, 0);

          return new DOMRect(
            RAIL.left + 3 + offset - viewport.scrollLeft,
            224,
            WIDTHS[index],
            36,
          );
        }

        return new DOMRect(0, 0, 0, 0);
      },
    );
    await renderPartners(
      <>
        <DonorsPageRoster />
        <DonorsPageDetail />
      </>,
    );
    fireEvent.click(rowFor("Roster Partner A"));
    fireEvent.click(await screen.findByRole("tab", { name: "Giving" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Back to partner list" }),
    );
    await waitFor(() => expect(screen.queryByRole("tablist")).toBeNull());

    fireEvent.click(rowFor("Roster Partner B"));
    await screen.findByRole("heading", { name: "Roster Partner B" });
    const giving = screen.getByRole("tab", { name: "Giving" });
    expect(giving.getAttribute("aria-selected")).toBe("true");

    const rail = giving.closest<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    );

    assert.isNotNull(rail);

    await waitFor(() => expect(rail.scrollLeft).toBeGreaterThan(0));
    expect(giving.getBoundingClientRect().right).toBeLessThanOrEqual(
      RAIL.left + RAIL.width,
    );
  });
});
