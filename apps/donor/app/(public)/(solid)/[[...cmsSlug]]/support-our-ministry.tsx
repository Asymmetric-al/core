import { givableOrganizationFunds } from "@asym/api/donate/guest/giving-accepted";
import { TenantLink } from "@asym/auth/tenant-navigation";
import { buttonVariants } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { cn } from "@asym/ui/lib/utils";

import { NoGiftsHere } from "./no-gifts-here";
import { RELEASE_GIVING_ID } from "./release-landmarks";
import { SupportFragmentScroll } from "./support-fragment-scroll";

export function SupportOurMinistryLoading() {
  return (
    <div
      aria-hidden="true"
      className="hidden min-h-svh border-t border-border bg-background py-16 not-noscript:group-target:block"
    >
      <div className="container mx-auto max-w-5xl px-6">
        <Skeleton className="h-9 w-72 max-w-full" />
        <Skeleton className="mt-3 h-6 w-full max-w-2xl" />
      </div>
    </div>
  );
}

export async function SupportOurMinistry({
  host,
  readFunds = givableOrganizationFunds,
}: {
  host: string;
  readFunds?: typeof givableOrganizationFunds;
}) {
  const asked = host.trim();

  if (!asked) {
    return null;
  }

  const funds = await readFunds(asked);

  if (funds.length === 0) {
    return <NoGiftsHere />;
  }

  return (
    <section
      id={RELEASE_GIVING_ID}
      aria-labelledby="support-our-ministry-heading"
      className="border-t border-border bg-background py-16"
    >
      <SupportFragmentScroll />
      <div className="container mx-auto max-w-5xl px-6">
        <h2
          id="support-our-ministry-heading"
          className="text-3xl font-semibold tracking-tight text-foreground text-balance"
        >
          Support our ministry
        </h2>
        <p className="mt-3 max-w-2xl text-muted-foreground text-pretty">
          Give to the organization’s own work as well as to its missionaries.
        </p>
        <ul className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {funds.map((fund) => (
            <li key={fund.id} className="min-w-0">
              <Card className="h-full">
                <CardContent className="flex h-full flex-col gap-3 p-6">
                  <h3 className="text-lg font-semibold text-foreground break-words">
                    {fund.name}
                  </h3>
                  {fund.publicNote ? (
                    <p className="text-sm text-muted-foreground break-words">
                      {fund.publicNote}
                    </p>
                  ) : null}
                  <TenantLink
                    href={`/checkout?fund_id=${encodeURIComponent(fund.id)}`}
                    aria-label={`Give to ${fund.name}`}
                    className={cn(
                      buttonVariants({ variant: "outline" }),
                      "mt-auto self-start",
                    )}
                  >
                    Give
                  </TenantLink>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
