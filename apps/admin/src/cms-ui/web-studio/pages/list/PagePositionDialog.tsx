"use client";

import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import { Input } from "@asym/ui/components/shadcn/input";
import { useLayoutEffect, useRef, useState } from "react";

import { matchesQuery } from "../shared/page-tree-model";
import type { PageTreeNode } from "../shared/page-tree-model";

const PAGE_SIZE = budgetLimit("studio.listRows");

export function PagePositionDialog({
  page,
  placement,
  siblings,
  disabled,
  onChoose,
  onClose,
}: {
  page: PageTreeNode;
  placement: "before" | "after";
  siblings: readonly PageTreeNode[];
  disabled: boolean;
  onChoose: (sibling: PageTreeNode) => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const firstNew = useRef<HTMLButtonElement>(null);
  const needle = search.trim().toLowerCase();
  const index = siblings.findIndex((sibling) => sibling.id === page.id);
  const unchanged = siblings[placement === "before" ? index + 1 : index - 1];

  const choices = siblings.filter(
    (sibling) =>
      sibling.id !== page.id && matchesQuery(sibling, sibling.address, needle),
  );

  useLayoutEffect(() => {
    if (limit > PAGE_SIZE) {
      firstNew.current?.focus();
    }
  }, [limit]);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <DialogContent data-page-id={page.id} scrollable finalFocus={false}>
        <DialogHeader>
          <DialogTitle>
            <span className="wrap-anywhere">
              Move “{page.title}” {placement}…
            </span>
          </DialogTitle>
          <DialogDescription>
            Choose a page at the same level. Web addresses and menus stay the
            same.
          </DialogDescription>
        </DialogHeader>
        <Input
          type="search"
          aria-label="Search pages at this level"
          placeholder="Search by title or draft address"
          aria-description="Search by title or draft address"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setLimit(PAGE_SIZE);
          }}
        />
        <div className="flex min-w-0 flex-col gap-1">
          <p role="status" className="text-sm text-muted-foreground">
            <span aria-live="polite" aria-atomic="true">
              {choices.length === 0
                ? "No matching titles or draft addresses"
                : `${choices.length} ${choices.length === 1 ? "page" : "pages"} found`}
            </span>
          </p>
          {choices.slice(0, limit).map((sibling, offset) => (
            <Button
              ref={offset === limit - PAGE_SIZE ? firstNew : undefined}
              focusableWhenDisabled
              type="button"
              key={sibling.id}
              variant="outline"
              size="multiline"
              disabled={
                disabled || index === -1 || sibling.id === unchanged?.id
              }
              onClick={() => onChoose(sibling)}
            >
              <span className="grow text-left">
                {sibling.title}{" "}
                <span className="text-muted-foreground">{sibling.address}</span>
              </span>
            </Button>
          ))}
          {choices.length > limit ? (
            <Button
              type="button"
              variant="ghost"
              onClick={() => setLimit(limit + PAGE_SIZE)}
            >
              Show more pages
            </Button>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
