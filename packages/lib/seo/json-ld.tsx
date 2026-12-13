function serializeJsonLd(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

interface BreadcrumbJsonLdProps {
  origin: string;
  items: Array<{
    name: string;
    href: string;
  }>;
}

export function BreadcrumbJsonLd({ origin, items }: BreadcrumbJsonLdProps) {
  const baseOrigin = origin.replace(/\/+$/, "");

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: `${baseOrigin}${item.href}`,
    })),
  };

  return <script type="application/ld+json">{serializeJsonLd(jsonLd)}</script>;
}
