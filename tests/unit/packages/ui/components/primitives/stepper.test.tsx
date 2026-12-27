// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Stepper } from "../../../../../../packages/ui/components/primitives/stepper";
import type { StepperStep } from "../../../../../../packages/ui/components/primitives/stepper";
import type { ComponentProps } from "react";

afterEach(cleanup);

function PlainLink({ children, ...props }: ComponentProps<"a">) {
  return <a {...props}>{children}</a>;
}

const STEPS: StepperStep[] = [
  { key: "address", title: "Address", state: "complete", stateText: "Done" },
  {
    key: "parcel",
    title: "Parcel",
    state: "attention",
    stateText: "Needs a look",
  },
  { key: "label", title: "Label", state: "open", stateText: "In progress" },
  {
    key: "collect",
    title: "Collection",
    state: "unavailable",
    stateText: "Not open yet",
    reason: "Finish Label first.",
  },
];

const step = (name: string) =>
  screen.getByRole("button", { name: new RegExp(`^${name}\\b`) });

const tabStops = () =>
  screen
    .getAllByRole("button")
    .filter((button) => button.tabIndex === 0)
    .map((button) => button.textContent);

function Journey({ start = "label" }: { start?: string }) {
  const [current, setCurrent] = useState(start);

  return (
    <Stepper
      aria-label="Send a parcel"
      steps={STEPS}
      value={current}
      onStepSelect={setCurrent}
    />
  );
}

describe("Stepper", () => {
  it("is a named list of steps that marks only the current one for assistive technology", () => {
    render(<Journey />);

    expect(
      screen.getByRole("navigation", { name: "Send a parcel" }),
    ).not.toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    expect(step("Label").getAttribute("aria-current")).toBe("step");
    expect(document.querySelectorAll("[aria-current]")).toHaveLength(1);
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it("states each step's state in the caller's words, inside the step's name", () => {
    render(<Journey />);

    expect(
      screen
        .getAllByRole("button")
        .map((button) => button.textContent?.replaceAll(/\s+/g, " ").trim()),
    ).toEqual([
      "Address Done",
      "Parcel Needs a look",
      "Label In progress",
      "Collection Not open yet",
    ]);
  });

  it("returns to an earlier step and leaves the later visited steps open", () => {
    render(<Journey />);

    fireEvent.click(step("Address"));
    expect(step("Address").getAttribute("aria-current")).toBe("step");
    expect(step("Label").hasAttribute("aria-disabled")).toBe(false);

    fireEvent.click(step("Label"));
    expect(step("Label").getAttribute("aria-current")).toBe("step");
  });

  it("is one Tab stop, on the current step, and moves with arrows, Home and End", () => {
    render(<Journey />);
    expect(tabStops()).toEqual([step("Label").textContent]);

    step("Label").focus();

    for (const [key, name] of [
      ["ArrowLeft", "Parcel"],
      ["ArrowUp", "Address"],
      ["ArrowUp", "Collection"],
      ["ArrowRight", "Address"],
      ["ArrowDown", "Parcel"],
      ["End", "Collection"],
      ["Home", "Address"],
    ] as const) {
      const from = document.activeElement;
      expect(from).not.toBeNull();
      fireEvent.keyDown(from ?? document.body, { key });
      expect(document.activeElement, key).toBe(step(name));
      expect(tabStops(), key).toEqual([step(name).textContent]);
    }

    expect(step("Label").getAttribute("aria-current")).toBe("step");
  });

  it("leaves arrow keys with a modifier to the browser", () => {
    render(<Journey />);
    step("Label").focus();

    expect(
      fireEvent.keyDown(step("Label"), { key: "ArrowLeft", altKey: true }),
    ).toBe(true);
    expect(document.activeElement).toBe(step("Label"));
  });

  it("does nothing on a step that is not open, and shows why beside it", () => {
    const onStepSelect = vi.fn<(key: string) => void>();
    render(
      <Stepper
        aria-label="Send a parcel"
        steps={STEPS}
        value="label"
        onStepSelect={onStepSelect}
      />,
    );

    const closed = step("Collection");
    const reason = screen.getByText("Finish Label first.");
    expect(closed.getAttribute("aria-disabled")).toBe("true");
    expect(closed.hasAttribute("disabled")).toBe(false);
    expect(closed.getAttribute("aria-describedby")).toBe(reason.id);

    fireEvent.click(closed);
    expect(onStepSelect).not.toHaveBeenCalled();
  });

  it("keeps a Tab stop when a step is added or the focused one is taken away", () => {
    const view = render(
      <Stepper aria-label="Send a parcel" steps={STEPS} value="label" />,
    );

    step("Parcel").focus();
    view.rerender(
      <Stepper
        aria-label="Send a parcel"
        steps={STEPS.filter(({ key }) => key !== "parcel")}
        value="label"
      />,
    );
    expect(tabStops()).toEqual([step("Label").textContent]);

    view.rerender(
      <Stepper aria-label="Send a parcel" steps={STEPS} value="gone" />,
    );
    expect(tabStops()).toHaveLength(1);
  });

  it("lets a page make an open step a link, never one that is not open", () => {
    render(
      <Stepper
        aria-label="Send a parcel"
        steps={STEPS.map((entry) =>
          entry.state === "unavailable"
            ? entry
            : { ...entry, render: <PlainLink href={`#${entry.key}`} /> },
        )}
        value="label"
      />,
    );

    const links = screen.getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "#address",
      "#parcel",
      "#label",
    ]);
    expect(links[2]?.getAttribute("aria-current")).toBe("step");
    expect(links[2]?.hasAttribute("type")).toBe(false);
    expect(links[0]?.textContent).toContain("Done");
    expect(step("Collection").tagName).toBe("BUTTON");
  });

  it("gives two lists on one page their own ids", () => {
    render(
      <>
        <Journey />
        <Journey />
      </>,
    );

    const ids = [...document.querySelectorAll("[id]")].map(({ id }) => id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("renders its Tab stop and current step on the server", () => {
    const html = renderToString(<Journey />);
    expect(html.match(/tabindex="0"/gi)).toHaveLength(1);
    expect(html).toContain('aria-current="step"');
  });
});
