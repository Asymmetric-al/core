// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PageAddressControl,
  PageAddressInspectorTarget,
  PageAddressSlot,
} from "../../../../apps/admin/src/cms-ui/web-studio/pages/document/PageAddressField";
import { ParentPagePicker } from "../../../../apps/admin/src/cms-ui/web-studio/pages/shared/ParentPagePicker";
import {
  describePageAddressChange,
  evaluateParentChoices,
} from "../../../../apps/admin/src/cms-ui/web-studio/pages/shared/page-tree-model";

import type { SitePageSummary } from "../../../../apps/admin/src/cms-ui/web-studio/pages/shared/page-tree-model";

const SAMPLE_PAGES: readonly SitePageSummary[] = [
  {
    id: "p-home",
    title: "Home",
    slug: "home",
    family: "standard",
    parentPage: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
  {
    id: "p-about",
    title: "About",
    slug: "about",
    family: "standard",
    parentPage: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
  {
    id: "p-who",
    title: "Who we are",
    slug: "who-we-are",
    family: "standard",
    parentPage: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
  {
    id: "p-team",
    title: "Team",
    slug: "team",
    family: "standard",
    parentPage: "p-about",
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
  {
    id: "p-staff",
    title: "Staff",
    slug: "staff",
    family: "standard",
    parentPage: "p-team",
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
  {
    id: "p-story",
    title: "Spring Update",
    slug: "spring-update",
    family: "article",
    parentPage: "p-about",
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
  {
    id: "p-worker",
    title: "Jane Doe",
    slug: "jane-doe",
    family: "missionary",
    parentPage: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
  {
    id: "p-fund",
    title: "Kenya School",
    slug: "kenya-school",
    family: "project",
    parentPage: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
];

afterEach(cleanup);

describe("evaluateParentChoices", () => {
  it("lists only ordinary non-home pages outside the page and its descendants", () => {
    const result = evaluateParentChoices({
      pages: SAMPLE_PAGES,
      subjectId: "p-team",
    });

    expect(result.eligible.map((item) => item.id)).toEqual([
      "p-about",
      "p-who",
    ]);
    expect(result.eligible.map((item) => item.address)).toEqual([
      "/about",
      "/who-we-are",
    ]);
  });

  it("explains in one line why home, self, descendants, articles, workers, and funds cannot be parents when searched", () => {
    const home = evaluateParentChoices({
      pages: SAMPLE_PAGES,
      subjectId: "p-team",
      search: "Home",
    });

    expect(home.ineligible).toEqual([
      expect.objectContaining({
        id: "p-home",
        reason: "The home page can’t have pages below it.",
      }),
    ]);

    const selfAndDescendant = evaluateParentChoices({
      pages: SAMPLE_PAGES,
      subjectId: "p-team",
      search: "s",
    });

    expect(selfAndDescendant.ineligible).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "p-staff",
          reason: "This page is already below the page you’re moving.",
        }),
        expect.objectContaining({
          id: "p-story",
          reason: "Articles can’t have pages below them.",
        }),
        expect.objectContaining({
          id: "p-fund",
          reason: "Fund pages can’t have pages below them.",
        }),
      ]),
    );

    const selfOnly = evaluateParentChoices({
      pages: SAMPLE_PAGES,
      subjectId: "p-team",
      search: "Team",
    });

    expect(selfOnly.ineligible).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "p-team",
          reason: "A page can’t be placed below itself.",
        }),
      ]),
    );

    const worker = evaluateParentChoices({
      pages: SAMPLE_PAGES,
      subjectId: "p-team",
      search: "Jane",
    });

    expect(worker.ineligible).toEqual([
      expect.objectContaining({
        id: "p-worker",
        reason: "Missionary pages can’t have pages below them.",
      }),
    ]);
  });

  it("refuses parents that would push a subtree deeper than 10 levels", () => {
    const chain: SitePageSummary[] = Array.from({ length: 10 }, (_, index) => ({
      id: `n-${index + 1}`,
      title: `Level ${index + 1}`,
      slug: `level-${index + 1}`,
      family: "standard",
      parentPage: index === 0 ? null : `n-${index}`,
      updatedAt: "2026-12-01T00:00:00.000Z",
    }));

    const branch: SitePageSummary[] = [
      {
        id: "b-root",
        title: "Branch",
        slug: "branch",
        family: "standard",
        parentPage: null,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "b-child",
        title: "Leaf",
        slug: "leaf",
        family: "standard",
        parentPage: "b-root",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];

    const result = evaluateParentChoices({
      pages: [...chain, ...branch],
      subjectId: "b-root",
      search: "Level",
    });

    expect(result.eligible.map((item) => item.id)).toEqual([
      "n-1",
      "n-2",
      "n-3",
      "n-4",
      "n-5",
      "n-6",
      "n-7",
      "n-8",
    ]);
    expect(result.ineligible.map(({ id, reason }) => ({ id, reason }))).toEqual(
      [
        { id: "n-9", reason: "This would go deeper than 10 levels." },
        { id: "n-10", reason: "This would go deeper than 10 levels." },
      ],
    );

    const reserved = evaluateParentChoices({
      pages: chain.map((page) =>
        page.id === "n-1" ? { ...page, slug: "give" } : page,
      ),
      search: "Level 10",
    });

    expect(reserved.ineligible.map((item) => item.reason)).toEqual([
      "Pages can’t be placed below this reserved address.",
    ]);
  });

  it("calls an address that no page can have invalid instead of reserved", () => {
    const { ineligible } = evaluateParentChoices({
      pages: SAMPLE_PAGES.map((page) =>
        page.id === "p-who" ? { ...page, slug: "Who we are" } : page,
      ),
      search: "Who",
    });

    expect(ineligible).toMatchObject([
      { id: "p-who", reason: "This page doesn’t have a valid address yet." },
    ]);
  });

  it("excludes reserved parent prefixes like /give and /missionaries and parents over 200 characters", () => {
    const longSlugA = "a".repeat(75);
    const longSlugB = "b".repeat(75);
    const longSlugC = "c".repeat(55);

    const pages: SitePageSummary[] = [
      {
        id: "p-give",
        title: "Give",
        slug: "give",
        family: "standard",
        parentPage: null,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "p-missionaries",
        title: "Missionaries",
        slug: "missionaries",
        family: "standard",
        parentPage: null,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "p-long-1",
        title: "Long One",
        slug: longSlugA,
        family: "standard",
        parentPage: null,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "p-long-2",
        title: "Long Two",
        slug: longSlugB,
        family: "standard",
        parentPage: "p-long-1",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "p-longest",
        title: "Longest",
        slug: "d".repeat(48),
        family: "standard",
        parentPage: "p-long-2",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "p-subject",
        title: "Subject",
        slug: longSlugC,
        family: "standard",
        parentPage: null,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];

    const result = evaluateParentChoices({
      pages,
      subjectId: "p-subject",
      search: "",
    });

    expect(result.eligible.map((item) => item.id)).toEqual(["p-long-1"]);
    expect(result.ineligible).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "p-give",
          reason: "Pages can’t be placed below this reserved address.",
        }),
        expect.objectContaining({
          id: "p-missionaries",
          reason: "Pages can’t be placed below this reserved address.",
        }),
        expect.objectContaining({
          id: "p-long-2",
          reason: "This would make the web address longer than 200 characters.",
        }),
        expect.objectContaining({
          id: "p-longest",
          reason: "This would make the web address longer than 200 characters.",
        }),
      ]),
    );
  });
});

describe("describePageAddressChange", () => {
  it("reports Live now and After publishing when a live page changes parent or own part", () => {
    const moved = describePageAddressChange({
      slug: "team",
      parentPage: "p-who",
      pages: SAMPLE_PAGES,
      livePath: "/about/team",
      plannedPath: undefined,
      modified: true,
    });

    expect(moved.isChanging).toBe(true);
    expect(moved.summaryText).toBe(
      "Live now: /about/team. After publishing: /who-we-are/team.",
    );
  });

  it("uses plannedPath from heads when saved and unmodified", () => {
    const saved = describePageAddressChange({
      slug: "team",
      parentPage: "p-who",
      pages: SAMPLE_PAGES,
      livePath: "/about/team",
      plannedPath: "/who-we-are/team",
      modified: false,
    });

    expect(saved.isChanging).toBe(true);
    expect(saved.summaryText).toBe(
      "Live now: /about/team. After publishing: /who-we-are/team.",
    );
  });

  it("shows Web address without a change notice when draft matches live", () => {
    const same = describePageAddressChange({
      slug: "team",
      parentPage: "p-about",
      pages: SAMPLE_PAGES,
      livePath: "/about/team",
      plannedPath: "/about/team",
      modified: false,
    });

    expect(same.isChanging).toBe(false);
    expect(same.summaryText).toBe("Web address: /about/team");
  });

  it("plans from the parent’s live address when the parent has an unpublished rename", () => {
    const renamedParentPages: SitePageSummary[] = [
      {
        id: "p-about",
        title: "About us",
        slug: "who-we-are",
        family: "standard",
        parentPage: null,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "p-team",
        title: "Team",
        slug: "team",
        family: "standard",
        parentPage: "p-about",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];

    const unmodified = describePageAddressChange({
      slug: "team",
      parentPage: "p-about",
      savedParentPage: "p-about",
      pages: renamedParentPages,
      livePath: "/about/team",
      plannedPath: "/about/team",
      parentPublicationStatus: "ready",
      parentLivePath: "/about",
      modified: false,
    });

    expect(unmodified.isChanging).toBe(false);
    expect(unmodified.summaryText).toBe("Web address: /about/team");

    const editedBody = describePageAddressChange({
      slug: "team",
      parentPage: "p-about",
      savedParentPage: "p-about",
      pages: renamedParentPages,
      livePath: "/about/team",
      plannedPath: "/about/team",
      parentPublicationStatus: "ready",
      parentLivePath: "/about",
      modified: true,
    });

    expect(editedBody.isChanging).toBe(false);
    expect(editedBody.summaryText).toBe("Web address: /about/team");

    const editedSlug = describePageAddressChange({
      slug: "our-team",
      parentPage: "p-about",
      savedParentPage: "p-about",
      pages: renamedParentPages,
      livePath: "/about/team",
      plannedPath: "/about/team",
      parentPublicationStatus: "ready",
      parentLivePath: "/about",
      modified: true,
    });

    expect(editedSlug.isChanging).toBe(true);
    expect(editedSlug.summaryText).toBe(
      "Live now: /about/team. After publishing: /about/our-team.",
    );
  });

  it("tells editors to publish an unpublished parent first and avoids false prompts while loading or unavailable", () => {
    const unpublished = describePageAddressChange({
      slug: "team",
      parentPage: "p-about",
      savedParentPage: "p-about",
      pages: SAMPLE_PAGES,
      livePath: null,
      plannedPath: undefined,
      parentPublicationStatus: "ready",
      parentLivePath: null,
      modified: false,
    });

    expect(unpublished.summaryText).toBe(
      "Publish “About” first to publish this page.",
    );

    const loading = describePageAddressChange({
      slug: "team",
      parentPage: "p-about",
      savedParentPage: "p-about",
      pages: [],
      livePath: null,
      plannedPath: undefined,
      parentPublicationStatus: "loading",
      pagesLoading: true,
      modified: false,
    });

    expect(loading.summaryText).toBe("Checking the full address…");

    const failed = describePageAddressChange({
      slug: "team",
      parentPage: "p-about",
      savedParentPage: "p-about",
      pages: [],
      livePath: null,
      plannedPath: undefined,
      parentPublicationStatus: "unavailable",
      pagesError: true,
      modified: false,
    });

    expect(failed.summaryText).toBe("Couldn’t check the full address.");
  });
});

describe("ParentPagePicker", () => {
  it.each([
    [21, "1 more page"],
    [30, "10 more pages"],
  ] as const)(
    "counts the remaining unavailable matches among %i articles",
    (count, remaining) => {
      const articles: SitePageSummary[] = Array.from(
        { length: count },
        (_, index) => ({
          id: `article-${index}`,
          title: `Camp ${index}`,
          slug: `camp-${index}`,
          family: "article",
          parentPage: null,
          updatedAt: "2026-12-01T00:00:00.000Z",
        }),
      );

      render(
        <ParentPagePicker
          id="parent-picker"
          value="p-about"
          pages={[...SAMPLE_PAGES, ...articles]}
          subjectId="p-team"
          onChange={vi.fn<(value: string | null) => void>()}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: /About/ }));

      const search = screen.getByRole("textbox", {
        name: "Search parent pages",
      });

      fireEvent.change(search, { target: { value: "Camp" } });

      const results = screen.getByRole("region", {
        name: "Pages that can’t be chosen as a parent",
      });

      expect(within(results).getAllByRole("listitem")).toHaveLength(20);
      expect(results.textContent).toContain(
        `${remaining} can’t be chosen. Narrow your search to see more.`,
      );
      fireEvent.change(search, { target: { value: "Camp 20" } });
      expect(results.textContent).toContain("Camp 20");
      expect(results.textContent).not.toContain("more page");
    },
  );

  it("lets staff search, select an eligible parent, and see why ineligible matches cannot be chosen", () => {
    const onChange = vi.fn<(value: string | null) => void>();

    render(
      <ParentPagePicker
        id="parent-picker"
        value="p-about"
        pages={SAMPLE_PAGES}
        subjectId="p-team"
        onChange={onChange}
      />,
    );

    const trigger = screen.getByRole("button", { name: /About/ });
    fireEvent.click(trigger);

    const search = screen.getByRole("textbox", { name: "Search parent pages" });
    fireEvent.change(search, { target: { value: "Spring" } });

    expect(
      screen.getByText("Articles can’t have pages below them."),
    ).toBeTruthy();

    fireEvent.change(search, { target: { value: "Who" } });
    const option = screen.getByRole("option", { name: /Who we are/ });
    fireEvent.click(option);

    expect(onChange).toHaveBeenCalledWith("p-who");
  });

  it("supports keyboard navigation, status announcements, and selecting Top level", () => {
    const onChange = vi.fn<(value: string | null) => void>();

    render(
      <ParentPagePicker
        id="parent-picker-kbd"
        value="p-about"
        pages={SAMPLE_PAGES}
        subjectId="p-team"
        onChange={onChange}
      />,
    );

    const trigger = screen.getByRole("button", { name: "About (/about)" });
    fireEvent.click(trigger);

    const search = screen.getByRole("textbox", { name: "Search parent pages" });

    const listbox = screen.getByRole("listbox", {
      name: "Parent page options",
    });

    const options = within(listbox).getAllByRole("option");
    expect(options).toHaveLength(3);

    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(document.activeElement).toBe(options[0]);

    if (options[0]) {
      fireEvent.keyDown(options[0], { key: "ArrowDown" });
    }

    expect(document.activeElement).toBe(options[1]);

    if (options[1]) {
      fireEvent.keyDown(options[1], { key: "End" });
    }

    expect(document.activeElement).toBe(options[2]);

    if (options[2]) {
      fireEvent.keyDown(options[2], { key: "Home" });
    }

    expect(document.activeElement).toBe(options[0]);

    if (options[0]) {
      fireEvent.keyDown(options[0], { key: "ArrowUp" });
    }

    expect(document.activeElement).toBe(search);

    fireEvent.change(search, { target: { value: "zzzz" } });
    expect(screen.getByRole("status").textContent).toBe(
      "No pages can be chosen for “zzzz”.",
    );

    fireEvent.change(search, { target: { value: "" } });

    const topLevel = within(
      screen.getByRole("listbox", { name: "Parent page options" }),
    ).getByRole("option", { name: /Top level/ });

    fireEvent.click(topLevel);

    expect(onChange).toHaveBeenCalledWith(null);
  });

  const nextFrame = () =>
    act(async () => {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => resolve());
      });
    });

  it.each([150, 250])(
    "puts the keyboard on the first new page each time a list of %i pages shows more",
    async (length) => {
      render(
        <ParentPagePicker
          id="parent-picker-long"
          value={null}
          pages={Array.from({ length }, (_, index) => {
            const number = String(index).padStart(3, "0");

            return {
              id: `p-${number}`,
              title: `Page ${number}`,
              slug: `page-${number}`,
              family: "standard",
              parentPage: null,
              updatedAt: "2026-12-01T00:00:00.000Z",
            };
          })}
          onChange={vi.fn<(value: string | null) => void>()}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: "Top level" }));

      for (let first = 100; first < length; first += 100) {
        const more = screen.getByRole("button", {
          name: `Show more (${length - first} left)`,
        });

        act(() => more.focus());
        await nextFrame();
        fireEvent.click(more);
        await nextFrame();
        expect(document.activeElement?.textContent).toBe(
          `Page ${first}/page-${first}`,
        );
      }

      expect(screen.queryByRole("button", { name: /^Show more/ })).toBeNull();
    },
  );
});

describe("PageAddressControl", () => {
  it("exposes both the Parent page label and selected choice as the picker name and edits parent and slug", () => {
    const onSlugChange = vi.fn<(value: string) => void>();
    const onParentChange = vi.fn<(value: string | null) => void>();

    const view = render(
      <PageAddressControl
        family="standard"
        slug="team"
        slugId="field-slug"
        slugName="slug"
        parentPage="p-who"
        pages={SAMPLE_PAGES}
        subjectId="p-team"
        livePath="/about/team"
        plannedPath="/who-we-are/team"
        modified={false}
        onSlugChange={onSlugChange}
        onParentChange={onParentChange}
      />,
    );

    expect(
      screen.getByText(
        "Live now: /about/team. After publishing: /who-we-are/team.",
      ),
    ).toBeTruthy();

    const picker = screen.getByRole("button", {
      name: "Parent page Who we are (/who-we-are)",
    });

    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("option", { name: /About/ }));
    expect(onParentChange).toHaveBeenCalledWith("p-about");

    const slugInput = screen.getByLabelText("Address part");
    fireEvent.change(slugInput, { target: { value: "our-team" } });
    expect(onSlugChange).toHaveBeenCalledWith("our-team");

    view.rerender(
      <PageAddressControl
        family="standard"
        slug="team"
        slugId="field-slug"
        slugName="slug"
        parentPage={null}
        pages={SAMPLE_PAGES}
        subjectId="p-team"
        livePath="/about/team"
        plannedPath="/team"
        modified={false}
        onSlugChange={onSlugChange}
        onParentChange={onParentChange}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Parent page Top level" }),
    ).toBeTruthy();
  });

  it("keeps worker pages at top level and surfaces slug and parent errors", () => {
    render(
      <PageAddressControl
        family="missionary"
        slug="jane-doe"
        slugId="field-slug"
        slugName="slug"
        parentPage={null}
        pages={SAMPLE_PAGES}
        subjectId="p-worker"
        slugError="The address for “Jane Doe” is reserved. Choose another address."
        onSlugChange={vi.fn<(value: string) => void>()}
        onParentChange={vi.fn<(value: string | null) => void>()}
      />,
    );

    expect(screen.queryByText("Parent page")).toBeNull();
    expect(screen.getByText("This page stays at the top level.")).toBeTruthy();
    expect(
      screen.getByText(
        "The address for “Jane Doe” is reserved. Choose another address.",
      ),
    ).toBeTruthy();
  });

  it("surfaces parentPage errors on the parent field", () => {
    render(
      <PageAddressControl
        family="standard"
        slug="team"
        slugId="field-slug"
        slugName="slug"
        parentPage="p-about"
        pages={SAMPLE_PAGES}
        subjectId="p-team"
        parentError="Choose an ordinary page on this website above “Team”, or move it to the top level."
        onSlugChange={vi.fn<(value: string) => void>()}
        onParentChange={vi.fn<(value: string | null) => void>()}
      />,
    );

    expect(
      screen.getByText(
        "Choose an ordinary page on this website above “Team”, or move it to the top level.",
      ),
    ).toBeTruthy();
  });

  it("places the single address control in the Inspector on desktop and inline under Title at narrow widths", () => {
    let matchesDesktop = true;
    const listeners = new Set<() => void>();

    vi.stubGlobal("matchMedia", () => ({
      get matches() {
        return matchesDesktop;
      },
      addEventListener: (_event: string, listener: () => void) => {
        listeners.add(listener);
      },
      removeEventListener: (_event: string, listener: () => void) => {
        listeners.delete(listener);
      },
    }));

    function PlacementHarness({ inspectorOpen }: { inspectorOpen: boolean }) {
      const [target, setTarget] = useState<HTMLDivElement | null>(null);

      return (
        <PageAddressInspectorTarget value={target}>
          <div data-testid="inline-slot">
            <PageAddressSlot
              renderControl={(inInspector) => (
                <PageAddressControl
                  className={inInspector ? "mb-0" : undefined}
                  family="standard"
                  slug="team"
                  slugId="field-slug"
                  slugName="slug"
                  parentPage="p-about"
                  pages={SAMPLE_PAGES}
                  subjectId="p-team"
                  onSlugChange={vi.fn<(value: string) => void>()}
                  onParentChange={vi.fn<(value: string | null) => void>()}
                />
              )}
            />
          </div>
          {inspectorOpen ? (
            <aside aria-label="Inspector">
              <div ref={setTarget} />
            </aside>
          ) : null}
        </PageAddressInspectorTarget>
      );
    }

    try {
      const view = render(<PlacementHarness inspectorOpen />);
      const inlineSlot = screen.getByTestId("inline-slot");

      const inspector = screen.getByRole("complementary", {
        name: "Inspector",
      });

      expect(screen.getAllByLabelText("Address part")).toHaveLength(1);
      expect(within(inspector).getByLabelText("Address part")).toBeTruthy();
      expect(within(inlineSlot).queryByLabelText("Address part")).toBeNull();

      act(() => {
        matchesDesktop = false;

        for (const listener of listeners) {
          listener();
        }
      });

      expect(screen.getAllByLabelText("Address part")).toHaveLength(1);
      expect(within(inlineSlot).getByLabelText("Address part")).toBeTruthy();
      expect(within(inspector).queryByLabelText("Address part")).toBeNull();

      act(() => {
        matchesDesktop = true;

        for (const listener of listeners) {
          listener();
        }
      });

      expect(within(inspector).getByLabelText("Address part")).toBeTruthy();

      view.rerender(<PlacementHarness inspectorOpen={false} />);
      expect(screen.getAllByLabelText("Address part")).toHaveLength(1);
      expect(within(inlineSlot).getByLabelText("Address part")).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
