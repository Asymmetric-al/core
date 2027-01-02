import { SITE_DESTINATIONS } from "@asym/lib/cms/public-menu";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@asym/ui/components/shadcn/dialog";
import { Field, FieldLabel } from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@asym/ui/components/shadcn/input-group";
import { SearchIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { runDetached } from "../../../../../lib/detached";
import { buildPageAddressMap } from "../../../../cms/page-address";
import { useSitePages } from "../../pages/shared/use-site-pages";
import { applyPageTitle, changeDestination, pageWarning } from "./menu-editor";

import type { PagePublication } from "../../collections/shared/list-workspace/page-publication";
import type { MenuLink, MenuPage } from "./menu-editor";

const PAGE_LIMIT = 100;

type PageChoice = MenuPage & { name: string; address: string | null };

export function useMenuPages(site: string | null) {
  const { data, isError, isFetching, isPending, refetch } = useSitePages(site);

  const choices = useMemo<PageChoice[] | null>(() => {
    if (!data) {
      return null;
    }

    const addresses = buildPageAddressMap(data);

    return data
      .map(({ id, title, untitled }) => ({
        id,
        title: untitled ? "" : title,
        name: untitled ? "Untitled page" : title,
        address: addresses.get(id.toLowerCase()) ?? null,
      }))
      .sort(
        (first, second) =>
          first.name.localeCompare(second.name) ||
          (first.address ?? "").localeCompare(second.address ?? ""),
      );
  }, [data]);

  return { choices, isError, isFetching, isPending, refetch };
}

type MenuPages = ReturnType<typeof useMenuPages>;

const addressText = (page: PageChoice) => page.address ?? "Address unavailable";

function PageChoices({
  pages: { choices, isError, isPending },
  choose,
}: {
  pages: MenuPages;
  choose: (page: MenuPage) => void;
}) {
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(PAGE_LIMIT);
  const list = useRef<HTMLDivElement>(null);
  const wanted = search.trim().toLowerCase();

  const found = (choices ?? []).filter(
    (page) =>
      page.name.toLowerCase().includes(wanted) ||
      page.address?.toLowerCase().includes(wanted),
  );

  const count = found.length === 1 ? "1 page" : `${found.length} pages`;

  const empty = wanted
    ? "No pages match this search."
    : "This website has no pages yet.";

  function showMore() {
    flushSync(() => setLimit(limit + PAGE_LIMIT));
    list.current?.querySelectorAll("button")[limit]?.focus();
  }

  return (
    <>
      <InputGroup>
        <InputGroupAddon align="inline-start">
          <SearchIcon aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          value={search}
          aria-label="Search by title or address"
          placeholder="Search by title or address"
          onChange={(event) => {
            setSearch(event.target.value);
            setLimit(PAGE_LIMIT);
          }}
        />
      </InputGroup>
      {isError && (
        <p role="alert">
          We couldn’t load the pages. Close this window and try again.
        </p>
      )}
      {isPending && <p>Loading pages…</p>}
      <p role="status" className="text-sm text-muted-foreground">
        {choices && (found.length > 0 ? count : empty)}
      </p>
      <div ref={list} className="grid gap-1 overflow-y-auto">
        {found.slice(0, limit).map((page) => (
          <Button
            type="button"
            key={page.id}
            variant="ghost"
            size="multiline"
            onClick={() => choose(page)}
          >
            <span className="grid w-full min-w-0 text-left text-pretty">
              <span>{page.name}</span>{" "}
              <span className="text-muted-foreground">{addressText(page)}</span>
            </span>
          </Button>
        ))}
        {found.length > limit && (
          <Button type="button" variant="outline" onClick={showMore}>
            Show more pages
          </Button>
        )}
      </div>
    </>
  );
}

const destinations = [
  { label: "Page", value: "page" },
  ...SITE_DESTINATIONS,
  { label: "Web address", value: "web" },
];

export function MenuDestination({
  link,
  site,
  change,
  pages,
  publication,
  disabled,
}: {
  link: MenuLink;
  site: string | null;
  change: (link: MenuLink, focusId?: string) => void;
  pages: MenuPages;
  publication: PagePublication;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const current = pages.choices?.find((page) => page.id === link.page);
  const value = link.sitePath ?? (link.href === null ? "page" : "web");
  const id = `destination-${link.id}`;
  const unavailable = Boolean(link.page && pages.choices && !current);
  const unavailableId = `${id}-unavailable`;
  const warning = link.page ? pageWarning(publication, link.page) : null;
  const visited = link.page ? publication.paths?.[link.page] : null;

  return (
    <>
      <Field>
        <FieldLabel htmlFor={id}>Destination</FieldLabel>
        <Select
          items={destinations}
          disabled={disabled}
          value={value}
          onValueChange={(next) => {
            if (next === null || next === value) {
              return;
            }

            if (next === "page") {
              change({ ...changeDestination(link, { href: "" }), href: null });
            } else if (next === "web") {
              change(changeDestination(link, { href: "" }));
            } else {
              change(changeDestination(link, { sitePath: next }));
            }
          }}
        >
          <SelectTrigger id={id} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {destinations.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      {value === "web" && (
        <>
          <Field>
            <FieldLabel htmlFor={`web-${link.id}`}>Web address</FieldLabel>
            <Input
              id={`web-${link.id}`}
              value={link.href ?? ""}
              placeholder="https://"
              inputMode="url"
              onChange={(event) =>
                change({ ...link, href: event.target.value })
              }
            />
          </Field>
          <Label>
            <Checkbox
              checked={link.openInNewTab}
              disabled={disabled}
              onCheckedChange={(openInNewTab) =>
                change({ ...link, openInNewTab })
              }
            />{" "}
            Open in a new tab
          </Label>
        </>
      )}
      {value === "page" && (
        <div className="grid min-w-0 gap-2 text-sm">
          {current && (
            <p className="wrap-anywhere">
              {current.name} · {addressText(current)}
            </p>
          )}
          {current?.address && visited && visited !== current.address && (
            <p className="text-muted-foreground wrap-anywhere">
              Visitors get {visited} until the new address is published.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Dialog
              open={open}
              onOpenChange={(next) => {
                setOpen(next);

                if (next) {
                  runDetached(pages.refetch());
                }
              }}
            >
              <DialogTrigger
                render={
                  <Button
                    type="button"
                    variant="outline"
                    disabled={disabled || !site}
                    aria-describedby={unavailable ? unavailableId : undefined}
                  >
                    {link.page ? "Change page" : "Choose a page"}
                  </Button>
                }
              />
              <DialogContent scrollable>
                <DialogHeader>
                  <DialogTitle>Choose a page</DialogTitle>
                  <DialogDescription>
                    Pages on this website, in title order.
                  </DialogDescription>
                </DialogHeader>
                {site && open && (
                  <PageChoices
                    pages={pages}
                    choose={(page) => {
                      change(changeDestination(link, { page }));
                      setOpen(false);
                    }}
                  />
                )}
              </DialogContent>
            </Dialog>
            {current?.title && link.label !== current.title && (
              <Button
                type="button"
                variant="outline"
                onClick={() => change(applyPageTitle(link, current), link.id)}
              >
                Use the page’s title
              </Button>
            )}
          </div>
          {!site && <p>Choose a website first.</p>}
          {link.page && pages.isPending && (
            <p>Loading the page’s title and address…</p>
          )}
          {unavailable && (
            <p id={unavailableId} className="text-destructive">
              This page is unavailable on this website. Choose another page or
              remove this link.
            </p>
          )}
          {link.page && pages.isError && (
            <p>
              We couldn’t load the page’s title and address. Reload to try
              again.
            </p>
          )}
          {warning && <p className="text-muted-foreground">{warning}</p>}
        </div>
      )}
    </>
  );
}
