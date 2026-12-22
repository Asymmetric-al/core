# App icons

Next.js serves each app from its own project directory. Change the icon in the app that owns it.

- [Mission Control](../../../apps/admin/app/icon.svg)
- [Donor portal and public site](../../../apps/donor/app/icon.svg)
- [Missionary workspace](../../../apps/missionary/app/icon.svg)
- [Factory Console](../../../apps/factory-console/src/app/icon.svg)

The [missionary manifest](../../../apps/missionary/app/manifest.ts) uses the app icon and the [generated Apple icon](../../../apps/missionary/app/apple-icon.tsx). Keep both URLs under the app base path.

The [root SVG](../../../public/icon.svg) is a reference copy for the [donor preview test](../../../tests/unit/apps/donor/social-preview-image.test.ts). When replacing the donor icon, check the preview and keep the two files in sync.
