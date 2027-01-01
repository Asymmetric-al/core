"use client";

import { ConfigProvider, useConfig } from "@payloadcms/ui";
import { useLayoutEffect, useMemo, useRef } from "react";

import type { MouseEventHandler, ReactNode, SyntheticEvent } from "react";

function blockChange(event: SyntheticEvent) {
  event.preventDefault();
  event.stopPropagation();
}

function makeSelectable(root: HTMLElement) {
  const originals = new Map<Element, Map<string, string | null>>();

  function set(control: Element, attribute: string, value: string | null) {
    const original = control.getAttribute(attribute);

    if (original === value) {
      return;
    }

    const saved = originals.get(control) ?? new Map<string, string | null>();

    if (!saved.has(attribute)) {
      saved.set(attribute, original);
      originals.set(control, saved);
    }

    if (value === null) {
      control.removeAttribute(attribute);
    } else {
      control.setAttribute(attribute, value);
    }
  }

  function protect() {
    for (const control of root.querySelectorAll(
      'input, textarea, select, button:not(#take-over):not([role="tab"]):not(.collapsible__toggle), [contenteditable], [data-lexical-editor]',
    )) {
      if (
        control.matches(
          "textarea, input:is(:not([type]), [type=text], [type=email], [type=url], [type=tel], [type=search], [type=number])",
        )
      ) {
        set(control, "readonly", "");
        set(control, "disabled", null);
      } else if (control.matches("[contenteditable], [data-lexical-editor]")) {
        set(control, "contenteditable", "false");
        set(control, "role", "textbox");
        set(control, "aria-readonly", "true");
        set(control, "tabindex", "0");
      } else {
        set(control, "disabled", "");
      }
    }
  }

  protect();
  const observer = new MutationObserver(protect);
  observer.observe(root, {
    attributeFilter: ["contenteditable", "disabled", "readonly"],
    childList: true,
    subtree: true,
  });

  return () => {
    observer.disconnect();

    for (const [control, attributes] of originals) {
      for (const [name, value] of attributes) {
        if (value === null) {
          control.removeAttribute(name);
        } else {
          control.setAttribute(name, value);
        }
      }
    }
  };
}

export function LockedDocumentFields({
  children,
  collection,
  readOnly,
  onClickCapture,
}: {
  children: ReactNode;
  collection: string;
  readOnly: boolean;
  onClickCapture: MouseEventHandler;
}) {
  const { config } = useConfig();
  const ref = useRef<HTMLFieldSetElement>(null);

  const view = useMemo(() => {
    if (!readOnly) {
      return config;
    }

    const collections = config.collections.map((item) =>
      item.slug === collection
        ? {
            ...item,
            fields: item.fields.map((field) => {
              const copy = { ...field };
              copy.admin = { ...field.admin, readOnly: true };

              return copy;
            }),
          }
        : item,
    );

    return { ...config, collections };
  }, [collection, config, readOnly]);

  useLayoutEffect(() => {
    if (readOnly && ref.current) {
      return makeSelectable(ref.current);
    }

    return () => undefined;
  }, [readOnly]);

  const stop = readOnly ? blockChange : undefined;

  const capture: MouseEventHandler = (event) => {
    if (
      readOnly &&
      event.target instanceof Element &&
      ref.current?.contains(event.target) &&
      event.target.closest('button:disabled, [role="button"]')
    ) {
      blockChange(event);

      return;
    }

    onClickCapture(event);
  };

  return (
    <fieldset
      ref={ref}
      className="contents"
      onBeforeInputCapture={stop}
      onChangeCapture={stop}
      onClickCapture={capture}
      onCutCapture={stop}
      onKeyDownCapture={(event) => {
        if (
          readOnly &&
          event.target instanceof Element &&
          event.target.closest("[contenteditable]")
        ) {
          event.stopPropagation();
        }
      }}
      onDropCapture={stop}
      onPasteCapture={stop}
      onSubmitCapture={stop}
    >
      <ConfigProvider config={view}>{children}</ConfigProvider>
    </fieldset>
  );
}
