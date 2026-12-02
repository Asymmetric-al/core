import { buttonVariants } from "@asym/ui/components/shadcn/button";
import Link from "next/link";

import { WhereWeWorkContent } from "./where-we-work-client";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Where we work",
  description: "Explore the countries and communities served by our workers.",
};

export default function WhereWeWorkPage() {
  return (
    <div className="w-full pt-16">
      <header className="container-responsive flex flex-wrap items-center justify-between gap-3 py-4">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          Where we work
        </h1>
        <Link href="/workers" className={buttonVariants({ variant: "link" })}>
          Missionary directory
        </Link>
      </header>
      <WhereWeWorkContent />
    </div>
  );
}
