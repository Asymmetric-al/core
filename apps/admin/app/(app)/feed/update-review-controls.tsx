"use client";

import { normalizesToNothing } from "@asym/api/admin/workers/safety-text";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@asym/ui/components/shadcn/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { PostContent } from "@asym/ui/components/shadcn/rich-text-editor";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useRefusalFocus } from "@asym/ui/hooks";
import { useContext, useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import {
  ModerationNotice,
  authorName,
  useModerationActions,
} from "./use-moderation-feed";
import type { ModerationPost, PublicationMode } from "./use-moderation-feed";
import { runDetached } from "../_lib/route-guards";

const REASON_MAX = 500;

function useSubmit() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<string | null>) => {
    if (pending) {
      return false;
    }

    setPending(true);
    setError(null);
    const refusal = await action();
    setPending(false);
    setError(refusal);

    return refusal === null;
  };

  return { pending, error, setError, run };
}

export function ReasonDialog({
  trigger,
  triggerLabel,
  title,
  description,
  submitLabel,
  onSubmit,
  children,
  onOpen,
  held = false,
}: {
  trigger: string;
  triggerLabel: string;
  title: string;
  description: string;
  submitLabel: string;
  onSubmit: (reason: string) => Promise<string | null>;
  children?: ReactNode;
  onOpen?: () => void;
  held?: boolean;
}) {
  const id = useId();
  const { dialogVisibility, acting } = useContext(ModerationNotice);
  useEffect(() => () => dialogVisibility(id, false), [dialogVisibility, id]);
  const opener = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [blank, setBlank] = useState(false);
  const submit = useSubmit();

  const refusal = useRefusalFocus<HTMLParagraphElement>(
    submit.error,
    submit.pending,
  );

  return (
    <Dialog
      open={open}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) {
          dialogVisibility(id, false);
        }
      }}
      onOpenChange={(next) => {
        if (submit.pending) {
          return;
        }

        if (next) {
          dialogVisibility(id, true);
          setReason("");
          setBlank(false);
          submit.setError(null);
          onOpen?.();
        }

        setOpen(next);
      }}
    >
      <DialogTrigger
        ref={opener}
        disabled={held}
        render={
          <Button variant="outline" size="sm" aria-label={triggerLabel}>
            {trigger}
          </Button>
        }
      />
      <DialogContent scrollable className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();

            if (submit.pending) {
              return;
            }

            if (normalizesToNothing(reason)) {
              setBlank(true);
              field.current?.focus();

              return;
            }

            acting(opener.current);
            runDetached(
              (async () => {
                const done = await submit.run(() => onSubmit(reason));

                if (done) {
                  setOpen(false);
                }
              })(),
            );
          }}
        >
          {children}
          <Field data-invalid={blank || undefined}>
            <FieldLabel htmlFor={`${id}-reason`}>Reason</FieldLabel>
            <Textarea
              ref={field}
              id={`${id}-reason`}
              value={reason}
              maxLength={REASON_MAX}
              rows={3}
              aria-required
              aria-invalid={blank || undefined}
              aria-describedby={blank ? `${id}-reason-error` : undefined}
              disabled={submit.pending}
              onChange={(event) => {
                setReason(event.target.value);
                setBlank(false);
              }}
            />
            {blank ? (
              <FieldError id={`${id}-reason-error`}>Give a reason.</FieldError>
            ) : null}
          </Field>
          {submit.error ? (
            <p
              ref={refusal}
              role="alert"
              tabIndex={-1}
              className="text-sm text-destructive"
            >
              {submit.error}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={submit.pending}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={submit.pending}>
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type BoundVersion = {
  version: ModerationPost["content_version"];
  content: ModerationPost["content"];
  name: string;
  changed: boolean;
};

function RejectDialog({ post, name }: { post: ModerationPost; name: string }) {
  const { reject, held } = useModerationActions();

  const [bound, setBound] = useState<BoundVersion>({
    version: post.content_version,
    content: post.content,
    name,
    changed: false,
  });

  return (
    <ReasonDialog
      trigger="Don’t approve"
      triggerLabel={`Don’t approve ${name}`}
      title={`Don’t approve “${bound.name}”`}
      description="The update stays off every feed but its author’s and a reviewer’s. Its author sees your reason."
      submitLabel="Don’t approve"
      held={held.post(post.id)}
      onOpen={() =>
        setBound({
          version: post.content_version,
          content: post.content,
          name,
          changed: false,
        })
      }
      onSubmit={async (reason) => {
        const { error, changedTo } = await reject(
          { id: post.id, content_version: bound.version, name: bound.name },
          reason,
        );

        if (changedTo) {
          setBound({
            version: changedTo.content_version,
            content: changedTo.content,
            name: changedTo.title || authorName(changedTo.author),
            changed: true,
          });
        }

        return error;
      }}
    >
      {bound.changed ? (
        <div className="flex flex-col gap-2 rounded-md border border-border p-3">
          <p className="text-sm font-medium">
            This update changed after you opened it. Its words now:
          </p>
          {bound.content ? (
            <PostContent value={bound.content} />
          ) : (
            <p className="text-sm text-muted-foreground">No content</p>
          )}
        </div>
      ) : null}
    </ReasonDialog>
  );
}

export function UpdateReviewActions({
  post,
  name,
}: {
  post: ModerationPost;
  name: string;
}) {
  const { review, held } = useModerationActions();
  const { acting, settled } = useContext(ModerationNotice);
  const approve = useSubmit();

  const sendApproval = async () => {
    await approve.run(() => review({ ...post, name }, "approve"));
    settled();
  };

  if (post.status !== "published") {
    return null;
  }

  if (post.review_state === "submitted") {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            aria-label={`Approve ${name}`}
            disabled={approve.pending || held.post(post.id)}
            focusableWhenDisabled
            onClick={(event) => {
              acting(event.currentTarget);
              runDetached(sendApproval());
            }}
          >
            Approve
          </Button>
          <RejectDialog post={post} name={name} />
        </div>
        {approve.error ? (
          <p role="alert" className="text-sm text-destructive">
            {approve.error}
          </p>
        ) : null}
      </div>
    );
  }

  if (post.review_state === "approved") {
    return (
      <ReasonDialog
        trigger="Withdraw"
        triggerLabel={`Withdraw ${name}`}
        title={`Withdraw “${name}”`}
        description="The update leaves every feed but its author’s and a reviewer’s at the next request. Its author sees your reason."
        submitLabel="Withdraw update"
        held={held.post(post.id)}
        onSubmit={(reason) => review({ ...post, name }, "withdraw", reason)}
      />
    );
  }

  return null;
}

export function PublicationPolicyDialog({
  ministryAssignmentId,
  author,
  mode,
  path = "update",
}: {
  ministryAssignmentId: string;
  author: string;
  mode: PublicationMode;
  path?: "update" | "profile";
}) {
  const id = useId();

  const label =
    path === "profile" ? "Profile publication policy" : "Publication policy";

  const { setPolicy, held } = useModerationActions();
  const [choice, setChoice] = useState<PublicationMode>(mode);

  return (
    <ReasonDialog
      trigger="Publication policy"
      triggerLabel={`${label} for ${author}`}
      title={`${label} for ${author}`}
      held={held.policy(ministryAssignmentId, path)}
      description={
        path === "profile"
          ? "Choose whether changes to the public profile need approval."
          : "Choose whether this missionary’s updates wait for someone else to approve them."
      }
      submitLabel="Save policy"
      onOpen={() => setChoice(mode)}
      onSubmit={(reason) =>
        setPolicy(
          {
            ministryAssignmentId,
            path,
            mode: choice,
            reason,
          },
          author,
        )
      }
    >
      <RadioGroup
        aria-label={path === "profile" ? "Profile revisions" : "Updates"}
        value={choice}
        onValueChange={(next) =>
          setChoice(next === "automatic" ? "automatic" : "review")
        }
      >
        <Field orientation="horizontal">
          <RadioGroupItem id={`${id}-review`} value="review" />
          <FieldContent>
            <FieldLabel htmlFor={`${id}-review`}>
              {path === "profile"
                ? "Review each revision first"
                : "Review each update first"}
            </FieldLabel>
          </FieldContent>
        </Field>
        <Field orientation="horizontal">
          <RadioGroupItem
            id={`${id}-automatic`}
            value="automatic"
            aria-describedby={`${id}-automatic-description`}
          />
          <FieldContent>
            <FieldLabel htmlFor={`${id}-automatic`}>
              Publish without review
            </FieldLabel>
            <FieldDescription id={`${id}-automatic-description`}>
              Applies only if staff have confirmed the missionary’s security
              level as Standard and the missionary is not marked do not publish.
              Otherwise nothing is published without review.
            </FieldDescription>
          </FieldContent>
        </Field>
      </RadioGroup>
    </ReasonDialog>
  );
}
