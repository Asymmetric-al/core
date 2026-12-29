import { TenantLink as Link } from "@asym/auth/tenant-navigation";

import type { ReactNode } from "react";

interface FooterLink {
  label: string;
  href: string;
}

interface FooterSection {
  title: string;
  links: FooterLink[];
}

function HeartIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
    </svg>
  );
}

const legalLinks = [
  { label: "Privacy Policy", href: "/privacy" },
  { label: "Terms of Service", href: "/terms" },
  { label: "Cookie Policy", href: "/cookies" },
  { label: "Source & License", href: "/help/about" },
];

const FOOTER_LINK_CLASS =
  "hover:text-invert-foreground transition-colors touch-target inline-flex items-center gap-2";

export function FooterHeading({ children }: { children: ReactNode }) {
  return (
    <h2 className="mb-3 text-sm font-semibold wrap-anywhere text-invert-foreground">
      {children}
    </h2>
  );
}

export function FooterLinkSection({ title, links }: FooterSection) {
  return (
    <div data-footer-part="links" className="min-w-0 lg:basis-1/5">
      <FooterHeading>{title}</FooterHeading>
      <ul className="text-sm font-medium text-invert-foreground/85">
        {links.map((link) => (
          <li key={link.href + link.label}>
            {link.href.startsWith("/") ? (
              <Link href={link.href} className={FOOTER_LINK_CLASS}>
                {link.label}
              </Link>
            ) : (
              <a href={link.href} className={FOOTER_LINK_CLASS}>
                {link.label}
              </a>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function siteInitials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => {
      const first = word.codePointAt(0);

      return first === undefined ? "" : String.fromCodePoint(first);
    })
    .join("")
    .toUpperCase();
}

export function FooterBrand({
  name,
  shortName = siteInitials(name),
}: {
  name: string;
  shortName?: string;
}) {
  return (
    <div data-footer-part="brand" className="flex min-w-0 items-center gap-2">
      <div
        aria-hidden="true"
        className="size-8 shrink-0 bg-invert-foreground text-invert rounded-lg flex items-center justify-center font-semibold text-sm"
      >
        {shortName}
      </div>
      <span className="min-w-0 font-semibold text-lg tracking-tight wrap-anywhere">
        {name}
      </span>
    </div>
  );
}

export function FooterCredit() {
  return (
    <a
      data-footer-part="credit"
      href="https://asymmetric.al/"
      target="_blank"
      rel="noopener noreferrer"
      className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-invert-foreground/75 hover:text-invert-foreground transition-colors touch-target"
    >
      Made with{" "}
      <HeartIcon className="size-3 text-invert-foreground fill-current" /> by
      Asymmetric.al
    </a>
  );
}

const DEFAULT_CREDIT = <FooterCredit />;

export function CoreFooterIntroduction() {
  return (
    <p
      data-footer-part="introduction"
      className="text-invert-foreground/75 text-sm leading-relaxed max-w-xs"
    >
      Explore missionary profiles, follow ministry updates and manage your
      giving.
    </p>
  );
}

export function Footer({
  menu,
  brand,
  giving,
  credit = DEFAULT_CREDIT,
}: {
  menu?: ReactNode;
  brand?: ReactNode;
  giving?: ReactNode;
  credit?: ReactNode;
}) {
  return (
    <footer className="bg-invert text-invert-foreground py-12 sm:py-16 lg:py-24 border-t border-invert-foreground/5">
      <div className="container-responsive">
        <div className="mb-12 flex flex-col gap-8 lg:mb-16 lg:gap-10">
          {brand}
          <div className="flex flex-col gap-8 empty:hidden lg:flex-row lg:items-start lg:gap-12">
            {menu}
            {giving}
          </div>
        </div>

        <div className="pt-8 sm:pt-12 border-t border-invert-foreground/5 flex flex-col sm:flex-row items-center justify-between gap-4 sm:gap-6">
          {credit}
          <div className="flex flex-wrap justify-center gap-4 sm:gap-8 text-xs font-semibold uppercase tracking-widest text-invert-foreground/75">
            {legalLinks.map((link) => (
              <Link
                key={link.label}
                href={link.href}
                className="hover:text-invert-foreground transition-colors touch-target"
              >
                {link.label}
              </Link>
            ))}
          </div>
        </div>
      </div>
    </footer>
  );
}
