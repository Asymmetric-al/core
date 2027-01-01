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
import { useConfig } from "@payloadcms/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import {
  applyPageTitle,
  changeDestination,
  pageWarning,
  sitePageChoices,
} from "./menu-editor";

import type { PagePublication } from "../../collections/shared/list-workspace/page-publication";
import type { MenuLink, MenuPage } from "./menu-editor";

export function useSitePages(
  site: string | null,
  selection: number | string[],
) {
  const {
    config: {
      routes: { api },
    },
  } = useConfig();

  return useQuery({
    queryKey: ["web-studio", "menu-pages", api, site, selection],
    enabled: Boolean(site && (!Array.isArray(selection) || selection.length)),
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const options = new URLSearchParams({
        "where[site][equals]": site ?? "",
        "select[title]": "true",
        "select[slug]": "true",
        "select[site]": "true",
        depth: "0",
        draft: "true",
        sort: "title,id",
      });

      if (Array.isArray(selection)) {
        options.set("where[id][in]", selection.join(","));
        options.set("limit", String(selection.length));
      } else {
        options.set("page", String(selection));
        options.set("limit", "10");
      }

      const response = await fetch(`${api}/pages?${options}`, {
        signal,
        cache: "no-store",
        credentials: "include",
      });

      if (!response.ok) {
        throw new Error("We couldn’t load the pages.");
      }

      return sitePageChoices(site).parse(await response.json());
    },
  });
}

function PageChoices({
  site,
  choose,
}: {
  site: string;
  choose: (page: MenuPage) => void;
}) {
  const [number, setNumber] = useState(1);
  const pages = useSitePages(site, number);

  return (
    <>
      {pages.isError && (
        <p role="alert">
          We couldn’t load the pages. Close this window and try again.
        </p>
      )}
      {pages.isPending && <p>Loading pages…</p>}
      {pages.data?.docs.length === 0 && (
        <p>There are no available pages in this list.</p>
      )}
      <div className="grid gap-1 overflow-y-auto">
        {pages.data?.docs.map((page) => (
          <Button
            type="button"
            key={page.id}
            variant="ghost"
            size="multiline"
            onClick={() => choose(page)}
          >
            <span className="grid w-full min-w-0 text-left text-pretty">
              <span>{page.title || "Untitled page"}</span>{" "}
              <span className="text-muted-foreground">{page.slug}</span>
            </span>
          </Button>
        ))}
      </div>
      {(number > 1 || pages.data?.hasNextPage) && (
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={number === 1}
            onClick={() => setNumber(number - 1)}
          >
            Previous
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!pages.data?.hasNextPage}
            onClick={() => setNumber(number + 1)}
          >
            Next
          </Button>
        </div>
      )}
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
  change: (link: MenuLink) => void;
  pages: ReturnType<typeof useSitePages>;
  publication: PagePublication;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const current = pages.data?.docs.find((page) => page.id === link.page);
  const value = link.sitePath ?? (link.href === null ? "page" : "web");
  const id = `destination-${link.id}`;
  const warning = link.page ? pageWarning(publication, link.page) : null;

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
              {current.title} · {current.slug}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Dialog open={open} onOpenChange={setOpen}>
              <DialogTrigger
                render={
                  <Button
                    type="button"
                    variant="outline"
                    disabled={disabled || !site}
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
                    site={site}
                    choose={(page) => {
                      change(changeDestination(link, { page }));
                      setOpen(false);
                    }}
                  />
                )}
              </DialogContent>
            </Dialog>
            {current && link.label !== current.title && (
              <Button
                type="button"
                variant="outline"
                onClick={() => change(applyPageTitle(link, current))}
              >
                Use the page’s title
              </Button>
            )}
          </div>
          {!site && <p>Choose a website first.</p>}
          {link.page && pages.data && !current && (
            <p>
              This page is unavailable on this website. Choose another page or
              remove this link.
            </p>
          )}
          {link.page && pages.isError && (
            <p>We couldn’t load the page title. Reload to try again.</p>
          )}
          {warning && <p className="text-muted-foreground">{warning}</p>}
        </div>
      )}
    </>
  );
}
