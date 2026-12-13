/** Lower-case, hyphenated address suggested from a title. */
export function slugFromTitle(title: string): string {
  return title
    .normalize("NFKD")
    .replaceAll(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "");
}
