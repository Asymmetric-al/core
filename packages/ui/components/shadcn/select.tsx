"use client";

import { Select as SelectPrimitive } from "@base-ui/react/select";
import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import * as React from "react";

import { cn } from "@asym/ui/lib/utils";

import { mergeBaseUIClassName } from "../../lib/base-ui";
import { isCallable } from "../../lib/guards";

// Lets the listbox find the trigger that names it.
const SelectTriggerContext = React.createContext<{
  wrapLabels: boolean;
  register: (element: HTMLElement | null) => void;
  read: () => HTMLElement | null;
} | null>(null);

function Select<Value, Multiple extends boolean | undefined = false>({
  wrapLabels = false,
  ...props
}: SelectPrimitive.Root.Props<Value, Multiple> & { wrapLabels?: boolean }) {
  const trigger = React.useRef<HTMLElement | null>(null);

  const context = React.useMemo(
    () => ({
      wrapLabels,
      register(element: HTMLElement | null) {
        trigger.current = element;
      },
      read: () => trigger.current,
    }),
    [wrapLabels],
  );

  return (
    <SelectTriggerContext value={context}>
      <SelectPrimitive.Root data-slot="select" {...props} />
    </SelectTriggerContext>
  );
}

function SelectGroup({ ...props }: SelectPrimitive.Group.Props) {
  return <SelectPrimitive.Group data-slot="select-group" {...props} />;
}

function SelectValue({ ...props }: SelectPrimitive.Value.Props) {
  return <SelectPrimitive.Value data-slot="select-value" {...props} />;
}

function SelectTrigger({
  className,
  size = "default",
  children,
  ref,
  ...props
}: SelectPrimitive.Trigger.Props & {
  size?: "sm" | "default";
}) {
  const trigger = React.use(SelectTriggerContext);

  return (
    <SelectPrimitive.Trigger
      ref={(element) => {
        trigger?.register(element);

        if (ref && !isCallable(ref)) {
          ref.current = element;
        }

        return isCallable(ref) ? ref(element) : undefined;
      }}
      data-slot="select-trigger"
      data-size={size}
      className={mergeBaseUIClassName(
        cn(
          "flex w-fit items-center justify-between gap-2 rounded-md border border-input bg-transparent px-3 py-2 text-sm whitespace-nowrap shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 data-[placeholder]:text-muted-foreground data-[size=default]:h-9 data-[size=sm]:h-8 *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-2 dark:bg-input/30 dark:hover:bg-input/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
          trigger?.wrapLabels &&
            "min-w-0 text-left whitespace-normal data-[size=default]:h-auto data-[size=sm]:h-auto *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:line-clamp-none *:data-[slot=select-value]:wrap-anywhere",
        ),
        className,
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon
        render={<ChevronDownIcon className="size-4 opacity-50" />}
      />
    </SelectPrimitive.Trigger>
  );
}

// Base UI names the trigger but not the listbox it opens. Name the listbox
// the way its trigger is named, unless the caller named it.
function nameListboxAfterTrigger(
  list: HTMLElement | null,
  trigger: HTMLElement | null | undefined,
) {
  if (
    !list ||
    !trigger ||
    list.hasAttribute("aria-label") ||
    list.hasAttribute("aria-labelledby")
  ) {
    return;
  }

  const label = trigger.getAttribute("aria-label");
  const labelledBy = trigger.getAttribute("aria-labelledby") || trigger.id;

  if (label) {
    list.setAttribute("aria-label", label);
  } else if (labelledBy) {
    list.setAttribute("aria-labelledby", labelledBy);
  }
}

function SelectScrollUpButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollUpArrow>) {
  return (
    <SelectPrimitive.ScrollUpArrow
      data-slot="select-scroll-up-button"
      className={mergeBaseUIClassName(
        "top-0 z-10 flex w-full cursor-default items-center justify-center bg-popover py-1",
        className,
      )}
      {...props}
    >
      <ChevronUpIcon className="size-4" />
    </SelectPrimitive.ScrollUpArrow>
  );
}

function SelectScrollDownButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollDownArrow>) {
  return (
    <SelectPrimitive.ScrollDownArrow
      data-slot="select-scroll-down-button"
      className={mergeBaseUIClassName(
        "bottom-0 z-10 flex w-full cursor-default items-center justify-center bg-popover py-1",
        className,
      )}
      {...props}
    >
      <ChevronDownIcon className="size-4" />
    </SelectPrimitive.ScrollDownArrow>
  );
}

function SelectContent({
  className,
  children,
  side = "bottom",
  sideOffset = 4,
  align = "center",
  alignOffset = 0,
  alignItemWithTrigger = false,
  ...props
}: SelectPrimitive.Popup.Props &
  Pick<
    SelectPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset" | "alignItemWithTrigger"
  >) {
  const trigger = React.use(SelectTriggerContext);

  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        alignItemWithTrigger={alignItemWithTrigger}
        className="isolate z-50"
      >
        <SelectPrimitive.Popup
          data-slot="select-content"
          className={mergeBaseUIClassName(
            cn(
              "relative z-50 max-h-(--available-height) min-w-[8rem] origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-md border bg-popover text-popover-foreground shadow-md data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-closed:animate-out data-open:fade-in-0 data-closed:fade-out-0 data-open:zoom-in-95 data-closed:zoom-out-95 duration-[var(--duration-standard)]",
              !alignItemWithTrigger && "min-w-(--anchor-width)",
              trigger?.wrapLabels && "max-w-(--available-width) wrap-anywhere",
            ),
            className,
          )}
          {...props}
        >
          <SelectScrollUpButton />
          <SelectPrimitive.List
            ref={(list) => nameListboxAfterTrigger(list, trigger?.read())}
            className="scroll-my-1 p-1"
          >
            {children}
          </SelectPrimitive.List>
          <SelectScrollDownButton />
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  );
}

function SelectLabel({
  className,
  ...props
}: SelectPrimitive.GroupLabel.Props) {
  return (
    <SelectPrimitive.GroupLabel
      data-slot="select-label"
      className={mergeBaseUIClassName(
        "px-2 py-1.5 text-xs text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

function SelectControlLabel({
  className,
  ...props
}: SelectPrimitive.Label.Props) {
  return (
    <SelectPrimitive.Label
      data-slot="select-control-label"
      className={mergeBaseUIClassName(
        "text-sm font-medium leading-none",
        className,
      )}
      {...props}
    />
  );
}

function SelectItem({
  className,
  children,
  ...props
}: SelectPrimitive.Item.Props) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={mergeBaseUIClassName(
        "relative flex w-full cursor-default items-center gap-2 rounded-sm py-1.5 pr-8 pl-2 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground *:[span]:last:flex *:[span]:last:items-center *:[span]:last:gap-2",
        className,
      )}
      {...props}
    >
      <span
        data-slot="select-item-indicator"
        className="absolute right-2 flex size-3.5 items-center justify-center"
      >
        <SelectPrimitive.ItemIndicator>
          <CheckIcon className="size-4" />
        </SelectPrimitive.ItemIndicator>
      </span>
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  );
}

function SelectSeparator({
  className,
  ...props
}: SelectPrimitive.Separator.Props) {
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={mergeBaseUIClassName(
        "pointer-events-none -mx-1 my-1 h-px bg-border",
        className,
      )}
      {...props}
    />
  );
}

export {
  Select,
  SelectContent,
  SelectControlLabel,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
};
