# Missionary workspace decision records

These records hold the reasons behind code in `apps/missionary`, taken from
the app's code comments when comments were banned in source
([#2751](https://github.com/Asymmetric-al/core/issues/2751)). A record here
describes what the code does and why. It ratifies no product intent. Accepted
platform decisions are in [`docs/adr/`](../../../../docs/adr/README.md).

## Records

| No.                                                | Decision                                                 | Code                                           |
| -------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------- |
| [0001](0001-refused-visitors-land-on-no-access.md) | A refused visitor lands on `/no-access`, which is public | `lib/proxy-pipeline.ts`, `lib/route-policy.ts` |
