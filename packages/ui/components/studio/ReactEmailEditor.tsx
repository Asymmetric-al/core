"use client";

import { ownApiFetch } from "@asym/database/own-api";
import { EMPTY_REACT_EMAIL_DESIGN } from "@asym/email/email-builder-types";
import type {
  EmailStudioDesignDocument,
  EmailStudioEditorHandle,
  EmailStudioExportOptions,
  EmailStudioExportResult,
} from "@asym/email/email-builder-types";
import type {
  EmailJsonObject,
  EmailJsonPrimitive,
  EmailJsonValue,
} from "@asym/email/types";
import { readJsonBody } from "@asym/lib/http/fetch-result";
import { composeReactEmail } from "@react-email/editor/core";
import { StarterKit as ReactEmailStarterKit } from "@react-email/editor/extensions";
import { EmailTheming } from "@react-email/editor/plugins";
import { Placeholder } from "@tiptap/extension-placeholder";
import { Loader2, Mail } from "lucide-react";
import dynamic from "next/dynamic";
import {
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Ref } from "react";

import { Progress } from "@asym/ui/components/shadcn/progress";
import { cn } from "@asym/ui/lib/utils";

import { isObjectValue, isText } from "../../lib/guards";
import { EditorAccessibility } from "./editor-accessibility";
import { createMergeTagNode, MergeTagExtension } from "./merge-tag-extension";
import {
  EMAIL_PROMPT_CLASSES,
  EMAIL_START_PLACEHOLDER,
  emailPlaceholderClass,
  placeCaretAtStart,
  revealEmptyPlaceholders,
} from "./react-email-placeholder";

import type { EmailEditorProps, EmailEditorRef } from "@react-email/editor";
import type { Content, Editor, JSONContent } from "@tiptap/core";

const EmailEditor = dynamic(
  () => import("@react-email/editor").then((mod) => mod.EmailEditor),
  {
    ssr: false,
    loading: () => null,
  },
);

export interface ReactEmailEditorProps {
  initialDesign?: EmailStudioDesignDocument | string | null;
  templateId?: string | null;
  className?: string;
  /** Shows the email without letting anyone change it. */
  readOnly?: boolean;
  onReady?: () => void;
  onDesignUpdate?: (design: EmailJsonObject) => void;
  onExport?: (result: EmailStudioExportResult) => void;
  ref?: Ref<EmailStudioEditorHandle>;
}

const EMPTY_EDITOR_CONTENT: JSONContent = {
  type: "doc",
  content: [],
};

function isPlainRecord(value: unknown): value is object {
  return isObjectValue(value) && !Array.isArray(value);
}

function isJSONMark(
  value: unknown,
): value is NonNullable<JSONContent["marks"]>[number] {
  if (!isPlainRecord(value) || !("type" in value) || !isText(value.type)) {
    return false;
  }

  if (
    "attrs" in value &&
    value.attrs !== undefined &&
    !isPlainRecord(value.attrs)
  ) {
    return false;
  }

  return true;
}

function isJSONContent(value: unknown): value is JSONContent {
  if (!isPlainRecord(value)) {
    return false;
  }

  if ("type" in value && value.type !== undefined && !isText(value.type)) {
    return false;
  }

  if ("text" in value && value.text !== undefined && !isText(value.text)) {
    return false;
  }

  if (
    "attrs" in value &&
    value.attrs !== undefined &&
    !isPlainRecord(value.attrs)
  ) {
    return false;
  }

  if (
    "content" in value &&
    value.content !== undefined &&
    (!Array.isArray(value.content) || !value.content.every(isJSONContent))
  ) {
    return false;
  }

  if (
    "marks" in value &&
    value.marks !== undefined &&
    (!Array.isArray(value.marks) || !value.marks.every(isJSONMark))
  ) {
    return false;
  }

  return true;
}

function isEditorContent(value: unknown): value is Content {
  return (
    value === null ||
    isText(value) ||
    isJSONContent(value) ||
    (Array.isArray(value) && value.every(isJSONContent))
  );
}

function isEmailJsonPrimitive(value: unknown): value is EmailJsonPrimitive {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

function isEmailJsonValue(value: unknown): value is EmailJsonValue {
  if (isEmailJsonPrimitive(value)) {
    return true;
  }

  if (Array.isArray(value)) {
    return value.every(isEmailJsonValue);
  }

  if (!isPlainRecord(value)) {
    return false;
  }

  return Object.values(value).every(
    (entry) => entry === undefined || isEmailJsonValue(entry),
  );
}

function isDesignJSONContent(
  value: EmailStudioDesignDocument,
): value is JSONContent {
  if ("type" in value && value.type !== undefined && !isText(value.type)) {
    return false;
  }

  if ("text" in value && value.text !== undefined && !isText(value.text)) {
    return false;
  }

  if (
    "attrs" in value &&
    value.attrs !== undefined &&
    !isPlainRecord(value.attrs)
  ) {
    return false;
  }

  if (
    "content" in value &&
    value.content !== undefined &&
    (!Array.isArray(value.content) || !value.content.every(isJSONContent))
  ) {
    return false;
  }

  if (
    "marks" in value &&
    value.marks !== undefined &&
    (!Array.isArray(value.marks) || !value.marks.every(isJSONMark))
  ) {
    return false;
  }

  return true;
}

function isValidEmailDesignObject(
  value: JSONContent | undefined,
): value is EmailJsonObject {
  if (
    value === undefined ||
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return false;
  }

  return Object.values(value).every(
    (entry) => entry === undefined || isEmailJsonValue(entry),
  );
}

function normalizeInitialDesign(
  design: ReactEmailEditorProps["initialDesign"],
): Content {
  if (design === undefined || design === null || design === "") {
    return EMPTY_EDITOR_CONTENT;
  }

  if (isText(design)) {
    try {
      const parsed: unknown = JSON.parse(design);

      return isEditorContent(parsed) ? parsed : EMPTY_EDITOR_CONTENT;
    } catch {
      return EMPTY_EDITOR_CONTENT;
    }
  }

  return isDesignJSONContent(design) ? design : EMPTY_EDITOR_CONTENT;
}

function toEmailDesignObject(value: JSONContent | undefined): EmailJsonObject {
  return isValidEmailDesignObject(value) ? value : EMPTY_REACT_EMAIL_DESIGN;
}

function applyLoadedDesign(
  editor: Editor,
  design: EmailStudioDesignDocument | string,
) {
  const nextDesign = normalizeInitialDesign(design);

  editor.commands.setContent(nextDesign, { emitUpdate: false });
  // New content starts with a caret at the top: the old selection would
  // otherwise carry over, and a range opens the formatting bubble.
  placeCaretAtStart(editor);
}

export function ReactEmailEditor({
  initialDesign,
  templateId,
  className,
  readOnly,
  onReady,
  onDesignUpdate,
  onExport,
  ref,
}: ReactEmailEditorProps) {
  const editorRef = useRef<EmailEditorRef>(null);

  const pendingDesignRef = useRef<EmailStudioDesignDocument | string | null>(
    null,
  );

  const [isReady, setIsReady] = useState(false);
  // React Email paints its bubble menu visible before any selection exists,
  // so a formatting bar floated over a blank email. It stays hidden until
  // someone first works in the editor; after that the editor drives it.
  const [hasInteracted, setHasInteracted] = useState(false);

  const content = useMemo(
    () => normalizeInitialDesign(initialDesign),
    [initialDesign],
  );

  const extensions = useMemo<NonNullable<EmailEditorProps["extensions"]>>(
    () =>
      [
        ReactEmailStarterKit.configure(),
        Placeholder.configure({
          placeholder: ({ node }) => {
            if (node.type.name === "heading") {
              return `Heading ${node.attrs.level}`;
            }

            return EMAIL_START_PLACEHOLDER;
          },
          emptyNodeClass: emailPlaceholderClass,
          includeChildren: true,
        }),
        EmailTheming.configure({ theme: "basic" }),
        MergeTagExtension,
        EditorAccessibility.configure({ label: "Email content" }),
      ] as NonNullable<EmailEditorProps["extensions"]>,
    [],
  );

  const exportDesign = useCallback(
    async () => toEmailDesignObject(editorRef.current?.getJSON()),
    [],
  );

  const exportEmail = useCallback(
    async (
      options?: EmailStudioExportOptions,
    ): Promise<EmailStudioExportResult> => {
      const editor = editorRef.current?.editor;
      const design = toEmailDesignObject(editorRef.current?.getJSON());

      const email = editor
        ? await composeReactEmail({
            editor,
            preview: options?.preheader,
          })
        : await (editorRef.current?.getEmail() ?? { html: "", text: "" });

      const result: EmailStudioExportResult = {
        builder: "react_email",
        builderVersion: "1.7.14",
        design,
        html: email.html,
        text: email.text,
        subject: options?.subject,
        preheader: options?.preheader,
      };

      onExport?.(result);

      return result;
    },
    [onExport],
  );

  const saveDesign = useCallback(
    async (options?: EmailStudioExportOptions) => {
      const result = await exportEmail(options);

      return result.design;
    },
    [exportEmail],
  );

  const loadDesign = useCallback(
    (design: EmailStudioDesignDocument | string) => {
      const editor = editorRef.current?.editor;

      if (!editor) {
        pendingDesignRef.current = design;

        return;
      }

      pendingDesignRef.current = null;
      applyLoadedDesign(editor, design);
    },
    [],
  );

  const undo = useCallback(() => {
    editorRef.current?.editor?.commands.undo();
  }, []);

  const redo = useCallback(() => {
    editorRef.current?.editor?.commands.redo();
  }, []);

  const focus = useCallback(() => {
    editorRef.current?.editor?.commands.focus();
  }, []);

  const canUndo = useCallback(
    () => editorRef.current?.editor?.can().undo() ?? false,
    [],
  );

  const canRedo = useCallback(
    () => editorRef.current?.editor?.can().redo() ?? false,
    [],
  );

  const insertMergeTag = useCallback((key: string) => {
    editorRef.current?.editor
      ?.chain()
      .focus()
      .insertContent(createMergeTagNode(key))
      .run();
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      getBuilderKind: () => "react_email",
      exportEmail,
      exportDesign,
      saveDesign,
      loadDesign,
      undo,
      redo,
      focus,
      canUndo,
      canRedo,
      insertMergeTag,
    }),
    [
      canRedo,
      canUndo,
      exportDesign,
      exportEmail,
      focus,
      insertMergeTag,
      loadDesign,
      redo,
      saveDesign,
      undo,
    ],
  );

  const handleReady = useCallback(
    (readyEditor?: EmailEditorRef) => {
      const editor = readyEditor?.editor ?? editorRef.current?.editor;

      if (!editor) {
        return;
      }

      const pending = pendingDesignRef.current;

      if (pending === null) {
        // A blank email shows its starting prompt before anyone clicks in.
        revealEmptyPlaceholders(editor);
      } else {
        pendingDesignRef.current = null;
        applyLoadedDesign(editor, pending);
      }

      setIsReady(true);
      onReady?.();
    },
    [onReady],
  );

  const handleUpdate = useCallback(
    (editor: EmailEditorRef) => {
      onDesignUpdate?.(toEmailDesignObject(editor.getJSON()));
    },
    [onDesignUpdate],
  );

  const handleUploadImage = useCallback(
    async (file: File) => {
      const formData = new FormData();
      formData.append("file", file);

      if (templateId) {
        formData.append("templateId", templateId);
      }

      const response = await ownApiFetch("/api/email/assets/upload", {
        method: "POST",
        body: formData,
      });

      const { ok, body: payload } = await readJsonBody<{
        url?: string;
        error?: string;
      }>(response);

      if (!ok || !payload?.url) {
        throw new Error(payload?.error ?? "Image upload failed");
      }

      return { url: payload.url };
    },
    [templateId],
  );

  return (
    <div
      className={cn("react-email-builder-wrapper", className)}
      onFocusCapture={() => setHasInteracted(true)}
      onPointerDownCapture={() => setHasInteracted(true)}
    >
      {!isReady && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-background/95 backdrop-blur-sm">
          <div className="flex w-56 flex-col items-center gap-5 text-center">
            <div className="rounded-xl border border-primary/20 bg-primary/10 p-4 text-primary">
              <Mail className="size-8" />
            </div>
            <div
              aria-label="Loading email editor"
              aria-live="polite"
              className="w-full space-y-2"
              role="status"
            >
              <div className="flex items-center justify-center gap-2 text-sm font-medium">
                <Loader2 className="animate-spin text-primary size-4" />
                Loading email editor…
              </div>
              <Progress
                aria-label="Loading email editor"
                value={null}
                className="h-1.5"
              />
            </div>
          </div>
        </div>
      )}

      <EmailEditor
        ref={editorRef}
        content={content}
        onReady={handleReady}
        onUpdate={handleUpdate}
        onUploadImage={handleUploadImage}
        extensions={extensions}
        editable={!readOnly}
        theme="basic"
        // React Email's theme injects an unlayered "margin: 0" on the email
        // body too; the important modifier centres it as the sent email shows
        // it (the shared stylesheet centres the page on the desk, which p-8
        // pads). The prompt on an empty paragraph is drawn in the muted text
        // token (see EMAIL_PROMPT_CLASSES).
        className={cn(
          "min-h-full w-full p-8 outline-none [&_.node-container]:mx-auto!",
          EMAIL_PROMPT_CLASSES,
          !hasInteracted && "[&_[data-re-bubble-menu]]:invisible!",
        )}
        placeholder={EMAIL_START_PLACEHOLDER}
      />
    </div>
  );
}

export default ReactEmailEditor;
