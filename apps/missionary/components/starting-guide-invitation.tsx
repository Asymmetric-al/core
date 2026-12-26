"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Switch } from "@asym/ui/components/shadcn/switch";
import { focusOn, pageHeading, useFocusHandoff } from "@asym/ui/hooks";
import { BookOpen } from "lucide-react";
import { useId } from "react";
import { toast } from "sonner";

import {
  useGuideInvitation,
  useSetGuideInvitation,
  useStartingGuideEntry,
} from "./starting-guide-data";

export function StartingGuideInvitation() {
  const titleId = useId();
  const entry = useStartingGuideEntry({ enabled: true });
  const offered = entry.data?.state === "offered" ? entry.data : null;
  const invitation = useGuideInvitation({ enabled: offered !== null });
  const choose = useSetGuideInvitation();
  const removed = useFocusHandoff((from) => focusOn(pageHeading(from)));

  const hide = () => {
    choose.mutate(
      { hidden: true },
      {
        onSuccess: () => {
          toast.success("Hidden from Home", {
            description:
              "The guide stays under Resources. You can show it on Home again from there.",
            action: {
              label: "Undo",
              onClick: () => {
                toast.promise(choose.mutateAsync({ hidden: false }), {
                  loading: "Putting it back on Home…",
                  success: "Shown on Home again",
                });
              },
            },
          });
        },
      },
    );
  };

  if (!offered || invitation.data?.hidden !== false) {
    return null;
  }

  return (
    <Item
      variant="outline"
      size="sm"
      render={<section ref={removed} aria-labelledby={titleId} />}
    >
      <ItemMedia variant="icon">
        <BookOpen aria-hidden="true" />
      </ItemMedia>
      <ItemContent className="min-w-0 basis-56">
        <ItemTitle>
          <h2 id={titleId} className="wrap-anywhere">
            {offered.title}
          </h2>
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          Optional suggestions from your organization. Use them in any order.
        </ItemDescription>
      </ItemContent>
      <ItemActions className="flex-wrap">
        <ButtonLink
          variant="outline"
          size="sm"
          render={<Link href="/resources/getting-started" />}
        >
          Open the guide
        </ButtonLink>
        <Button
          variant="ghost"
          size="sm"
          disabled={choose.isPending}
          focusableWhenDisabled
          onClick={hide}
        >
          {choose.isPending ? "Hiding…" : "Hide"}
        </Button>
      </ItemActions>
    </Item>
  );
}

export function StartingGuideHomeChoice() {
  const switchId = useId();
  const noteId = useId();
  const invitation = useGuideInvitation({ enabled: true });
  const choose = useSetGuideInvitation();

  if (!invitation.data) {
    return invitation.isError ? (
      <p className="max-w-prose text-sm text-muted-foreground">
        We couldn’t check whether this guide shows on Home. Reload the page to
        try again.
      </p>
    ) : null;
  }

  const { hidden } = choose.isPending ? choose.variables : invitation.data;

  return (
    <div className="max-w-prose">
      <Field orientation="horizontal">
        <FieldContent>
          <FieldLabel htmlFor={switchId}>Show this guide on Home</FieldLabel>
          <FieldDescription id={noteId}>
            Only you see this choice.
          </FieldDescription>
        </FieldContent>
        <Switch
          id={switchId}
          aria-describedby={noteId}
          checked={!hidden}
          readOnly={choose.isPending}
          onCheckedChange={(shown) => {
            choose.mutate({ hidden: !shown });
          }}
        />
      </Field>
    </div>
  );
}
