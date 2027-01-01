import { useEffect, useState } from "react";

export type OpenEditor = { readonly key: string | null };

const editors = new Set<OpenEditor>();
const listeners = new Set<() => void>();

function publish() {
  for (const listener of listeners) {
    listener();
  }
}

export function openEditors(key?: string): OpenEditor[] {
  return [...editors].filter(
    (editor) => key === undefined || editor.key === key,
  );
}

export function isEditorOpen(editor: OpenEditor): boolean {
  return editors.has(editor);
}

export function subscribeOpenEditors(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function useOpenEditor(key: string | null): void {
  const [editor, setEditor] = useState<OpenEditor>(() => ({ key }));

  if (editor.key !== key) {
    setEditor({ key });
  }

  useEffect(() => {
    if (editor.key === null) {
      return () => undefined;
    }

    editors.add(editor);
    publish();

    return () => {
      editors.delete(editor);
      publish();
    };
  }, [editor]);
}
