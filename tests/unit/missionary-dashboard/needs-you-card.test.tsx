// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { TaskCounts } from "../../../packages/database/missionary-tasks";
import { NeedsYouCard } from "../../../packages/missionary/components/home/home-cards";

afterEach(cleanup);

const item = (n: number) => ({
  id: `follow-requests-${n}`,
  kind: "follow-requests" as const,
  tone: "info" as const,
  title: `Item ${n}`,
  href: "/feed",
  action: "Review",
});

const countsWith = (by_status: Partial<TaskCounts["by_status"]>) => ({
  by_status: {
    not_started: 0,
    in_progress: 0,
    waiting: 0,
    completed: 0,
    deferred: 0,
    ...by_status,
  },
  overdue: 0,
  due_today: 0,
  oldest_overdue: null,
});

const region = () => screen.getByRole("region", { name: "Needs you" });

describe("Open tasks on Home (AL-2334, B4)", () => {
  it("counts the open tasks and links to them, without the finished and deferred ones", () => {
    render(
      <NeedsYouCard
        items={[]}
        tasks={countsWith({
          not_started: 100,
          in_progress: 20,
          waiting: 3,
          completed: 9,
          deferred: 4,
        })}
      />,
    );
    expect(
      screen.getByRole("link", { name: "123 open tasks" }).getAttribute("href"),
    ).toBe("/tasks");
    expect(region().textContent).not.toContain("all caught up");
    expect(region().textContent).not.toContain("Nothing is waiting");
  });

  it("writes one open task in the singular, beside the overdue item", () => {
    render(
      <NeedsYouCard items={[item(1)]} tasks={countsWith({ waiting: 1 })} />,
    );
    expect(screen.getByRole("link", { name: "1 open task" })).toBeTruthy();
    expect(screen.getByText("Item 1")).toBeTruthy();
  });

  it("tells loading, a failed read, no access and zero apart", () => {
    const states = [
      "loading",
      "unavailable",
      "not_allowed",
      "not_set_up",
      countsWith({ completed: 2 }),
    ] as const;

    const texts = states.map((tasks) => {
      render(<NeedsYouCard items={[item(1)]} tasks={tasks} />);
      const text = region().textContent;
      cleanup();

      return text;
    });

    expect(new Set(texts).size).toBe(states.length);
    expect(texts[0]).toContain("Counting your open tasks…");
    expect(texts[1]).toContain("We couldn’t count your open tasks.");
    expect(texts[2]).toContain(
      "You don’t have access to tasks in this organization.",
    );
    expect(texts[4]).toContain("No open tasks");
    expect(texts.slice(0, 4).join(" ")).not.toContain("No open tasks");
  });
});

describe("Needs you", () => {
  it("shows the three most urgent items and reveals the rest on request", () => {
    render(
      <NeedsYouCard items={[1, 2, 3, 4, 5].map(item)} tasks={countsWith({})} />,
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    const toggle = screen.getByRole("button", { name: "Show 2 more" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    expect(
      screen
        .getByRole("button", { name: "Show less" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("names each partner link for its partner, starting with the visible action", () => {
    render(
      <NeedsYouCard
        tasks={countsWith({})}
        items={[
          {
            id: "thank-grace",
            kind: "thank",
            tone: "info",
            title: "Thank Grace Community Church for $100.00",
            href: "/donors?partner=grace",
            action: "View partner",
            partnerName: "Grace Community Church",
          },
          {
            id: "thank-taylor",
            kind: "thank",
            tone: "info",
            title: "Thank Taylor Nguyen for $50.00",
            href: "/donors?partner=taylor",
            action: "View partner",
            partnerName: "Taylor Nguyen",
          },
          item(1),
        ]}
      />,
    );

    const grace = screen.getByRole("link", {
      name: "View partner: Grace Community Church",
    });

    const taylor = screen.getByRole("link", {
      name: "View partner: Taylor Nguyen",
    });

    expect(grace.textContent).toBe("View partner");
    expect(grace.getAttribute("href")).toBe("/donors?partner=grace");
    expect(taylor.getAttribute("href")).toBe("/donors?partner=taylor");
    // Items without a partner keep their visible action as the name.
    expect(screen.getByRole("link", { name: "Review" })).toBeTruthy();
  });

  it("says when nothing is waiting", () => {
    render(<NeedsYouCard items={[]} tasks={countsWith({})} />);
    expect(screen.getByText("You’re all caught up.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says follow requests are still being checked instead of claiming nothing is waiting", () => {
    render(
      <NeedsYouCard items={[]} tasks={countsWith({})} checkingFollowRequests />,
    );
    expect(screen.getByText("Checking follow requests…")).toBeTruthy();
    expect(screen.queryByText("You’re all caught up.")).toBeNull();
    expect(
      screen.queryByText("Nothing is waiting on you right now."),
    ).toBeNull();
  });

  it("keeps items already found visible while follow requests are checked", () => {
    render(
      <NeedsYouCard
        items={[item(1)]}
        tasks={countsWith({})}
        checkingFollowRequests
      />,
    );
    expect(screen.getByRole("link", { name: "Review" })).toBeTruthy();
    expect(screen.queryByText("Checking follow requests…")).toBeNull();
  });

  it("keeps already-loaded open task counts visible while follow requests are checked", () => {
    render(
      <NeedsYouCard
        items={[]}
        tasks={countsWith({ in_progress: 1 })}
        checkingFollowRequests
      />,
    );
    expect(screen.getByText("Checking follow requests…")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "1 open task" }).getAttribute("href"),
    ).toBe("/tasks");
    expect(screen.queryByText("You’re all caught up.")).toBeNull();
  });
});
