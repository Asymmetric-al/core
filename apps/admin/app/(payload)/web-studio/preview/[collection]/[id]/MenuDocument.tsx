import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { MENU_NAMES } from "@asym/lib/cms/public-menu";
import { MenuPreview } from "@asym/ui/components/public/navbar";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import type { SavedMenuPreview } from "@/src/cms/preview/saved-menu";
import { StudioOrganizationName } from "@/src/cms-ui/web-studio/shell/studio-organization-name";

const column = "mx-auto w-full max-w-5xl space-y-6 px-4 py-6 sm:px-6";

function aboutPreview(preview: SavedMenuPreview): string {
  const saved = "This preview is not public. It uses the last saved menu.";

  if (preview.status !== "ready") {
    return saved;
  }

  const ready = `${saved} Links to pages visitors can’t see are left out.`;

  return preview.items.length === 0
    ? ready
    : `${ready} You can check the addresses below without opening the links.`;
}

function MenuContents({ preview }: { preview: SavedMenuPreview }) {
  if (preview.status !== "ready") {
    return (
      <div className={column}>
        <Alert variant="warning">
          <AlertTitle>Preview unavailable</AlertTitle>
          <AlertDescription>
            {preview.status === "invalid"
              ? "Check the links in this menu, then save and try again."
              : "We couldn’t check which links visitors can see. Try again in a moment."}
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  if (preview.items.length === 0) {
    return (
      <p className={column}>
        Visitors won’t see any links from this menu right now.
      </p>
    );
  }

  return (
    <>
      <MenuPreview
        purpose={preview.purpose}
        items={preview.items}
        siteName={preview.siteName}
      />
      <section className={column}>
        <h2 className="font-semibold">Link destinations</h2>
        <dl className="divide-y divide-border">
          {preview.items.flatMap((item) => {
            const links = "items" in item ? item.items : [item];

            return links.map((link) => (
              <div
                className="grid gap-1 py-3 sm:grid-cols-2 sm:gap-4"
                key={`${link.prominent ? "action" : "link"}:${link.href}`}
              >
                <dt className="wrap-anywhere">
                  {"items" in item ? `${item.label} › ` : null}
                  {link.label}
                </dt>
                <dd className="wrap-anywhere text-muted-foreground">
                  {link.href}
                </dd>
              </div>
            ));
          })}
        </dl>
      </section>
    </>
  );
}

export function MenuDocument({
  id,
  preview,
}: {
  id: string;
  preview: SavedMenuPreview;
}) {
  return (
    <main className="min-h-dvh bg-background text-foreground">
      <div className={column}>
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <StudioOrganizationName className="w-fit max-w-full" />
            <h1 className="text-2xl font-semibold tracking-tight">
              {preview.status === "ready"
                ? MENU_NAMES[preview.purpose]
                : "Menu"}{" "}
              preview
            </h1>
          </div>
          <ButtonLink
            variant="outline"
            render={
              <Link
                href={`/web-studio/collections/navigation/${encodeURIComponent(id)}`}
              >
                Back to editor
              </Link>
            }
          />
        </header>
        <Alert variant="info" role="note">
          <AlertTitle>Private preview</AlertTitle>
          <AlertDescription>{aboutPreview(preview)}</AlertDescription>
        </Alert>
      </div>
      <MenuContents preview={preview} />
    </main>
  );
}
