"use client";

import { useLayoutEffect } from "react";

import { useIsHeld } from "./held-document";

const CLOSED_TEXT =
  ':is(textarea, input:is([type="text"], [type="email"], [type="number"])):is([disabled]):not([role="combobox"], [aria-hidden])';

function openForReading(root: HTMLElement) {
  const opened = new Set<HTMLInputElement | HTMLTextAreaElement>();

  const open = () => {
    for (const input of root.querySelectorAll<
      HTMLInputElement | HTMLTextAreaElement
    >(CLOSED_TEXT)) {
      opened.add(input);
      input.readOnly = true;
      input.disabled = false;
    }
  };

  open();
  const observer = new MutationObserver(open);
  observer.observe(root, {
    attributeFilter: ["disabled"],
    childList: true,
    subtree: true,
  });

  return () => {
    observer.disconnect();

    for (const input of opened) {
      input.readOnly = false;
      input.disabled = true;
    }
  };
}

export function ReadableTextInputs({
  root,
}: {
  root: HTMLElement | null;
}): null {
  const isHeld = useIsHeld();

  useLayoutEffect(
    () => (isHeld && root ? openForReading(root) : () => undefined),
    [isHeld, root],
  );

  return null;
}
