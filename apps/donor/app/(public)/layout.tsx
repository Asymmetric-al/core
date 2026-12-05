import { Footer } from "@asym/ui/components/public/footer";
import { Suspense } from "react";

import { FooterPortalSection } from "./website-portal-link";

/**
 * Chrome shared by every public route.
 *
 * The `<Navbar>` lives in the `(solid)` group layout because its variant has
 * to be a static prop — see that file. The route view-transition wrapper lives
 * in the group's `template.tsx` because a template gets its remount key from
 * the framework, which removes the last `usePathname()` read from the
 * prerendered public tree.
 *
 * Keep this layout free of request reads: everything here lands in the static
 * shell of every public route.
 *
 * Every public page must live under `(solid)`. A `page.tsx` placed
 * directly in this segment renders with a footer and no navbar at all, which
 * nothing else would catch — `static-shell-contract.test.ts` asserts it.
 */
export default function PublicLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      {children}
      <Footer
        giving={
          <Suspense fallback={null}>
            <FooterPortalSection />
          </Suspense>
        }
      />
    </>
  );
}
