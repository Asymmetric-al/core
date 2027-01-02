import { Fragment } from "react";

import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "../shadcn/breadcrumb";

import type { ReactElement, ReactNode } from "react";

export type PageTrailItem = {
  readonly path: string;
  readonly title: string;
};

export type PageTrailLinkProps = {
  href: string;
  className?: string;
  children: ReactNode;
};

export type PageTrailProps = {
  items: readonly PageTrailItem[];
  currentTitle: string;
  renderLink?: (props: PageTrailLinkProps) => ReactElement;
  className?: string;
};

export function PageTrail({
  items,
  currentTitle,
  renderLink,
  className,
}: PageTrailProps) {
  if (items.length === 0) {
    return null;
  }

  return (
    <Breadcrumb aria-label="Breadcrumb" className={className}>
      <BreadcrumbList>
        {items.map((item) => (
          <Fragment key={item.path}>
            <BreadcrumbItem className="min-w-0">
              <span className="min-w-0 wrap-anywhere">
                {renderLink ? (
                  <BreadcrumbLink
                    href={item.path}
                    render={({ children, className: linkClassName }) =>
                      renderLink({
                        href: item.path,
                        className: linkClassName,
                        children,
                      })
                    }
                  >
                    {item.title}
                  </BreadcrumbLink>
                ) : (
                  <BreadcrumbLink href={item.path}>{item.title}</BreadcrumbLink>
                )}
              </span>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
          </Fragment>
        ))}
        <BreadcrumbItem className="min-w-0">
          <span className="min-w-0 wrap-anywhere">
            <BreadcrumbPage>{currentTitle}</BreadcrumbPage>
          </span>
        </BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  );
}
