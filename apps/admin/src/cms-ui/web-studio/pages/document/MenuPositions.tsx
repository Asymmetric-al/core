import { MENU_NAMES } from "@asym/lib/cms/public-menu";
import {
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbSeparator,
} from "@asym/ui/components/shadcn/breadcrumb";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import { focusOn, useFocusHandoff, useLoadRetry } from "@asym/ui/hooks";
import { useEffect, useRef } from "react";

import { usePagePublication } from "../../collections/shared/list-workspace/page-publication";
import {
  isHiddenFromVisitors,
  pageWarning,
} from "../../navigation/document/menu-editor";
import {
  FROM_MENU,
  useMenuPlacements,
} from "../../navigation/document/menu-placements";
import { Link, useSearchParams } from "../../routing";

import type { PagePublication } from "../../collections/shared/list-workspace/page-publication";
import type {
  MenuPlace,
  MenuPosition,
} from "../../navigation/document/menu-placements";
import type { RefObject } from "react";

const PURPOSES = ["primary", "footer"] as const;

const actionId = (menuId: string) => `menu-action-${menuId}`;

function samePlaces(first: readonly MenuPlace[], second: readonly MenuPlace[]) {
  return (
    first.length === second.length &&
    first.every(
      ({ group, label }, index) =>
        group === second[index]?.group && label === second[index].label,
    )
  );
}

function readPosition(position: MenuPosition, hidden: boolean) {
  const { live, draft, livePlaces, draftPlaces } = position;

  if (live && draft && (!livePlaces || samePlaces(livePlaces, draftPlaces))) {
    return {
      text: "Live",
      trails: [{ name: "Live and draft", places: draftPlaces }],
    };
  }

  const trails = [
    { name: "Live", places: livePlaces ?? [] },
    { name: "Draft", places: draftPlaces },
  ];

  if (draft === null) {
    return {
      text:
        live === null
          ? "We couldn’t check the live menu or every link in the draft."
          : `${live ? "Live." : "Outside the live menu."} We couldn’t check every link in the draft.`,
      trails,
    };
  }

  if (live === null) {
    return {
      text: draft
        ? "In the draft. We couldn’t check the live menu."
        : "No link found in the draft. We couldn’t check the live menu.",
      trails,
    };
  }

  if (live) {
    return {
      text: draft
        ? "The live and draft links differ."
        : "Live. No link found in the draft.",
      trails,
    };
  }

  if (!draft) {
    return { text: "No link found in this menu.", trails };
  }

  return {
    text: hidden
      ? "In the draft, hidden from visitors"
      : "In the draft. Visitors don’t see this link in the menu now.",
    trails,
  };
}

function Trail({
  menu,
  name,
  place: { group, label },
}: {
  menu: string;
  name: string;
  place: MenuPlace;
}) {
  return (
    <BreadcrumbList aria-label={`${menu}, ${name.toLowerCase()}`}>
      <BreadcrumbItem>{menu}</BreadcrumbItem>
      <BreadcrumbSeparator />
      {group !== null && (
        <>
          <BreadcrumbItem className="min-w-0">
            <span className="wrap-anywhere">{group || "Untitled group"}</span>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
        </>
      )}
      <BreadcrumbItem className="min-w-0">
        <span className="text-foreground wrap-anywhere">
          {label || "Untitled link"}
        </span>
      </BreadcrumbItem>
    </BreadcrumbList>
  );
}

function rememberMenu(menuId: string) {
  const url = new URL(window.location.href);

  url.searchParams.set(FROM_MENU, menuId);
  window.history.replaceState(window.history.state, "", url);
}

export function MenuPositions({
  menus,
  pageId,
  publication,
}: {
  menus: MenuPosition[];
  pageId: string;
  publication: PagePublication;
}) {
  const absent = menus.every(
    (position) => position.live === false && position.draft === false,
  );

  const missing = PURPOSES.find((purpose) =>
    menus.every((menu) => menu.purpose !== purpose),
  );

  const hidden = isHiddenFromVisitors(publication, pageId);

  const warning =
    publication.status !== "loading" &&
    menus.some((position) => position.draftPlaces.length > 0 && !position.live)
      ? pageWarning(publication, pageId)
      : null;

  return (
    <div className="grid gap-4 text-sm">
      {absent && <p>No link to this page was found in a menu.</p>}
      {menus.map((position) => {
        const { id, purpose, draftPlaces, label } = position;
        const name = MENU_NAMES[purpose];
        const [draftPlace] = draftPlaces;

        const hasHome =
          draftPlaces.some((place) => place.home) ||
          position.livePlaces?.some((place) => place.home);

        const action = draftPlace ? "Show in the menu" : "Add to a menu";

        const request = new URLSearchParams(
          draftPlace
            ? { showPage: pageId, showLink: draftPlace.id }
            : { addPage: pageId },
        );

        const duplicate = menus.some(
          (other) => other.id !== id && other.purpose === purpose,
        );

        const title = duplicate ? `${name} — ${label}` : name;
        const { text, trails } = readPosition(position, hidden);

        return (
          <div key={id} className="grid gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="min-w-0 wrap-anywhere">
                <strong>{title}</strong>
                {!absent && (
                  <>
                    {" · "}
                    <span>{text}</span>
                  </>
                )}
              </p>
              {(!position.draftUnchecked || draftPlace) && (
                <Link
                  id={actionId(id)}
                  className={buttonVariants({ size: "sm", variant: "outline" })}
                  href={`/web-studio/collections/navigation/${id}?${request}`}
                  aria-label={`${action} — ${title}`}
                  onClick={() => rememberMenu(id)}
                >
                  {action}
                </Link>
              )}
            </div>
            {hasHome && <p>The Home link in this menu opens this page.</p>}
            {trails.map(
              (trail) =>
                trail.places.length > 0 && (
                  <div key={trail.name} className="grid gap-1">
                    <p className="font-medium">{trail.name}</p>
                    {trail.places.map((place, index) => (
                      <Trail
                        key={`${index}-${place.label}`}
                        menu={title}
                        name={trail.name}
                        place={place}
                      />
                    ))}
                  </div>
                ),
            )}
          </div>
        );
      })}
      {warning && <p className="text-muted-foreground">{warning}</p>}
      {menus.length > 0 && missing && (
        <p>This website has no {MENU_NAMES[missing].toLowerCase()} yet.</p>
      )}
      {missing && (
        <Link
          className="underline"
          href="/web-studio/collections/navigation/create"
        >
          Create a menu
        </Link>
      )}
    </div>
  );
}

function useReturnFocus(card: RefObject<HTMLElement | null>, ready: boolean) {
  const from = useSearchParams().get(FROM_MENU);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const url = new URL(window.location.href);

      if (!ready || !from || url.searchParams.get(FROM_MENU) !== from) {
        return;
      }

      url.searchParams.delete(FROM_MENU);
      window.history.replaceState(window.history.state, "", url);

      if (document.activeElement === document.body) {
        const action = card.current?.querySelector<HTMLElement>(
          `#${CSS.escape(actionId(from))}`,
        );

        (action ?? card.current)?.focus();
      }
    });

    return () => cancelAnimationFrame(frame);
  }, [card, from, ready]);
}

export function PageMenus({
  siteId,
  pageId,
}: {
  siteId: string;
  pageId: string;
}) {
  const card = useRef<HTMLDivElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const positionsView = useFocusHandoff(() => focusOn(card.current));
  const query = useMenuPlacements(siteId, pageId);
  const publication = usePagePublication([{ id: pageId, updatedAt: null }]);
  const isChecking = query.isFetching || publication.status === "loading";

  const isPublicationKnown =
    publication.status !== "loading" ||
    publication.states[pageId] !== undefined;

  useReturnFocus(card, !isChecking);

  const partlyUnchecked = query.data?.menus.some(({ live }) => live === null)
    ? "We couldn’t check every live menu."
    : query.data?.menus.some(
        ({ draft, draftUnchecked }) => draft === null && !draftUnchecked,
      ) && "We couldn’t check every draft.";

  const { failureView, ...readAgain } = useLoadRetry({
    retryRef: retryButton,
    error: query.error ?? partlyUnchecked,
    loading: query.isFetching,
    onRetry: query.refetch,
    landing: () => card.current,
  });

  const hasFailed = readAgain.error !== null;
  const checked = query.error ? undefined : query.data;
  const hasPositions = checked !== undefined && isPublicationKnown;

  return (
    <Card
      ref={card}
      role="region"
      tabIndex={-1}
      aria-label="Where visitors find this page"
      aria-busy={isChecking}
    >
      <CardHeader>
        <CardTitle>Where visitors find this page</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        {hasPositions && (
          <div ref={positionsView}>
            <MenuPositions
              pageId={pageId}
              menus={checked.menus}
              publication={publication}
            />
          </div>
        )}
        {!hasPositions && !hasFailed && <p>Checking menus…</p>}
        {hasFailed && (
          <div
            ref={failureView}
            className="grid justify-items-start gap-2 text-sm"
          >
            <p key={readAgain.failedRetries} role="alert">
              {readAgain.error instanceof Error
                ? "We couldn’t check the menus."
                : readAgain.error}
            </p>
            <Button
              ref={retryButton}
              type="button"
              variant="outline"
              size="sm"
              disabled={readAgain.retrying}
              focusableWhenDisabled
              onClick={readAgain.retry}
            >
              {readAgain.retrying ? "Checking…" : "Check again"}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
