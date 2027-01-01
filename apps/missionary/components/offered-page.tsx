"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { useLayoutEffect } from "react";

export function OfferedPageTitle({ title }: { title: string }) {
  useLayoutEffect(() => {
    const own = `${title} | Missionary Dashboard`;
    let given = document.title;

    const keep = () => {
      if (document.title && document.title !== own) {
        given = document.title;
        document.title = own;
      }
    };

    const observer = new MutationObserver(keep);
    observer.observe(document.head, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    keep();

    return () => {
      observer.disconnect();

      if (document.title === own) {
        document.title = given;
      }
    };
  }, [title]);

  return null;
}

export function PageNotFound() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <h1>Page not found</h1>
        </EmptyTitle>
        <EmptyDescription>
          This page may have moved. Check the address or return home.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <ButtonLink render={<Link href="/" />}>Return home</ButtonLink>
      </EmptyContent>
    </Empty>
  );
}
