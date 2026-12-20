interface BreadcrumbListItemJsonLd {
  "@type": "ListItem";
  position: number;
  name: string;
  item: string;
}

interface BreadcrumbListJsonLd {
  "@context": "https://schema.org";
  "@type": "BreadcrumbList";
  itemListElement: BreadcrumbListItemJsonLd[];
}

function serializeJsonLd(value: BreadcrumbListJsonLd): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

interface BreadcrumbJsonLdProps {
  origin: string;
  items: {
    name: string;
    href: string;
  }[];
}

export function BreadcrumbJsonLd({ origin, items }: BreadcrumbJsonLdProps) {
  const baseOrigin = origin.replace(/\/+$/, "");

  const jsonLd: BreadcrumbListJsonLd = {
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
