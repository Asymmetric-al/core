// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { createRef, useLayoutEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DataGridSelectionBar } from "../../../../packages/ui/components/data-grid-panel/data-grid-selection-bar";
import { ImageUpload } from "../../../../packages/ui/components/primitives/image-upload";
import {
  MetricCard,
  MetricGrid,
} from "../../../../packages/ui/components/primitives/metric-card";
import { useShortcut } from "../../../../packages/ui/components/primitives/shortcut";
import { Button } from "../../../../packages/ui/components/shadcn/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "../../../../packages/ui/components/shadcn/input-group";
import {
  RetainedDraftProvider,
  useRetainedDraft,
} from "../../../../packages/ui/hooks/retained-draft";
import { flattenReactNodes } from "../../../../packages/ui/lib/react-node";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Wave 3 packages/ui behavior preservation", () => {
  describe("flattenReactNodes, MetricGrid, and DataGridSelectionBar", () => {
    it("flattens nested iterables, skips null/undefined/booleans, and keeps 0, empty string, and fragments", () => {
      const items = flattenReactNodes([
        null,
        undefined,
        false,
        true,
        0,
        "",
        "alpha",
        [
          <span key="one">One</span>,
          new Set([<span key="two">Two</span>, null]),
        ],
        <>
          <span>Inside fragment A</span>
          <span>Inside fragment B</span>
        </>,
      ]);

      expect(items).toHaveLength(6);
      expect(items[0]?.node).toBe(0);
      expect(items[1]?.node).toBe("");
      expect(items[2]?.node).toBe("alpha");
      expect(new Set(items.map((item) => item.key)).size).toBe(6);
    });

    it("computes MetricGrid data-count and column classes accurately with nested and conditional cards", () => {
      const showOptional = false;

      render(
        <MetricGrid label="Support metrics">
          <MetricCard label="Open" value="4" />
          {showOptional ? <MetricCard label="Hidden" value="0" /> : null}
          {[
            <MetricCard key="due" label="Due" value="2" />,
            <MetricCard key="done" label="Done" value="9" />,
          ]}
        </MetricGrid>,
      );

      const region = screen.getByRole("region", { name: "Support metrics" });
      expect(region.getAttribute("data-count")).toBe("3");
      expect(region.className).toContain("sm:grid-cols-3");
    });

    it("partitions Button actions into the toolbar and keeps non-Button controls outside without key warnings", () => {
      const consoleError = vi
        .spyOn(console, "error")
        .mockReturnValue(undefined);

      const onClear = vi.fn<() => void>();
      const onArchive = vi.fn<() => void>();
      const includeExtra = false;

      render(
        <DataGridSelectionBar count={2} noun="record" onClear={onClear}>
          <span data-testid="outside-note">Bulk note</span>
          {includeExtra ? <Button>Ignored</Button> : null}
          {[
            <Button key="archive" size="sm" onClick={onArchive}>
              Archive
            </Button>,
            <Button key="locked" size="sm" disabled focusableWhenDisabled>
              Locked
            </Button>,
          ]}
        </DataGridSelectionBar>,
      );

      const toolbar = screen.getByRole("toolbar", {
        name: "Selected record actions",
      });

      expect(
        screen.getByTestId("outside-note").closest('[role="toolbar"]'),
      ).toBeNull();
      expect(
        within(toolbar).getByRole("button", { name: "Archive" }),
      ).toBeTruthy();

      const locked = within(toolbar).getByRole("button", { name: "Locked" });
      expect(locked.getAttribute("aria-disabled")).toBe("true");

      fireEvent.click(within(toolbar).getByRole("button", { name: "Archive" }));
      expect(onArchive).toHaveBeenCalledOnce();

      fireEvent.click(
        within(toolbar).getByRole("button", { name: "Clear selection" }),
      );
      expect(onClear).toHaveBeenCalledOnce();
      expect(consoleError).not.toHaveBeenCalled();
    });
  });

  describe("ImageUpload custom trigger without cloneElement", () => {
    it("supports Base UI Button triggers with ref, functional className, disabled merging, and cancellation", () => {
      const pickerClick = vi
        .spyOn(HTMLInputElement.prototype, "click")
        .mockReturnValue(undefined);

      const ref = createRef<HTMLButtonElement>();
      const consumerClick = vi.fn<() => void>();

      const { rerender } = render(
        <ImageUpload onChange={() => undefined}>
          <Button
            ref={ref}
            type="submit"
            onClick={consumerClick}
            className={(state) =>
              state.disabled ? "state-disabled" : "state-ready"
            }
          >
            Upload avatar
          </Button>
        </ImageUpload>,
      );

      const button = screen.getByRole("button", { name: "Upload avatar" });
      expect(ref.current).toBe(button);
      expect(button.getAttribute("type")).toBe("submit");
      expect(button.classList.contains("state-ready")).toBe(true);
      expect(button.classList.contains("cursor-pointer")).toBe(true);

      fireEvent.click(button);
      expect(consumerClick).toHaveBeenCalledOnce();
      expect(pickerClick).toHaveBeenCalledOnce();

      pickerClick.mockClear();

      rerender(
        <ImageUpload onChange={() => undefined} disabled>
          <Button
            ref={ref}
            className={(state) =>
              state.disabled ? "state-disabled" : "state-ready"
            }
          >
            Upload avatar
          </Button>
        </ImageUpload>,
      );

      const disabledButton = screen.getByRole("button", {
        name: "Upload avatar",
      });

      expect(disabledButton.hasAttribute("disabled")).toBe(true);
      expect(disabledButton.classList.contains("state-disabled")).toBe(true);
      fireEvent.click(disabledButton);
      expect(pickerClick).not.toHaveBeenCalled();
    });

    it("supports native button triggers with explicit type preservation and defaultPrevented cancellation", () => {
      const pickerClick = vi
        .spyOn(HTMLInputElement.prototype, "click")
        .mockReturnValue(undefined);

      const ref = createRef<HTMLButtonElement>();

      const { rerender } = render(
        <ImageUpload onChange={() => undefined}>
          <button ref={ref} type="reset" className="native-trigger">
            Pick photo
          </button>
        </ImageUpload>,
      );

      const button = screen.getByRole("button", { name: "Pick photo" });
      expect(ref.current).toBe(button);
      expect(button.getAttribute("type")).toBe("reset");
      expect(button.classList.contains("native-trigger")).toBe(true);

      fireEvent.click(button);
      expect(pickerClick).toHaveBeenCalledOnce();

      pickerClick.mockClear();

      rerender(
        <ImageUpload onChange={() => undefined}>
          <button
            type="button"
            onClick={(event) => {
              event.preventDefault();
            }}
          >
            Cancel photo
          </button>
        </ImageUpload>,
      );

      fireEvent.click(screen.getByRole("button", { name: "Cancel photo" }));
      expect(pickerClick).not.toHaveBeenCalled();
    });

    it("supports non-button element triggers via keyboard and click while forwarding refs", () => {
      const pickerClick = vi
        .spyOn(HTMLInputElement.prototype, "click")
        .mockReturnValue(undefined);

      const ref = createRef<HTMLDivElement>();

      const { rerender } = render(
        <ImageUpload onChange={() => undefined} triggerAriaLabel="Choose cover">
          <div ref={ref} className="drop-card">
            Cover area
          </div>
        </ImageUpload>,
      );

      const trigger = screen.getByRole("button", { name: "Choose cover" });
      expect(ref.current).toBe(trigger);
      expect(trigger.getAttribute("tabindex")).toBe("0");
      expect(trigger.classList.contains("drop-card")).toBe(true);

      fireEvent.keyDown(trigger, { key: "Escape" });
      expect(pickerClick).not.toHaveBeenCalled();

      fireEvent.keyDown(trigger, { key: "Enter" });
      fireEvent.keyDown(trigger, { key: " " });
      fireEvent.click(trigger);
      expect(pickerClick).toHaveBeenCalledTimes(3);

      pickerClick.mockClear();

      rerender(
        <ImageUpload
          onChange={() => undefined}
          disabled
          triggerAriaLabel="Choose cover"
        >
          <div ref={ref} className="drop-card">
            Cover area
          </div>
        </ImageUpload>,
      );

      const disabledTrigger = screen.getByRole("button", {
        name: "Choose cover",
      });

      expect(disabledTrigger.getAttribute("tabindex")).toBe("-1");
      expect(disabledTrigger.getAttribute("aria-disabled")).toBe("true");
      fireEvent.keyDown(disabledTrigger, { key: "Enter" });
      fireEvent.click(disabledTrigger);
      expect(pickerClick).not.toHaveBeenCalled();
    });
  });

  describe("useShortcut held-key re-registration", () => {
    function ShortcutNode({
      keys,
      onRun,
      allowInInput,
      description,
    }: {
      keys: string;
      onRun: () => void;
      allowInInput?: boolean;
      description?: string;
    }) {
      useShortcut(keys, onRun, {
        repeat: true,
        allowInInput,
        description,
      });

      return null;
    }

    it("updates held-repeat priority when allowInInput changes", () => {
      const first = vi.fn<() => void>();
      const second = vi.fn<() => void>();

      function Harness({ allowFirst }: { allowFirst: boolean }) {
        return (
          <>
            <ShortcutNode
              keys="mod+m"
              onRun={first}
              allowInInput={allowFirst}
            />
            <ShortcutNode keys="mod+m" onRun={second} allowInInput={false} />
            <button type="button">Target</button>
          </>
        );
      }

      const view = render(<Harness allowFirst={false} />);
      view.rerender(<Harness allowFirst />);

      const button = screen.getByRole("button", { name: "Target" });
      button.focus();

      fireEvent.keyDown(button, { key: "m", ctrlKey: true });
      fireEvent.keyDown(button, { key: "m", ctrlKey: true, repeat: true });

      expect(first).toHaveBeenCalledTimes(2);
      expect(second).not.toHaveBeenCalled();
    });
  });

  describe("InputGroupAddon click delegation and ref forwarding", () => {
    it("focuses sibling input on addon click, ignores addon button clicks, and forwards refs", () => {
      const addonObjectRef = createRef<HTMLDivElement>();
      const buttonClick = vi.fn<() => void>();

      render(
        <InputGroup>
          <InputGroupAddon ref={addonObjectRef}>
            <span>Search</span>
          </InputGroupAddon>
          <InputGroupInput aria-label="Search query" />
          <InputGroupAddon align="inline-end">
            <InputGroupButton onClick={buttonClick}>Clear</InputGroupButton>
          </InputGroupAddon>
        </InputGroup>,
      );

      const input = screen.getByRole("textbox", { name: "Search query" });
      expect(addonObjectRef.current).toBeInstanceOf(HTMLDivElement);

      fireEvent.click(screen.getByText("Search"));
      expect(document.activeElement).toBe(input);

      const clearButton = screen.getByRole("button", { name: "Clear" });
      clearButton.focus();
      fireEvent.click(clearButton);
      expect(buttonClick).toHaveBeenCalledOnce();
      expect(document.activeElement).toBe(clearButton);
    });

    it("lets a custom onClick override default input focus behavior and invokes callback ref cleanup", () => {
      const customClick = vi.fn<() => void>();
      const cleanupRef = vi.fn<() => void>();
      let seenNode: HTMLDivElement | null = null;

      const { unmount } = render(
        <InputGroup>
          <InputGroupAddon
            ref={(node) => {
              seenNode = node;

              return cleanupRef;
            }}
            onClick={customClick}
          >
            <span>Custom addon</span>
          </InputGroupAddon>
          <InputGroupInput aria-label="Amount" />
        </InputGroup>,
      );

      const input = screen.getByRole("textbox", { name: "Amount" });
      expect(seenNode).toBeInstanceOf(HTMLDivElement);

      fireEvent.click(screen.getByText("Custom addon"));
      expect(customClick).toHaveBeenCalledOnce();
      expect(document.activeElement).not.toBe(input);

      unmount();
      expect(cleanupRef).toHaveBeenCalledOnce();
    });
  });

  describe("useRetainedDraft update and save lifecycle", () => {
    it("updates, saves with rebase, and blocks writes when writable is false", () => {
      let current: ReturnType<
        typeof useRetainedDraft<{ body: string }>
      > | null = null;

      function Consumer() {
        const state = useRetainedDraft<{ body: string }>("wave3-note");
        useLayoutEffect(() => {
          current = state;
        }, [state]);

        return (
          <output data-testid="draft-body">{state.value?.body ?? ""}</output>
        );
      }

      const owner = {
        userId: "user-1",
        tenantId: "tenant-1",
        contextId: "ctx-1",
      };

      const { rerender } = render(
        <RetainedDraftProvider owner={owner} writable>
          <Consumer />
        </RetainedDraftProvider>,
      );

      act(() => {
        current?.update({ body: "first draft" });
      });

      expect(screen.getByTestId("draft-body").textContent).toBe("first draft");
      expect(current?.dirty).toBe(true);

      let savedHandle: ReturnType<NonNullable<typeof current>["beginSave"]> =
        null;

      act(() => {
        savedHandle = current?.beginSave() ?? null;
      });

      expect(savedHandle).not.toBeNull();

      act(() => {
        if (savedHandle) {
          current?.finishSave(
            savedHandle,
            true,
            (val) => ({ body: `${val.body} (saved)` }),
            { retain: true },
          );
        }
      });

      expect(screen.getByTestId("draft-body").textContent).toBe(
        "first draft (saved)",
      );
      expect(current?.dirty).toBe(false);

      rerender(
        <RetainedDraftProvider owner={owner} writable={false}>
          <Consumer />
        </RetainedDraftProvider>,
      );

      act(() => {
        current?.update({ body: "blocked write" });
      });

      expect(screen.getByTestId("draft-body").textContent).toBe(
        "first draft (saved)",
      );
    });
  });
});
