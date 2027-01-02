"use client";

import { useDocumentInfo, useModal } from "@payloadcms/ui";
import { useEffect } from "react";

import { useIsHeld } from "./held-document";

export const deleteWindowOf = (id: number | string | undefined) =>
  `delete-${id}`;

const DELETE = "button#action-delete";
const OFF = "popup-button-list__disabled";

function turnDeleteOff(root: HTMLElement) {
  const items = root.querySelectorAll(DELETE);

  const refuse = (event: MouseEvent) => {
    if (event.target instanceof Element && event.target.closest(DELETE)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  for (const item of items) {
    item.setAttribute("aria-disabled", "true");
    item.classList.add(OFF);
  }

  root.addEventListener("click", refuse, true);

  return () => {
    root.removeEventListener("click", refuse, true);

    for (const item of items) {
      item.removeAttribute("aria-disabled");
      item.classList.remove(OFF);
    }
  };
}

export function HeldDelete({ root }: { root: HTMLElement | null }): null {
  const { id } = useDocumentInfo();
  const { closeModal } = useModal();
  const isHeld = useIsHeld();

  useEffect(() => {
    if (!isHeld || !root) {
      return () => undefined;
    }

    closeModal(deleteWindowOf(id));

    return turnDeleteOff(root);
  }, [closeModal, id, isHeld, root]);

  return null;
}
