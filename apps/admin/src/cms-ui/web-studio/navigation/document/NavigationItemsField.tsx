"use client";

import {
  checkMenu,
  GROUP_LIMIT,
  LINK_LIMIT,
  MAX_LABEL,
  menuLimit,
} from "@asym/lib/cms/public-menu";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import { Field, FieldLabel } from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Item } from "@asym/ui/components/shadcn/item";
import { Label } from "@asym/ui/components/shadcn/label";
import { cn } from "@asym/ui/lib/utils";
import {
  useAllFormFields,
  useAuth,
  useDocumentInfo,
  useForm,
  useFormInitializing,
  useFormModified,
  useFormProcessing,
} from "@payloadcms/ui";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CornerDownRight,
  CornerUpLeft,
  Plus,
  Trash2,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { runDetached } from "../../../../../lib/detached";
import { isJsonBodyArray, isString } from "../../../../../lib/value-guards";
import { sameInstant } from "../../../../cms/stale-document";
import { isLockedByAnotherEditor } from "../../collections/shared/document-workspace/editor-state";
import { documentReferenceId } from "../../collections/shared/document-workspace/use-document-release-head";
import { usePagePublication } from "../../collections/shared/list-workspace/page-publication";
import {
  changeDestination,
  createLink,
  editMenu,
  fieldsWithRows,
  menuLinks,
  restoreRemoval,
  rowsFromFields,
  updateRow,
} from "./menu-editor";
import { MenuDestination, useMenuPages } from "./MenuDestination";
import { FROM_MENU, useMenuPlacements } from "./menu-placements";
import { UndoRemoval } from "../../collections/shared/document-workspace/UndoRemoval";

import type { MenuAction, MenuGroup, MenuRow } from "./menu-editor";
import { Link, useSearchParams } from "../../routing";
import type { ReactNode } from "react";
import type { ArrayFieldClientProps } from "payload";

type Confirmation =
  | { type: "remove"; group: MenuGroup }
  | { type: "replace"; row: MenuRow; previous: MenuRow };

function ConfirmChange({
  question,
  canKeep,
  cancel,
  accept,
}: {
  question: Confirmation;
  canKeep: boolean;
  cancel: () => void;
  accept: (id: string, action: MenuAction) => void;
}) {
  const group = question.type === "remove" ? question.group : null;
  const count = group?.links.length ?? 0;

  const title =
    question.type === "remove"
      ? `Remove “${question.group.label || "Untitled group"}”?`
      : `Use “${question.row.label || "Untitled link"}” instead of “${question.previous.label || "Untitled link"}”?`;

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) {
          cancel();
        }
      }}
    >
      <AlertDialogContent scrollable finalFocus={false}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <span className="wrap-anywhere">{title}</span>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {group
              ? "Choose what happens to the links in this group."
              : "The previous button will become a regular link."}
            {group &&
              !canKeep &&
              " There isn’t enough room at the top level. Move or remove other items first."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="flex-wrap">
          <Button type="button" variant="outline" onClick={cancel}>
            Cancel
          </Button>
          {question.type === "remove" ? (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={!canKeep}
                onClick={() => accept(question.group.id, "keep")}
              >
                Keep links at the top
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={() => accept(question.group.id, "remove")}
              >
                Remove group and {count} {count === 1 ? "link" : "links"}
              </Button>
            </>
          ) : (
            <Button
              type="button"
              onClick={() => accept(question.row.id, "button")}
            >
              Replace button
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function labelField(key: string) {
  return document.querySelector<HTMLInputElement>(
    `#menu-label-${CSS.escape(key)}`,
  );
}

type Arrival = { notice: string; refused: boolean };

const refuse = (notice: string): Arrival => ({ notice, refused: true });

const unchecked = refuse(
  "We couldn’t check this page and menu. Return to the page and try again.",
);

function PageArrival({
  href,
  title,
  arrival,
}: {
  href: string;
  title: string | undefined;
  arrival: Arrival | null;
}) {
  const back = useRef<HTMLAnchorElement>(null);
  const noticeId = useId();
  const announce = useStatusAnnouncer();
  const { notice = "", refused = false } = arrival ?? {};

  useEffect(() => {
    if (refused && document.activeElement === document.body) {
      back.current?.focus();
    } else {
      announce(notice);
    }
  }, [announce, notice, refused]);

  return (
    <div className="grid justify-items-start gap-2">
      {notice && (
        <p id={noticeId} className="text-sm">
          {notice}
        </p>
      )}
      <Link
        ref={back}
        href={href}
        aria-describedby={refused ? noticeId : undefined}
        className={cn(
          buttonVariants({ size: "sm", variant: "outline" }),
          "h-auto max-w-full py-1.5 text-left whitespace-normal wrap-anywhere",
        )}
      >
        <ArrowLeft aria-hidden />
        {title ? `Back to “${title}”` : "Back to the page"}
      </Link>
    </div>
  );
}

function clearRequest() {
  const url = new URL(window.location.href);

  url.searchParams.delete("addPage");
  url.searchParams.delete("showPage");
  url.searchParams.delete("showLink");
  window.history.replaceState(null, "", url);
}

type PageRequest = { pageId: string; linkId: string | null; add: boolean };

function usePageShortcut(
  menuId: string | undefined,
  siteId: string | null,
  { ready, locked }: { ready: boolean; locked: boolean },
  onReady: (
    target: NonNullable<ReturnType<typeof useMenuPlacements>["data"]>,
    request: PageRequest,
  ) => Arrival,
) {
  const params = useSearchParams();

  const [request] = useState<PageRequest | null>(() => {
    const add = params.has("addPage");
    const pageId = params.get(add ? "addPage" : "showPage");

    return menuId && pageId
      ? { pageId, linkId: params.get("showLink"), add }
      : null;
  });

  const [arrival, setArrival] = useState<Arrival | null>(null);
  const consumed = useRef(false);

  const result = useMenuPlacements(siteId, request?.pageId ?? null, menuId);

  const apply = useEffectEvent((...arrived: Parameters<typeof onReady>) => {
    const answer = onReady(...arrived);

    setArrival(answer);

    if (!answer.refused) {
      clearRequest();
    }
  });

  useEffect(() => {
    const target = result.data;
    let frame: number | null = null;

    if (
      request &&
      ready &&
      !consumed.current &&
      !result.isFetching &&
      !result.isError &&
      target
    ) {
      frame = requestAnimationFrame(() => {
        consumed.current = true;
        apply(target, request);
      });
    }

    return () => {
      if (frame !== null) {
        cancelAnimationFrame(frame);
      }
    };
  }, [request, ready, result.data, result.isFetching, result.isError]);

  if (!request || !menuId) {
    return null;
  }

  const waiting =
    locked && request.add
      ? refuse(
          "Somebody else is editing this menu, so this page isn’t in it yet.",
        )
      : null;

  const failed = result.isError ? unchecked : waiting;

  return {
    arrival: arrival ?? failed,
    pageId: request.pageId,
    title: result.data?.page.title,
    href: `/web-studio/collections/pages/${request.pageId}?${FROM_MENU}=${menuId}`,
  };
}

function MenuEditor({ readOnly }: Pick<ArrayFieldClientProps, "readOnly">) {
  const [fields, dispatch] = useAllFormFields();
  const form = useForm();

  const { data, id, currentEditor, documentIsLocked, hasSavePermission } =
    useDocumentInfo();

  const { user } = useAuth();
  const initializing = useFormInitializing();
  const modified = useFormModified();
  const processing = useFormProcessing();

  const locked = isLockedByAnotherEditor({
    currentEditor,
    documentIsLocked: Boolean(documentIsLocked),
    userId: user?.id,
  });

  const disabled =
    readOnly ||
    (isString(id) && locked) ||
    form.disabled ||
    !hasSavePermission ||
    processing ||
    initializing;

  const announce = useStatusAnnouncer();
  const [question, setQuestion] = useState<Confirmation | null>(null);
  const [undo, setUndo] = useState<ReturnType<typeof editMenu>["removed"]>();
  const origin = useRef<HTMLElement | null>(null);
  const site = documentReferenceId.parse(fields.site?.value);
  const purpose = fields.purpose?.value === "footer" ? "footer" : "primary";
  const saved = isJsonBodyArray(data?.items) ? data.items : [];
  const limit = menuLimit(purpose, saved.length);
  const items = rowsFromFields(fields);
  const links = menuLinks(items);
  const groups = items.filter((item) => item.kind === "group");
  const button = items.find((item) => item.kind === "link" && item.prominent);

  const pages = useMenuPages(site);
  const updatedAt: unknown = data?.updatedAt;
  const savedAt = isString(updatedAt) ? updatedAt : null;

  const refusedPage = Object.entries(fields).find(
    ([path, { valid }]) => path.endsWith(".page") && valid === false,
  )?.[1];

  const readPagesAgain = useEffectEvent(async () => {
    const first = pages.isPending ? await pages.refetch() : null;

    if (!first?.isPending) {
      await pages.refetch();
    }
  });

  const isPageMissing = links.some((item) =>
    Boolean(item.page && pages.choices?.every((page) => page.id !== item.page)),
  );

  const recheckAfterSave = useEffectEvent(() => {
    if (isPageMissing || pages.isFetching) {
      runDetached(readPagesAgain());
    }
  });

  const checkedSave = useRef(savedAt);

  useEffect(() => {
    if (refusedPage) {
      runDetached(readPagesAgain());
    }
  }, [refusedPage]);

  useEffect(() => {
    if (checkedSave.current !== savedAt) {
      checkedSave.current = savedAt;
      recheckAfterSave();
    }
  }, [savedAt]);

  const publication = usePagePublication(
    links.flatMap((item) =>
      item.page ? [{ id: item.page, updatedAt: null }] : [],
    ),
  );

  const full = items.length >= limit;
  const linkLimit = links.length >= LINK_LIMIT;
  const { problems } = checkMenu(purpose, items, saved.length, saved);
  const restored = restoreRemoval(items, undo);

  const pendingFocus = useRef<
    { id: string; previous: typeof fields } | undefined
  >(undefined);

  useLayoutEffect(() => {
    if (
      !pendingFocus.current ||
      disabled ||
      pendingFocus.current.previous === fields
    ) {
      return;
    }

    const input = labelField(pendingFocus.current.id);

    if (input) {
      input.focus();
      pendingFocus.current = undefined;
    }
  }, [fields, disabled]);

  function write(next: MenuRow[], focusId?: string) {
    if (disabled) {
      return;
    }

    pendingFocus.current = focusId
      ? { id: focusId, previous: fields }
      : undefined;
    dispatch({ type: "REPLACE_STATE", state: fieldsWithRows(fields, next) });
    form.setModified(true);
  }

  function add(row: MenuRow, group?: MenuGroup) {
    const next =
      group && row.kind === "link"
        ? updateRow(items, { ...group, links: [...group.links, row] })
        : [...items, row];

    write(next, row.id);
    setUndo(undefined);
  }

  const shortcut = usePageShortcut(
    isString(id) ? id : undefined,
    site,
    { ready: !disabled, locked },
    (target, { linkId, add: append }) => {
      const chosen = target.menus[0];

      if (!chosen || !savedAt || !sameInstant(chosen.updatedAt, savedAt)) {
        return refuse("This menu changed. Reload before adding the page.");
      }

      const found = links.filter(
        (item) =>
          item.page === target.page.id ||
          chosen.draftPlaces.some((place) => place.id === item.id),
      );

      const existing = found.find((item) => item.id === linkId) ?? found[0];

      if (existing) {
        labelField(existing.id)?.focus();

        return { notice: "", refused: false };
      }

      if (chosen.draft === null) {
        return unchecked;
      }

      if (!append || chosen.draft) {
        return refuse(
          "This page is no longer in the open draft. Check the menu before adding it.",
        );
      }

      if (full || linkLimit) {
        return refuse(
          "This menu is full. Make room for a link before adding this page.",
        );
      }

      add(
        changeDestination(createLink(crypto.randomUUID()), {
          page: target.page,
        }),
      );

      return {
        notice: "Page added to this draft. Save the menu to keep the link.",
        refused: false,
      };
    },
  );

  const unsaved =
    modified && links.some((item) => item.page === shortcut?.pageId);

  function confirm(change: Confirmation) {
    origin.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setQuestion(change);
  }

  function run(key: string, action: MenuAction) {
    setQuestion(null);
    const result = editMenu(items, key, action);
    write(result.rows, result.removed ? undefined : key);
    setUndo(result.removed);

    if (!result.removed) {
      announce(result.message);
    }
  }

  function renderRow(
    row: MenuRow,
    index: number,
    parent?: MenuGroup,
  ): ReactNode {
    const path = parent
      ? `items.${items.indexOf(parent)}.links.${index}`
      : `items.${index}`;

    const issue = problems.find(
      (problem) =>
        problem.path.startsWith(`${path}.`) &&
        !problem.path.slice(path.length + 1).includes("."),
    );

    const type = row.kind === "group" ? "Group" : "Link";
    const name = row.label || `${type} ${index + 1}`;
    const labelId = `menu-label-${row.id}`;
    const issueId = `${labelId}-error`;
    const count = row.kind === "group" ? row.links.length : 0;

    return (
      <fieldset
        key={row.id}
        aria-label={`${type} ${index + 1} — ${name}`}
        className="min-w-0"
      >
        <Item variant="outline" size="sm" render={<div />}>
          <div className="grid w-full min-w-0 gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium">
                {type}
                {row.kind === "group" &&
                  ` with ${count} ${count === 1 ? "link" : "links"}`}
              </span>
              <div className="flex flex-wrap gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label={`Move ${name} up`}
                  disabled={index === 0}
                  onClick={() => run(row.id, "up")}
                >
                  <ArrowUp aria-hidden />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label={`Move ${name} down`}
                  disabled={index === (parent?.links ?? items).length - 1}
                  onClick={() => run(row.id, "down")}
                >
                  <ArrowDown aria-hidden />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove ${name}`}
                  onClick={() => {
                    if (row.kind === "group" && row.links.length) {
                      confirm({ type: "remove", group: row });
                    } else {
                      run(row.id, "remove");
                    }
                  }}
                >
                  <Trash2 aria-hidden />
                </Button>
              </div>
            </div>
            <Field>
              <FieldLabel htmlFor={labelId}>Label</FieldLabel>
              <Input
                id={labelId}
                value={row.label}
                aria-describedby={issue ? issueId : undefined}
                aria-invalid={issue?.path === `${path}.label`}
                onChange={(event) =>
                  write(updateRow(items, { ...row, label: event.target.value }))
                }
              />
            </Field>
            {row.kind === "link" && (
              <>
                <MenuDestination
                  link={row}
                  pages={pages}
                  publication={publication}
                  site={site}
                  disabled={disabled}
                  change={(link, focusId) =>
                    write(updateRow(items, link), focusId)
                  }
                />
                {!parent && (purpose === "primary" || row.prominent) && (
                  <Label>
                    <Checkbox
                      disabled={disabled}
                      checked={row.prominent}
                      onCheckedChange={() => {
                        if (button && button.id !== row.id) {
                          confirm({ type: "replace", row, previous: button });
                        } else {
                          run(row.id, "button");
                        }
                      }}
                    />{" "}
                    Show as a button
                  </Label>
                )}
                {parent ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={full}
                    onClick={() => run(row.id, "out")}
                  >
                    <CornerUpLeft aria-hidden />
                    Move out of group
                  </Button>
                ) : (
                  groups.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {groups.map((group) => (
                        <Button
                          type="button"
                          key={group.id}
                          size="multiline"
                          variant="outline"
                          disabled={
                            row.prominent || group.links.length >= GROUP_LIMIT
                          }
                          onClick={() => run(row.id, { into: group.id })}
                        >
                          <CornerDownRight aria-hidden />
                          <span className="min-w-0 text-left">
                            Move into{" "}
                            {group.label || `group ${items.indexOf(group) + 1}`}
                          </span>
                        </Button>
                      ))}
                      {row.prominent && (
                        <p className="text-sm text-muted-foreground">
                          Turn off the button to move this link into a group.
                        </p>
                      )}
                    </div>
                  )
                )}
              </>
            )}
            {row.kind === "group" && (
              <>
                {row.links.map((link, i) => renderRow(link, i, row))}
                <Button
                  type="button"
                  variant="outline"
                  disabled={linkLimit || count >= GROUP_LIMIT}
                  onClick={() => add(createLink(crypto.randomUUID()), row)}
                >
                  <Plus aria-hidden />
                  Add link to group
                </Button>
                <p className="text-sm text-muted-foreground">
                  {count} of {GROUP_LIMIT} links
                </p>
              </>
            )}
            {issue && (
              <p id={issueId} className="text-sm text-destructive">
                {issue.message}
              </p>
            )}
          </div>
        </Item>
      </fieldset>
    );
  }

  return (
    <fieldset
      aria-label="Menu items"
      className="mt-4 grid min-w-0 gap-3"
      disabled={disabled}
    >
      <legend className="pb-2 font-medium">Menu items</legend>
      <p className="text-sm text-muted-foreground">
        Publish this menu on its own, or include it when you publish a page. The
        other menu won’t change.
      </p>
      <p className="text-sm text-muted-foreground">
        {items.length} of {limit} top-level items · {links.length} of{" "}
        {LINK_LIMIT} links · Up to {MAX_LABEL} characters per label
      </p>
      {shortcut && (
        <PageArrival
          href={shortcut.href}
          title={shortcut.title}
          arrival={
            shortcut.arrival?.refused || unsaved ? shortcut.arrival : null
          }
        />
      )}
      {problems
        .filter((problem) => !problem.path.includes("."))
        .map((problem) => (
          <p key={problem.message} className="text-sm text-destructive">
            {problem.message}
          </p>
        ))}
      {items.map((row, index) => renderRow(row, index))}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={full || linkLimit}
          onClick={() => add(createLink(crypto.randomUUID()))}
        >
          <Plus aria-hidden />
          Add link
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={full || linkLimit}
          onClick={() =>
            add({
              kind: "group",
              id: crypto.randomUUID(),
              label: "",
              links: [],
            })
          }
        >
          <Plus aria-hidden />
          Add group
        </Button>
      </div>
      <UndoRemoval
        label="Menu changes"
        message="Menu item removed."
        removalId={restored && !disabled ? undo?.row.id : undefined}
        onUndo={() => {
          if (restored && undo) {
            write(restored, undo.row.id);
            setUndo(undefined);
            announce("Menu item restored.");
          }
        }}
      />
      {question && (
        <ConfirmChange
          question={question}
          canKeep={
            question.type === "remove" &&
            items.length - 1 + question.group.links.length <= limit
          }
          accept={run}
          cancel={() => {
            setQuestion(null);
            requestAnimationFrame(() => origin.current?.focus());
          }}
        />
      )}
    </fieldset>
  );
}

export function NavigationItemsField({
  readOnly,
}: Pick<ArrayFieldClientProps, "readOnly">) {
  const { id } = useDocumentInfo();

  return <MenuEditor key={id ?? "new"} readOnly={readOnly} />;
}
