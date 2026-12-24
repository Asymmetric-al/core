import { givableOrganizationFunds } from "@asym/api/donate/guest/giving-accepted";
import { TenantLink } from "@asym/auth/tenant-navigation";
import { buttonVariants } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import { cn } from "@asym/ui/lib/utils";

import { MissionariesLink } from "./missionaries-link";
import { SupportFragmentScroll } from "./support-fragment-scroll";

function NoGiftsHere() {
  return (
    <section
      aria-labelledby="support-our-ministry-heading"
      className="hidden border-t border-border bg-background py-16 group-target:block"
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
          Gifts to the organization can’t be made here right now.
        </p>
        <MissionariesLink />
      </div>
    </section>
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
