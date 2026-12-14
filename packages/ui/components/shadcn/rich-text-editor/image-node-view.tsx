"use client";

import { custodyImageSource } from "@asym/database/media-address";
import { NodeViewWrapper } from "@tiptap/react";
import type { NodeViewProps } from "@tiptap/react";
import { Trash } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import type { KeyboardEvent, MouseEvent, TouchEvent } from "react";

import { cn } from "@asym/ui/lib/utils";

import { isText } from "../../../lib/guards";
import { Button } from "../button";
import {
  IMAGE_RESIZE_MIN_PX,
  isImageWidthAttribute,
  normalizeImageWidth,
  resolveImageResizeAriaValues,
} from "./image-resize";

type ImageMeasurements = {
  width: string;
  image?: number | undefined;
  parent?: number | undefined;
};

function initialImageBounds({ width, image, parent }: ImageMeasurements) {
  const pixels = /^(\d+(?:\.\d+)?)px$/.exec(width);

  const currentWidthPx = pixels
    ? Number(pixels[1])
    : (image ?? IMAGE_RESIZE_MIN_PX);

  return resolveImageResizeAriaValues({
    currentWidthPx,
    maxWidthPx: parent ?? currentWidthPx,
  });
}

function imageBounds(
  previous: ReturnType<typeof initialImageBounds>,
  dimensions: ImageMeasurements,
) {
  const next = initialImageBounds(dimensions);

  return previous.now === next.now && previous.max === next.max
    ? previous
    : next;
}

export function ImageResizeHandle({
  side,
  ariaValues,
  onResizeKeyDown,
  onMouseDown,
  onTouchStart,
}: {
  side: "left" | "right";
  ariaValues: { min: number; max: number; now: number };
  onResizeKeyDown: (
    event: KeyboardEvent<HTMLDivElement>,
    side: "left" | "right",
  ) => void;
  onMouseDown: (event: MouseEvent<HTMLDivElement>) => void;
  onTouchStart: (event: TouchEvent<HTMLDivElement>) => void;
}) {
  const isLeft = side === "left";

  return (
    <div
      role="separator"
      aria-label={
        isLeft ? "Resize image from the left" : "Resize image from the right"
      }
      aria-orientation="vertical"
      aria-valuemin={ariaValues.min}
      aria-valuemax={ariaValues.max}
      aria-valuenow={ariaValues.now}
      tabIndex={0}
      onKeyDown={(event) => onResizeKeyDown(event, side)}
      className={cn(
        "absolute inset-y-0 z-20 flex w-6 cursor-col-resize items-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:[&>div]:opacity-100",
        isLeft ? "left-0 justify-start pl-1.5" : "right-0 justify-end pr-2",
      )}
      onMouseDown={onMouseDown}
      onTouchStart={onTouchStart}
    >
      <div className="h-16 w-2 rounded-full border-2 border-background/60 bg-foreground/60 opacity-0 transition-opacity group-hover:opacity-100" />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*    Extension - extends base Image with width attribute + custom NodeView   */
/* -------------------------------------------------------------------------- */

/* -------------------------------------------------------------------------- */
/*            NodeView - renders image with drag-to-resize handles            */
/* -------------------------------------------------------------------------- */

export function ResizableImageView({
  node,
  editor,
  selected,
  deleteNode,
  updateAttributes,
}: NodeViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [resizing, setResizing] = useState(false);

  const resizeState = useRef({
    side: "right",
    startX: 0,
    startWidth: 0,
  });

  function startResize(clientX: number, side: "left" | "right") {
    setResizing(true);
    resizeState.current = {
      side,
      startX: clientX,
      startWidth: imgRef.current?.offsetWidth ?? 0,
    };
  }

  /** Keyboard alternative to dragging: arrow keys nudge the width by 10px (50px with Shift). */
  function handleResizeKeyDown(
    event: React.KeyboardEvent<HTMLDivElement>,
    side: "left" | "right",
  ) {
    const grows =
      (side === "right" && event.key === "ArrowRight") ||
      (side === "left" && event.key === "ArrowLeft");

    const shrinks =
      (side === "right" && event.key === "ArrowLeft") ||
      (side === "left" && event.key === "ArrowRight");

    if (!grows && !shrinks) {
      return;
    }

    event.preventDefault();
    const step = (event.shiftKey ? 50 : 10) * (grows ? 1 : -1);

    const parentWidth =
      containerRef.current?.parentElement?.offsetWidth ?? Infinity;

    const startWidth = imgRef.current?.offsetWidth ?? 0;

    const newWidth = Math.max(
      IMAGE_RESIZE_MIN_PX,
      Math.min(startWidth + step, parentWidth),
    );

    updateAttributes({ width: `${newWidth}px` });
  }

  useEffect((): (() => void) | undefined => {
    if (!resizing) {
      return undefined;
    }

    const parentWidth =
      containerRef.current?.parentElement?.offsetWidth ?? Infinity;

    function onMove(clientX: number) {
      const { side, startX, startWidth } = resizeState.current;
      const dx = side === "right" ? clientX - startX : startX - clientX;

      const newWidth = Math.max(
        IMAGE_RESIZE_MIN_PX,
        Math.min(startWidth + dx, parentWidth),
      );

      updateAttributes({ width: `${newWidth}px` });
    }

    function handleMouseMove(e: globalThis.MouseEvent) {
      onMove(e.clientX);
    }

    function handleTouchMove(e: globalThis.TouchEvent) {
      if (e.touches[0]) {
        onMove(e.touches[0].clientX);
      }
    }

    function handleEnd() {
      setResizing(false);
    }

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleEnd);
    window.addEventListener("touchmove", handleTouchMove, { passive: true });
    window.addEventListener("touchend", handleEnd);

    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleEnd);
      window.removeEventListener("touchmove", handleTouchMove);
      window.removeEventListener("touchend", handleEnd);
    };
  }, [resizing, updateAttributes]);

  const isEditable = editor?.isEditable;
  const widthAttribute: unknown = node.attrs.width;
  const sourceAttribute: unknown = node.attrs.src;
  const altAttribute: unknown = node.attrs.alt;
  const titleAttribute: unknown = node.attrs.title;

  const currentWidth = normalizeImageWidth(
    isImageWidthAttribute(widthAttribute) ? widthAttribute : null,
  );

  const mounted = useRef(false);

  const [ariaValues, measure] = useReducer(
    imageBounds,
    { width: currentWidth },
    initialImageBounds,
  );

  useLayoutEffect(() => {
    if (!mounted.current) {
      mounted.current = true;

      return;
    }

    const measured = {
      width: currentWidth,
      image: imgRef.current?.offsetWidth,
      parent: containerRef.current?.parentElement?.offsetWidth,
    };

    measure(measured);
  });

  return (
    <NodeViewWrapper
      ref={containerRef}
      className={cn("image-resizable", selected && "image-selected")}
      style={{ width: currentWidth }}
      data-drag-handle
    >
      <div className="group relative inline-block">
        {/* Intentional raw img: TipTap needs a DOM ref for resize handles; uploads provide image URLs and base64 is disabled in extensions.ts. */}
        <img
          ref={imgRef}
          src={
            custodyImageSource(sourceAttribute) ??
            (isText(sourceAttribute) ? sourceAttribute : undefined)
          }
          alt={isText(altAttribute) ? altAttribute : ""}
          title={isText(titleAttribute) ? titleAttribute : undefined}
          className="rounded-lg w-full h-auto block"
          decoding="async"
          draggable={false}
          loading="lazy"
        />

        {isEditable && (
          <>
            <ImageResizeHandle
              side="left"
              ariaValues={ariaValues}
              onResizeKeyDown={handleResizeKeyDown}
              onMouseDown={(e) => {
                e.preventDefault();
                startResize(e.clientX, "left");
              }}
              onTouchStart={(e) => {
                e.preventDefault();

                if (e.touches[0]) {
                  startResize(e.touches[0].clientX, "left");
                }
              }}
            />

            <ImageResizeHandle
              side="right"
              ariaValues={ariaValues}
              onResizeKeyDown={handleResizeKeyDown}
              onMouseDown={(e) => {
                e.preventDefault();
                startResize(e.clientX, "right");
              }}
              onTouchStart={(e) => {
                e.preventDefault();

                if (e.touches[0]) {
                  startResize(e.touches[0].clientX, "right");
                }
              }}
            />

            <div className="absolute top-2 right-2 z-20">
              <Button
                variant="destructive"
                size="icon-sm"
                aria-label="Delete image"
                onClick={deleteNode}
              >
                <Trash className="size-3.5" />
              </Button>
            </div>
          </>
        )}
      </div>
    </NodeViewWrapper>
  );
}
