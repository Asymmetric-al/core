type GivingListLinkCase = {
  href: string;
  opens: boolean;
  page: string;
  publishable: boolean;
};

const CASES: readonly (Pick<GivingListLinkCase, "href" | "opens"> &
  Partial<GivingListLinkCase>)[] = [
  { href: "/#support-our-ministry", opens: true },
  { href: "#support-our-ministry", page: "/", opens: true },
  { href: "#support-our-ministry", opens: false },
  { href: "/home#support-our-ministry", opens: true },
  { href: "/home/#support-our-ministry", opens: true },
  { href: "/%68ome#support-our-ministry", opens: true },
  { href: "/index#support-our-ministry", opens: true },
  { href: "/index/#support-our-ministry", opens: true },
  { href: "/?utm_source=letter#support-our-ministry", opens: true },
  { href: "/home?utm_source=letter#support-our-ministry", opens: true },
  { href: "/about/..#support-our-ministry", opens: true },
  { href: "/./#support-our-ministry", opens: true },
  { href: "/home//#support-our-ministry", opens: true },
  { href: "https://HOST//#support-our-ministry", opens: true },
  { href: "https://HOST//index//#support-our-ministry", opens: true },
  { href: "/about//..#support-our-ministry", opens: false },
  { href: "/#support%2Dour-ministry", opens: true },
  { href: " /#support-our-ministry ", opens: true },
  { href: "https://HOST/#support-our-ministry", opens: true },
  { href: "https://HOST#support-our-ministry", opens: true },
  { href: "HTTPS://UPPER/#support-our-ministry", opens: true },
  { href: "https://HOST:443/#support-our-ministry", opens: true },
  { href: "https://HOST./#support-our-ministry", opens: true },
  { href: "http://HOST/#support-our-ministry", opens: true },
  { href: "https://HOST?ref=letter#support-our-ministry", opens: true },
  { href: "https://HOST/home#support-our-ministry", opens: true },
  { href: "https://HOST/index#support-our-ministry", opens: true },
  { href: "https:/home#support-our-ministry", opens: true },
  { href: "https:\\\\HOST\\#support-our-ministry", opens: true },
  { href: "/", opens: false },
  { href: "/#Support-Our-Ministry", opens: false },
  { href: "/#support-our-ministry-team", opens: false },
  { href: "/#staff#support-our-ministry", opens: false },
  { href: "/?to=%23support-our-ministry", opens: false },
  { href: "/about#support-our-ministry", opens: false },
  { href: "/Home#support-our-ministry", opens: false },
  { href: "/Index#support-our-ministry", opens: false },
  { href: "/%69ndex#support-our-ministry", opens: false },
  { href: "/%20home#support-our-ministry", opens: false },
  { href: "/home%2F#support-our-ministry", opens: false },
  { href: "https://HOST/about#support-our-ministry", opens: false },
  { href: "https://partner.example/#support-our-ministry", opens: false },
  { href: "https://HOST.partner.example/#support-our-ministry", opens: false },
  { href: "https://partner.example/HOST/#support-our-ministry", opens: false },
  {
    href: "https://HOST@partner.example/#support-our-ministry",
    opens: false,
    publishable: false,
  },
  {
    href: "https://partner@HOST/#support-our-ministry",
    opens: false,
    publishable: false,
  },
  {
    href: "https://HOST:99999/#support-our-ministry",
    opens: false,
    publishable: false,
  },
  { href: "mailto:office@HOST#support-our-ministry", opens: false },
];

export const GIVING_LIST_LINK_CASES: readonly GivingListLinkCase[] = CASES.map(
  (written) => ({ page: "/about", publishable: true, ...written }),
);

export function givingListHref(written: string, host: string): string {
  return written.replace("HOST", host).replace("UPPER", host.toUpperCase());
}
