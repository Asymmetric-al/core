"use client";

import { useLayoutEffect, useState } from "react";

import type { ReactNode } from "react";

function OwnEditor({
  children,
  drawer,
}: {
  children: ReactNode;
  drawer?: string;
}) {
  useLayoutEffect(() => {
    if (document.activeElement !== document.body) {
      return;
    }

    const name = document.querySelector<HTMLElement>(`[id="${drawer}"] h1`);

    if (name) {
      name.tabIndex = -1;
      name.focus({ preventScroll: true });
    }
  }, [drawer]);

  return children;
}

export function StudioDrawerDocument({
  children,
  drawer,
  id,
}: {
  children: ReactNode;
  drawer?: string;
  id?: number | string;
}) {
  const [opened, setOpened] = useState({ id, editor: 0 });

  if (opened.id !== id) {
    setOpened({
      id,
      editor: opened.id === undefined ? opened.editor : opened.editor + 1,
    });
  }

  return (
    <OwnEditor key={opened.editor} drawer={drawer}>
      {children}
    </OwnEditor>
  );
}
