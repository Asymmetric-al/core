"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { ConfigProvider, useConfig, useField } from "@payloadcms/ui";
import { createContext, use, useMemo } from "react";

import type { ClientConfig } from "payload";
import type { ComponentProps, ReactNode } from "react";

type OpenEditor = { readonly config: ClientConfig; readonly isHeld: boolean };

const Editor = createContext<OpenEditor | null>(null);

const changeNothing = () => undefined;

export const useIsHeld = () => use(Editor)?.isHeld ?? false;

export function useAreFieldsOpen() {
  const editor = use(Editor);
  const { config } = useConfig();

  return !editor || config === editor.config;
}

function withReadOnlyFields(
  config: ClientConfig,
  collection: string,
): ClientConfig {
  return {
    ...config,
    collections: config.collections.map((item) =>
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
    ),
  };
}

export function DocumentEditor({
  children,
  collection,
  isHeld,
}: {
  children: ReactNode;
  collection: string;
  isHeld: boolean;
}) {
  const { config: around } = useConfig();
  const config = use(Editor)?.config ?? around;
  const editor = useMemo(() => ({ config, isHeld }), [config, isHeld]);

  const shown = useMemo(
    () => (isHeld ? withReadOnlyFields(config, collection) : config),
    [collection, config, isHeld],
  );

  return (
    <Editor value={editor}>
      <ConfigProvider config={shown}>{children}</ConfigProvider>
    </Editor>
  );
}

export function useOwnField<T>(options: Parameters<typeof useField>[0]) {
  const isHeld = useIsHeld();
  const field = useField<T>(options);

  return {
    ...field,
    isHeld,
    setValue: isHeld ? changeNothing : field.setValue,
  };
}

export function EditButton({
  disabled,
  ...props
}: ComponentProps<typeof Button>) {
  const isHeld = useIsHeld();

  return <Button {...props} type="button" disabled={isHeld || disabled} />;
}
