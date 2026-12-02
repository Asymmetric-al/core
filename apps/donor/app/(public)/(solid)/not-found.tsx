import { buttonVariants } from "@asym/ui/components/shadcn/button";
import { Empty, EmptyHeader } from "@asym/ui/components/shadcn/empty";
import Link from "next/link";

export default function PublicPageNotFound() {
  return (
    <div className="container-responsive flex min-h-96 pt-24">
      <Empty>
        <EmptyHeader>
          <h1 className="text-3xl font-semibold tracking-tight">
            Page not found
          </h1>
          <p className="text-muted-foreground">
            This page may have moved or may no longer be available.
          </p>
        </EmptyHeader>
        <div className="flex flex-wrap justify-center gap-2">
          <Link href="/" className={buttonVariants()}>
            Return home
          </Link>
          <Link
            href="/workers"
            className={buttonVariants({ variant: "outline" })}
          >
            Missionary directory
          </Link>
        </div>
      </Empty>
    </div>
  );
}
