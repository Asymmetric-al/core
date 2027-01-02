"use client";

import {
  SECOND_VIDEO,
  visibleTitle,
  videoFromLink,
  videoNode,
  videoUrls,
} from "@asym/database/cms-video";
import type { CmsVideo } from "@asym/database/cms-video";
import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { createClientFeature } from "@payloadcms/richtext-lexical/client";
import {
  $getNodeByKey,
  $nodesOfType,
  $getPreviousSelection,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $setSelection,
  COMMAND_PRIORITY_HIGH,
  createCommand,
} from "@payloadcms/richtext-lexical/lexical";
import type { SerializedLexicalNode } from "@payloadcms/richtext-lexical/lexical";
import { useLexicalComposerContext } from "@payloadcms/richtext-lexical/lexical/react/LexicalComposerContext";
import { useLexicalEditable } from "@payloadcms/richtext-lexical/lexical/react/useLexicalEditable";
import { $insertNodeToNearestRoot } from "@payloadcms/richtext-lexical/lexical/utils";
import { useEffect, useId, useRef, useState } from "react";
import { z } from "zod";

import { VideoNode } from "../../../../cms/video-node";
import { HeldText } from "./held-text";

type Editing = { video: CmsVideo; nodeKey: string };

const EDIT_VIDEO = createCommand<Editing>();
const VIDEO_START_LIMIT = budgetLimit("video.startSeconds");

function VideoSummary({ video, nodeKey }: Editing) {
  const [editor] = useLexicalComposerContext();
  const editable = useLexicalEditable();

  const controls = {
    type: "button",
    variant: "outline",
    size: "sm",
    onKeyDownCapture: (event) => event.stopPropagation(),
  } satisfies React.ComponentProps<typeof Button>;

  function remove() {
    editor.update(() => {
      $getNodeByKey(nodeKey)?.remove();
      $getRoot().selectEnd();
    });
    editor.focus();
  }

  return (
    <div
      className="my-3 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card p-4"
      contentEditable={false}
    >
      <div className="flex min-w-0 basis-full flex-col gap-1 wrap-anywhere">
        <span className="text-sm text-muted-foreground">
          {videoUrls(video).name} video
        </span>
        <strong>{video.children[0].text}</strong>
        <span className="text-sm text-muted-foreground">
          {video.disposition === "captions"
            ? "The video has captions"
            : "The text next to it says the same"}
        </span>
      </div>
      {editable && (
        <>
          <Button
            {...controls}
            onClick={() => {
              editor.dispatchCommand(EDIT_VIDEO, { video, nodeKey });
            }}
          >
            Edit video
          </Button>
          <Button {...controls} onClick={remove}>
            Remove video
          </Button>
        </>
      )}
    </div>
  );
}

function renderVideoSummary(video: CmsVideo, nodeKey: string) {
  return <VideoSummary video={video} nodeKey={nodeKey} />;
}

class EditorVideoNode extends VideoNode {
  static override getType() {
    return "video";
  }

  static override clone(node: EditorVideoNode) {
    return new EditorVideoNode(node.__video, node.__key);
  }

  static override importJSON(value: SerializedLexicalNode) {
    return new EditorVideoNode(videoNode.parse(value));
  }

  override decorate() {
    return renderVideoSummary(this.__video, this.getKey());
  }
}

function selectInsertionPoint() {
  const selection = $getSelection() ?? $getPreviousSelection();

  if ($isRangeSelection(selection)) {
    $setSelection(selection.clone());
  } else {
    $getRoot().selectEnd();
  }
}

const formText = z.string().trim().catch("");

type Field = "address" | "title" | "start" | "disposition";

type Errors = Partial<Record<Field, string>>;

type DialogState = Partial<Editing> & { open: boolean; opening: number };

function opened(target: Partial<Editing>) {
  return ({ opening }: DialogState): DialogState => ({
    ...target,
    open: true,
    opening: opening + 1,
  });
}

function VideoTools() {
  const [editor] = useLexicalComposerContext();
  const editable = useLexicalEditable();
  const id = useId();
  const form = useRef<HTMLFormElement>(null);

  const [dialog, setDialog] = useState<DialogState>({
    open: false,
    opening: 0,
  });

  const { video, nodeKey } = dialog;
  const [errors, setErrors] = useState<Errors>({});

  useEffect(
    () =>
      editor.registerCommand(
        EDIT_VIDEO,
        (target) => {
          setDialog(opened(target));

          return true;
        },
        COMMAND_PRIORITY_HIGH,
      ),
    [editor],
  );

  useEffect(() => {
    if (Object.keys(errors).length) {
      const first = form.current?.querySelector<HTMLElement>(
        '[aria-invalid="true"]',
      );

      (first?.querySelector<HTMLElement>('[role="radio"]') ?? first)?.focus();
    }
  }, [errors]);

  function close() {
    setDialog((current) => ({ ...current, open: false }));
    setErrors({});
  }

  function save(data: FormData) {
    const text = (name: Field) => formText.parse(data.get(name));
    const link = text("address");
    const title = text("title");
    const choice = text("disposition");
    const seconds = text("start");
    const start = seconds ? Number(seconds) : undefined;
    const next = videoFromLink(link, title, choice, start);
    const invalidStart = form.current?.querySelector('[name="start"]:invalid');

    if (!next || invalidStart) {
      setErrors({
        address: videoFromLink(link, "Video", "captions")
          ? undefined
          : "Paste a YouTube or Vimeo link.",
        title: visibleTitle.safeParse(title).success
          ? undefined
          : `Write a visible title of up to ${budgetLimit("video.titleCharacters")} characters.`,
        start: invalidStart
          ? `Use a whole number from 0 to ${VIDEO_START_LIMIT.toLocaleString("en-US")}.`
          : undefined,
        disposition: choice
          ? undefined
          : "Choose captions or the text next to the video.",
      });

      return;
    }

    const count = editor
      .getEditorState()
      .read(() => $nodesOfType(EditorVideoNode).length);

    if (!nodeKey && count) {
      setErrors({ address: SECOND_VIDEO });

      return;
    }

    editor.update(() => {
      if (nodeKey) {
        $getNodeByKey(nodeKey)?.replace(new EditorVideoNode(next));
      } else {
        selectInsertionPoint();
        $insertNodeToNearestRoot(new EditorVideoNode(next));
      }
    });

    close();
  }

  function field(name: Field) {
    return {
      name,
      id: id + name,
      "aria-invalid": Boolean(errors[name]),
      "aria-describedby": errors[name] ? `${id}${name}-error` : undefined,
    };
  }

  function error(name: Field) {
    return (
      errors[name] && (
        <p
          role="alert"
          id={`${id}${name}-error`}
          className="text-sm text-destructive"
        >
          {errors[name]}
        </p>
      )
    );
  }

  return (
    <>
      {editable && (
        <Button
          data-page-video=""
          type="button"
          variant="outline"
          size="sm"
          className="mb-2"
          onClick={() => setDialog(opened({}))}
        >
          Add video
        </Button>
      )}
      <Dialog open={dialog.open} onOpenChange={close}>
        <DialogContent scrollable>
          <DialogHeader>
            <DialogTitle>{video ? "Edit video" : "Add video"}</DialogTitle>
            <DialogDescription>
              Paste a YouTube or Vimeo link. Visitors choose when to load the
              video.
            </DialogDescription>
          </DialogHeader>
          <form
            key={dialog.opening}
            ref={form}
            noValidate
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              event.stopPropagation();
              save(new FormData(event.currentTarget));
            }}
          >
            <Label htmlFor={`${id}address`}>Video link</Label>
            <Input
              {...field("address")}
              type="url"
              autoComplete="off"
              defaultValue={video && videoUrls({ ...video, start: 0 }).watch}
              required
            />
            {error("address")}
            <Label htmlFor={`${id}title`}>Video title</Label>
            <Input
              {...field("title")}
              defaultValue={video?.children[0].text}
              required
            />
            {error("title")}
            <Label htmlFor={`${id}start`}>Start in seconds (optional)</Label>
            <Input
              {...field("start")}
              type="number"
              min={0}
              max={VIDEO_START_LIMIT}
              defaultValue={video?.start === 0 ? "" : video?.start}
            />
            {error("start")}
            <RadioGroup
              {...field("disposition")}
              aria-label="Access to the spoken words"
              defaultValue={video?.disposition}
              required
            >
              <Label htmlFor={`${id}captions`}>
                <RadioGroupItem id={`${id}captions`} value="captions" />
                The video has captions
              </Label>
              <Label htmlFor={`${id}equivalent`}>
                <RadioGroupItem id={`${id}equivalent`} value="equivalent" />
                The text next to it says the same
              </Label>
            </RadioGroup>
            {error("disposition")}
            <DialogFooter>
              <DialogClose render={<Button variant="outline" type="button" />}>
                Cancel
              </DialogClose>
              <Button type="submit" disabled={!editable}>
                {video ? "Save video" : "Insert video"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

export const PageVideo = createClientFeature({
  nodes: [EditorVideoNode],
  plugins: [
    { Component: VideoTools, position: "aboveContainer" },
    { Component: HeldText, position: "normal" },
  ],
});
