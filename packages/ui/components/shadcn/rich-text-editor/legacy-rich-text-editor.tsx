"use client";

import { custodyImagePath } from "@asym/database/media-address";
import { ownApiFetch } from "@asym/database/own-api";
import * as React from "react";
import { toast } from "sonner";

import { cn } from "@asym/ui/lib/utils";

import { hasErrorText } from "../../../lib/api-body";
import { isObjectValue } from "../../../lib/guards";

import { EditorContent, EditorRoot } from "./rich-text-editor";
import { EditorToolbar } from "./toolbar";
import { uploadUpdateImage } from "./update-image-upload";

export interface LegacyRichTextEditorProps {
  "aria-label"?: string;
  "aria-describedby"?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  contentClassName?: string;
  /** Shared feed-composer density and shape, without consumer appearance overrides. */
  variant?: "default" | "feed";
  disabled?: boolean;
  readOnly?: boolean;
  toolbarPosition?: "top" | "bottom";
  actions?: React.ReactNode;
  onImageClick?: () => void;
  imagePurpose?: EditorImagePurpose;
  proseInvert?: boolean;
}

export type EditorImagePurpose = "feed" | "care-thread" | "care-note";

/**
 * Back-compat wrapper: same props as the old single-file editor, built on the
 * compound TipTap editor (JSON storage).
 */
export function LegacyRichTextEditor({
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  value,
  onChange,
  placeholder,
  className,
  contentClassName,
  variant = "default",
  disabled,
  readOnly,
  toolbarPosition = "top",
  actions,
  onImageClick,
  imagePurpose,
  proseInvert = true,
}: LegacyRichTextEditorProps) {
  const onImageUpload = React.useMemo(():
    | ((file: File) => Promise<string>)
    | undefined => {
    if (onImageClick || !imagePurpose) {
      return undefined;
    }

    if (imagePurpose === "feed") {
      return uploadUpdateImage;
    }

    return async (file: File) => {
      const body = new FormData();
      body.append("file", file);
      body.append("purpose", imagePurpose);

      const response = await ownApiFetch("/api/upload/editor-image", {
        method: "POST",
        body,
      });

      const data: unknown = await response.json().catch(() => ({}));

      const path = custodyImagePath(
        isObjectValue(data) && "url" in data ? data.url : undefined,
      );

      if (!response.ok || !path) {
        throw new Error(
          hasErrorText(data) ? data.error : "Failed to upload image",
        );
      }

      toast.success("Image uploaded successfully");

      return path;
    };
  }, [onImageClick, imagePurpose]);

  return (
    <div
      className={cn(
        "relative flex w-full flex-col",
        variant === "feed" && "overflow-hidden rounded-xl sm:rounded-2xl",
        className,
      )}
    >
      <EditorRoot
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        value={value}
        onChange={onChange}
        disabled={disabled}
        readOnly={readOnly}
        placeholder={placeholder}
        proseInvert={proseInvert}
        variant={variant}
        editorClassName={contentClassName}
        // The feed composer's card is the field's frame, so the editor drops
        // its own border and focus ring there; elsewhere it keeps the input look.
        className={
          variant === "feed"
            ? "rounded-none border-0 shadow-none has-[.ProseMirror-focused]:ring-0"
            : undefined
        }
      >
        {toolbarPosition === "top" && (
          <EditorToolbar
            onImageUpload={onImageUpload}
            onImageClick={onImageClick}
            actions={actions}
          />
        )}
        <EditorContent />
        {toolbarPosition === "bottom" && (
          <EditorToolbar
            position="bottom"
            onImageUpload={onImageUpload}
            onImageClick={onImageClick}
            actions={actions}
          />
        )}
      </EditorRoot>
    </div>
  );
}
