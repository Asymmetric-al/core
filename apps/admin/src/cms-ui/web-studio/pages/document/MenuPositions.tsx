import { MENU_NAMES } from "@asym/lib/cms/public-menu";
import { buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";

import { Link } from "../../routing";
import { useMenuPlacements } from "../../navigation/document/menu-placements";

import type { MenuPosition } from "../../navigation/document/menu-placements";

function placementText({ live, draft }: MenuPosition) {
  if (live === null) {
    return draft
      ? "In the draft. We couldn’t check the live menu."
      : "Outside the draft. We couldn’t check the live menu.";
  }

  if (live) {
    return draft ? "Live" : "Live, removed from the draft";
  }

  return draft ? "In the draft, not published yet" : "Not included";
}

export function MenuPositions({
  menus,
  pageId,
}: {
  menus: MenuPosition[];
  pageId: string;
}) {
  const absent = menus.every(
    (position) => position.live === false && !position.draft,
  );

  return (
    <div className="grid gap-2 text-sm">
      {absent && <p>Not in a menu</p>}
      {menus.map((position) => {
        const { id, purpose, draft, label } = position;
        const name = MENU_NAMES[purpose];
        const action = draft ? "Show in the menu" : "Add to a menu";

        const duplicate = menus.some(
          (other) => other.id !== id && other.purpose === purpose,
        );

        const title = duplicate ? `${name} — ${label}` : name;

        return (
          <div
            key={id}
            className="flex flex-wrap items-center justify-between gap-2"
          >
            <span className="min-w-0 wrap-anywhere">
              <strong>{title}</strong>
              {absent ? null : <> · {placementText(position)}</>}
            </span>
            <Link
              className={buttonVariants({ size: "sm", variant: "outline" })}
              href={`/web-studio/collections/navigation/${id}?${draft ? "showPage" : "addPage"}=${pageId}`}
              aria-label={`${action} — ${title}`}
            >
              {action}
            </Link>
          </div>
        );
      })}
      {menus.length === 0 && (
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

export function PageMenus({
  siteId,
  pageId,
}: {
  siteId: string;
  pageId: string;
}) {
  const query = useMenuPlacements(siteId, pageId);

  return (
    <Card role="region" aria-label="Where visitors find this page">
      <CardHeader>
        <CardTitle>Where visitors find this page</CardTitle>
      </CardHeader>
      <CardContent>
        {query.isError && (
          <p>We couldn’t check the menus. Reload the page to try again.</p>
        )}
        {!query.isError &&
          (query.isFetching || !query.data ? (
            <p>Checking menus…</p>
          ) : (
            <MenuPositions pageId={pageId} menus={query.data.menus} />
          ))}
      </CardContent>
    </Card>
  );
}
