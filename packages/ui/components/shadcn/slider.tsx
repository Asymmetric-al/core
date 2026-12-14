"use client";

import { Slider as SliderPrimitive } from "@base-ui/react/slider";
import * as React from "react";

import { cn } from "@asym/ui/lib/utils";

import { mergeBaseUIClassName } from "../../lib/base-ui";
import { isCallable, isNumeric } from "../../lib/guards";

function Slider({
  className,
  defaultValue,
  value,
  min = 0,
  max = 100,
  thumbProps,
  ...props
}: SliderPrimitive.Root.Props & {
  thumbProps?:
    | Omit<SliderPrimitive.Thumb.Props, "index">
    | ((index: number) => Omit<SliderPrimitive.Thumb.Props, "index">);
}) {
  const _values = React.useMemo(() => {
    const currentValue = value ?? defaultValue ?? min;

    return isNumeric(currentValue) ? [currentValue] : currentValue;
  }, [value, defaultValue, min]);

  return (
    <SliderPrimitive.Root
      data-slot="slider"
      defaultValue={defaultValue}
      value={value}
      min={min}
      max={max}
      className={mergeBaseUIClassName(
        "data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full",
        className,
      )}
      {...props}
    >
      <SliderPrimitive.Control className="relative flex w-full touch-none items-center select-none data-[disabled]:opacity-50 data-[orientation=vertical]:h-full data-[orientation=vertical]:min-h-44 data-[orientation=vertical]:w-auto data-[orientation=vertical]:flex-col">
        <SliderPrimitive.Track
          data-slot="slider-track"
          className={cn(
            "bg-muted relative grow overflow-hidden rounded-full data-[orientation=horizontal]:h-1.5 data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-1.5",
          )}
        >
          <SliderPrimitive.Indicator
            data-slot="slider-range"
            className={cn(
              "bg-primary absolute data-[orientation=horizontal]:h-full data-[orientation=vertical]:w-full",
            )}
          />
        </SliderPrimitive.Track>
        {Array.from({ length: _values.length }, (_, index) => {
          const { className: thumbClassName, ...resolvedThumbProps } =
            (isCallable(thumbProps) ? thumbProps(index) : thumbProps) ?? {};

          return (
            <SliderPrimitive.Thumb
              data-slot="slider-thumb"
              key={index}
              index={index}
              className={mergeBaseUIClassName(
                "border-primary ring-ring/50 block size-4 shrink-0 rounded-full border bg-background shadow-sm transition-[color,box-shadow] hover:ring-4 focus-visible:ring-4 focus-visible:outline-hidden disabled:pointer-events-none disabled:opacity-50 dark:bg-input",
                thumbClassName,
              )}
              {...resolvedThumbProps}
            />
          );
        })}
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  );
}

export { Slider };
