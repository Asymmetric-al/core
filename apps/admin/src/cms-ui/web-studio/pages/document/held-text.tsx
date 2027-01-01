"use client";

import { formatDrawerSlug, useEditDepth, useModal } from "@payloadcms/ui";
import { useEditorConfigContext } from "@payloadcms/richtext-lexical/client";
import { useLexicalComposerContext } from "@payloadcms/richtext-lexical/lexical/react/LexicalComposerContext";
import { useLexicalEditable } from "@payloadcms/richtext-lexical/lexical/react/useLexicalEditable";
import { useEffect, useEffectEvent } from "react";

import { useIsHeld } from "../../collections/shared/document-workspace/held-document";

const TAKEN_BACK = "taken-back";

export function HeldText(): null {
  const [editor] = useLexicalComposerContext();
  const isEditable = useLexicalEditable();
  const isHeld = useIsHeld();
  const { uuid } = useEditorConfigContext();
  const depth = useEditDepth();
  const { closeModal, modalState } = useModal();

  const closeLinkWindow = useEffectEvent(() => {
    const slug = formatDrawerSlug({
      depth,
      slug: `lexical-rich-text-link-${uuid}`,
    });

    if (modalState[slug]?.isOpen) {
      closeModal(slug);
    }
  });

  useEffect(() => {
    if (!isHeld || !editor.isEditable()) {
      return () => undefined;
    }

    const kept = editor.getEditorState();
    editor.setEditable(false);
    closeLinkWindow();

    const stop = editor.registerUpdateListener(
      ({ dirtyElements, dirtyLeaves, tags }) => {
        if (
          !tags.has(TAKEN_BACK) &&
          dirtyElements.size + dirtyLeaves.size > 0
        ) {
          queueMicrotask(() =>
            editor.setEditorState(kept, { tag: TAKEN_BACK }),
          );
        }
      },
    );

    return () => {
      stop();
      editor.setEditable(true);
    };
  }, [editor, isHeld]);

  useEffect(() => {
    if (!isEditable) {
      editor.getRootElement()?.setAttribute("tabindex", "0");
    }
  }, [editor, isEditable]);

  return null;
}
