import { acceptedGivingTargets } from "@asym/api/donate/guest/giving-accepted";
import { listPublicOrganizationFundsForHost } from "@asym/api/donate/public-organization-funds";
import { buttonVariants } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import { cn } from "@asym/ui/lib/utils";
import Link from "next/link";

export async function SupportOurMinistry({ host }: { host: string }) {
  const asked = host.trim();
  if (!asked) return null;

  const listed = await listPublicOrganizationFundsForHost(asked);
  if (listed.length === 0) return null;
  const accepted = await acceptedGivingTargets(
    asked,
    listed.map((fund) => ({ fund_id: fund.id })),
  );
  const funds = listed.filter((fund) => accepted.has(fund.id));
  if (funds.length === 0) return null;

  return (
    <section
      id="support-our-ministry"
      aria-labelledby="support-our-ministry-heading"
      className="border-t border-border bg-background py-16"
    >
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
                  <Link
                    href={`/checkout?fund_id=${encodeURIComponent(fund.id)}`}
                    aria-label={`Give to ${fund.name}`}
                    className={cn(
                      buttonVariants({ variant: "outline" }),
                      "mt-auto self-start",
                    )}
                  >
                    Give
                  </Link>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
