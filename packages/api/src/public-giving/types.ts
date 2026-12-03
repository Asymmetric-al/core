/** Public-safe subset of a joined `Profile` row. */
export interface RawProfileForPublic {
  tagline: string | null;
  story: string | null;
  photo_url: string | null;
}
