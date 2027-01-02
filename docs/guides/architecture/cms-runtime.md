# CMS runtime architecture

See the [Web Studio prototype inventory](../../audits/web-studio-prototype-leftovers.md) for the cleanup decisions.

**Historical notes on Web Studio (phases 1–3+, diagrams, stack map):** [`web-studio-living-spec.md`](./web-studio-living-spec.md)

The early-phase diagrams and examples describe the prototype. This guide tracks the current implementation as of 28 December 2026.

## Runtime placement

Payload runs in `apps/admin` and is exposed through:

- Admin UI: `/web-studio`
- REST routes under `(payload)` route group (`/web-studio/api/*`; Payload GraphQL is disabled and its route was retired in WP6 part 2a)
- Prototype public CMS routes (`/api/cms/public/*`) were retired in WP6 part 2a (AL-2679).

This keeps CMS management inside Mission Control and avoids running multiple Payload runtimes.

Next.js keeps the last pages a person visited out of sight, so that Back shows them again. Payload's views must not stay there: their element ids and forms would exist twice. Payload's own component for this empties such a page in a layout effect, and React ends it with "Maximum update depth exceeded" when the page comes back while its content is still on the way (payloadcms/payload issue 19570). `apps/admin/next.config.ts` therefore turns that component off with `PAYLOAD_CACHE_COMPONENTS_ENABLED`, and `WebStudioShownPage` does the same work once the page is out of sight.

### Web Studio collections (WP6 part 2b, AL-2679)

The CMS has five collections, all on UUID ids (`apps/admin/src/cms/collections/`):

- `site-presentations`: one per Core Site, under the Site's id, created only by the CMS step of provisioning through the service port (see below); staff read it and nothing more.
- `pages`: every page, with a required `site`, a `family` (`standard`, `missionary` or `project`), drafts that validate and autosave every two seconds. After a deliberate save, the [capacity profile](../operations/website-capacity.md) sets when cleanup starts, how many ordinary versions it keeps and removes per pass, and how long recent releases, takeovers and conflicts protect a version. The current draft and the live version are always protected. Cleanup waits if the release list is incomplete. A `missionary` page names its missionary (`missionaryId`), a `project` page its fund (`fundId`), a `standard` page neither.
- `navigation`: menus of a Site; each item points at a page of the same Site or at an absolute `https:` address with a host. A menu published earlier with an `http:` address keeps showing it until it is next published. A menu has at most 12 links, a label at most 60 characters with none hidden, and no two links lead to one address. `packages/lib/cms/public-menu.ts` owns both limits; the form shows them, a save or a publish past them is refused with the reason, and the public reader still cuts a longer menu that is already live.
- `media`: plain records of `alt`, `credit` and `folder` under the custody id; the service port creates and deletes them, staff edit the three fields. No file passes through Payload: the media library uploads straight to private Storage (below).
- `principal-links`: Payload's auth collection, one row per login UUID, holding no tenant or role.

Bulk delete uses the pages selected in the last loaded list. It does not check their folders again before asking for confirmation. If a colleague moves a selected page out of the open folder or files a page from Unfiled, confirming can still delete it. Reload the list and select the pages again before deleting.

A new page or menu takes the organization's only Site, and its form shows no Site field. With several Sites the editor picks one by its live web address, or by "Site 1", "Site 2" in order of age (`GET /web-studio/api/web-studio/sites`).

The four tenant collections carry `tenant` (the organization's UUID as text) and are built by `tenantScoped()` (`apps/admin/src/cms/tenancy/tenant-scoped.ts`).

### The CMS step of provisioning (WP6 rest, AL-2679)

Every Site in `public.sites` has exactly one presentation, under the Site's ID and with the Site's tenant as Core holds it. One step makes it: `ensureSitePresentation` in `apps/admin/src/cms/site-presentation-step.ts`. It takes a Site ID and a reader of Core, reads the Site and its tenant, and refuses, writing nothing, an ID that is not a Site, a Site of another organization than the one it acts for, and a Site whose presentation is held under another tenant. Otherwise it creates through the service port's `createSitePresentation`, and writes nothing when the presentation is already there; a concurrent step's unique violation is re-read. IDs and tenants compare as PostgreSQL `uuid`s. Web Studio never creates a presentation itself.

Three paths call it, each with its own reader of Core:

- **Site creation.** Mission Control's Sites route (`apps/admin/app/api/admin/sites/route.ts`) creates through `createSitePost` of `@asym/api/admin/sites/settings` with the admin app's step (`apps/admin/src/cms/site-created.ts`). After `create_site` commits, the package hands the step the Site's ID, the tenant and a reader that reads the organization's Sites on the caller's own token (`tenant_site_settings`). `packages/api` never imports the service port. A step that fails is reported and the answer stays `201`: the Site stands, and the next sweep completes it.
- **The release sweep.** The release job's `migrate` and both rebuilds run `scripts/cms/sweep-site-presentations.mjs` after Payload's migrations, as `cms_runtime`, for the Sites the job read over its `postgres` connection without a presentation ([release job, Site presentations](../../ops/release-job.md#site-presentations-wp6-rest-pull-request-1)). This covers a tenant provisioned through the Data API, whose default Site `provision_tenant` makes.
- **The fixtures.** `bun run cms:fixtures` and `bun run cms:local:seed` present the seed's Sites (`scripts/cms/lib/cms-fixtures.mjs`).

`apps/admin/src/cms/site-presentation-step.ts` is in `SERVICE_PORT_CALLERS` (`scripts/verify/cms-override-inventory.mjs`) because it is the one place a presentation is created, and the service port is the only writer of `site-presentations`. The route, `site-created.ts` and the sweep reach the port only through it.

### The media library (WP6 rest, pull request 2, AL-2679)

Staff holding `web_studio.edit` upload, see, edit and delete images in Web Studio's media list. One adapter in the browser (`apps/admin/src/cms-ui/web-studio/media/media-upload.ts`) moves the bytes, and no byte passes through Payload or a function body:

1. `POST /api/cms/media/start` through `ownApiFetch`, which names the document's tenant and assignment; it opens a custody row and returns a signed upload address.
2. `PUT` of the file to that address, Storage's own, into the private `cms-media` bucket.
3. `POST /api/cms/media/finalize` through `ownApiFetch`: the storage module checks and re-encodes the image and writes its bounded variants.
4. `POST /web-studio/api/web-studio/media/register` through the document's `fetch`, which Web Studio wraps with the organization's claims. The endpoint (`apps/admin/src/cms/media-endpoints.ts`) reads the asset on the person's own token, in the organization the Web Studio cookie selects (`readMediaCustody`, through `media_assets_staff_select`), and only an asset `ready` there is registered through the service port's `registerMediaRecord`. A failed registration is retried by itself; finalize and registration are idempotent, so a retry writes no second object and no second row. The upload control keeps each unfinished image for retry while its page stays open; a reload or leaving the page loses the list.

Delete first asks who is editing the image (see below). It goes on only if no newer answer has come, the form it was asked from is still open and nobody else holds the image. If the newest answer says that the image is gone, it goes on whichever question brought that answer. The form is then read-only, but Delete stays on, so that the file can still be deleted if the first try failed. Each try asks again, and an answer from before it doesn't count. Then it runs `POST /api/cms/media/delete` (`delete_media_asset` on the caller's token; a record with no stored file, as the fixtures' are, answers 404 and goes on), then `POST /web-studio/api/web-studio/media/remove`, which refuses while the file is still stored and calls `deleteMediaRecord` with the organization: another organization's row is refused, a row already gone is nothing to do. Each of these calls gets the time limit of a save (30 seconds).

The media document's edit view is a server component (`MediaNativeEditViewServer`) that reads the asset's custody on the person's own token (`readMediaEditorStatus`). A contained image shows a badge and no containment action; a deleted file still in the library offers only to finish the deletion. A custody read that fails shows no badge and keeps the actions, which the server checks again.

Thumbnails and the preview's images come only from `/api/media/<id>`, never a Storage address: thumbnails ask for `?variant=w320`, which every image has, and the preview and the media inspector take the route's default, the largest bounded variant the image has; an `<img>` there needs no header, as the route admits by the session and the asset's own organization.

`apps/admin/src/cms/media-endpoints.ts` is in `SERVICE_PORT_CALLERS` because media records are created and deleted only through the service port, and these two endpoints are the library's only path to it.

Top-level Payload admin views (still under `/web-studio`):

- `/web-studio/templates` — the starter gallery: three starters in code (`apps/admin/src/cms/starters/`), one per family
- `/web-studio/pages/new-from-template` — New page: a starter, a Site of the selected organization, and the title or the missionary or fund

Draft instantiation uses the Payload root endpoint `POST /web-studio/api/web-studio/create-from-template` (see `apps/admin/src/cms/create-from-template-endpoint.ts`), which creates a `pages` draft through the actor port, names a missionary page from `web_studio_missionary_subject` (`worker_published_name`, refusing `do_not_publish`) and a project page from `web_studio_fund_subject` (masking restricted worker funds and refusing `do_not_publish` worker funds) on the caller's own session, and refuses in JSON when the organization has no Site presentation.

The missionary and project starters write their buttons as "Give" to `/give`; the standard starter writes "Give" to `/#support-our-ministry`, the home page's list of ways to give. `resolvePublicCmsCtaHref` in `packages/lib/cms/public-page.ts` is the one rule for a page's buttons, used by the publish serializer and the preview: a button still labelled "Give" and still pointing at `/give` leads to that worker's or fund's checkout, and any other label or address is kept as the editor typed it.

That list on the home page can be empty: the organization has no open fund of its own, or giving is not set up. Whoever followed a link to it then reads that gifts to the organization can’t be made there right now, with a link to `/missionaries` when that page is public and listed; everyone else sees nothing. The browser asks for that page with a `HEAD` request, and only when someone follows a link to the list, so an ordinary load of the home page still reads admission once. Web Studio tells staff in the publish dialog and on the document screen.

### Publishing, withdrawal and Core heads (WP7 pull request 3, AL-2680)

Staff holding `web_studio.publish` publish a page version, a navigation menu, or an atomic pair of both through `POST /web-studio/api/web-studio/publish` and withdraw live releases with a reason through `POST /web-studio/api/web-studio/withdraw`; any Web Studio editor reads Core head status, organization reach defaults and same-Site navigations through `GET /web-studio/api/web-studio/heads` (`apps/admin/src/cms/publish-endpoints.ts`). The publish endpoint reads the requested draft version and/or navigation through `readPublishDocuments` in `apps/admin/src/cms/ports/service-port.ts`, allowlist-serializes the seven frozen blocks in `apps/admin/src/cms/publish-serializer.ts`, refuses with a 400 that names the block a call to action or hero whose button visitors could not open, and a call to action whose headline or button text is only spaces, opens an intent on the actor's caller token (`request_site_publish`), re-verifies that neither the page version, its `updatedAt` nor the navigation `updatedAt` moved, and completes the release atomically through `@asym/api/cms/publish/fulfil` (`fulfil_site_publish`, admitted under `ruling:W7-R1`). `apps/admin/src/cms/publish-endpoints.ts` is in `SERVICE_PORT_CALLERS` because publish reads exact versions and tenant alt metadata through the service port's `readPublishDocuments` helper. Payload writes each autosave into the newest autosave row, so a page version ID alone does not name one text: the endpoint accepts `page.versionUpdatedAt`, binds the intent to that save (`publish_intents.page_version_updated_at`), refuses `page_version_moved` when either the ID or the save is no longer the latest, and the release records the save in `site_releases.doc_updated_at`. The heads read returns both sides of that comparison, `latestVersionUpdatedAt` and the head's `sourceUpdatedAt`. A page release from before that column has no `sourceUpdatedAt`: the editor then compares version IDs, and says "Older version public" when it does not know the ID of the version it has open. Only for staff who may publish, the heads read also returns `missingPagePaths`: the addresses on this Site that the newest saved version of the page, or the saved menu, links to and that open neither a live page nor one of the site's own screens (`isPublicSiteScreen` in `packages/lib/cms/public-page.ts`), or `null` when that could not be checked. An address is compared as the public site opens it: `/Team` does not open `/team`, `/%69ndex` opens nothing, `/team//staff` opens `/team/staff` because the host and Next.js redirect repeated slashes before the proxy runs, and an address the donor app keeps for signing in (`isSessionRootPath`) is never a page, however the link spells it. For such an address, and for any other that no page can have (`/help`, `/give/monthly`, `/about_us`), the dialog says only to change the link. It says nothing about an address of a file or of `/api`. `hiddenPagePaths` names the linked pages that are live although `public.web_studio_release_standing` says that visitors do not get them; when that answer is missing it names none. A full link counts only when public admission answers its name with this Site. When a linked name cannot be checked, only the links to it are unknown: the list then names the other pages and ends with `null`. `linksToEmptyGivingList` says whether that version links to "Support our ministry" on the home page while no gift can be made there, or `null` when that is unknown. `opensGivingList` in `packages/lib/payments/checkout-designations.ts` reads such a link by the address it opens: `/#support-our-ministry`, the fragment alone on the home page, `/home` or `/index`, a query, and a full link in any letter case, with a port or without the last slash. The publish dialog warns with both and never refuses the publish. Deleting a page or navigation document whose Core head is `live` is refused fail-closed in `tenantScoped()` `beforeDelete`.

A live head does not mean that visitors get the page. `public.web_studio_release_standing` answers, for up to 100 releases of the caller's organization, whether public admission serves the page at an active address of its Site, whether a fund on it takes no gifts, whether checkout takes no gift for the person or fund it is about or for one that a checkout link on it names, and whether it links to an empty "Support our ministry" list. That list also counts as empty while visitors get no home page on the page's Site, and `private.link_opens_giving_list` reads the links as `opensGivingList` does; one table of spellings tests both. `readReleaseStandings` in `packages/api/src/cms/publish/page-publication.ts` is its one reader, and the Pages list, the document screen, the dashboard and the preview header all show its answer: the publication state, "Giving is off", "Not showing to visitors", or "Couldn’t check" when the read failed. The donor app's own switches (`PUBLIC_RELEASES_ENABLED`, `GUEST_GIVING_ENABLED`) are not in the database, so no answer includes them.

A worker restriction takes live pages and menus down without an editor. Mission Control's Restrict dialog lists them first (`POST /api/admin/workers/[assignmentId]/restrict/preview`), a worker's record lists the ones still down (`GET /api/admin/workers/[assignmentId]/withdrawn-pages`), and the Web Studio dashboard lists the organization's under "Taken down for worker safety", through `readSafetyWithdrawals` in the same file. The dashboard marks one “No longer held back” when worker safety no longer holds back the text that was live, by the workers and funds stored with it and by those its links name today, and never says whose restriction it was. That is not a promise that publishing succeeds: the other checks, such as an open fund, run only then. A page leaves these lists when someone publishes it, or when it is withdrawn again; lifting a restriction publishes nothing. Pages taken down before migration `20270357348200` were not recorded, so they are on no list.

A save names the save it started from. Every autosave, Save Draft and version restore of a page, and every save of a navigation menu or a media item, carries the `updatedAt` that the browser tab last loaded or last saved, in `x-asym-web-studio-loaded-at` (or, without the header, the `updatedAt` in the body). `apps/admin/src/cms/tenancy/stale-save.ts` locks the document row inside the save's own transaction, reads the newest save, and answers 409 `stale_document` without writing when the two differ, so two editors, or two tabs of one editor, cannot replace each other's text. An autosave that names no save is refused too, because it would overwrite the newest autosave row; any other save that names none, such as a bulk edit from the list, is not compared, because it adds a version or changes only the fields it names. It is still refused while somebody else edits the document. Code that writes through the service port is not checked. In the browser, `apps/admin/src/cms-ui/web-studio/shell/web-studio-loaded-save.ts` keeps each open document's loaded save and `web-studio-document-save.ts` sends saves of one document one at a time. After a refusal the tab stops autosaving, keeps what was typed and asks the person to reload.

Leaving a document or closing its tab sends a release of the person's own lock (`use-document-lock-release.ts`, beside `NativeCollectionEditView.tsx`). The browser tab remembers each document that the person typed in or took over (`keepTurnHere` in `shell/web-studio-loaded-save.ts`), and each page or menu that the server says it has. It forgets the document when it sends the release. If the release of a page or a menu fails, it remembers it again. It doesn't do that for an image or a form: nothing there names the tab, so a second release could take the lock from the person's own other tab. The history of a page belongs to the page: on the way there the tab keeps the page, and it gives it back when the person leaves or reloads the history. A restore gives it back before the restored draft opens, because the editor then loads anew and counts as another tab. It waits up to five seconds for that, and opens nothing if the person has left the history by then. **Log out** sends the releases too, and signs out without waiting for them. Payload's `form-state` check can still be running when the release arrives. If it finds no lock, it writes one, which can block the next editor for five minutes.

Each page numbers its server calls and lock releases (`apps/admin/src/cms/editor-calls.ts`). For each page, person and document, Payload’s key-value table records the highest call number and whether the editor is open. A check or release records its number before looking up the lock, outside the lock transaction so other requests can see it. An older request cannot replace a newer one. A check that finds a later close skips the lock or gives it back. Both a release and a late check lock the record and verify the number in the transaction that deletes the edit lock. They lock the document's edit locks in the same transaction before they read whose they are, so a takeover at that moment comes before or after them, never in between. This protects a quick reopen even if a previous release arrives last. Releases remove departure records older than fifteen minutes from `cms.payload_kv` across all organizations. These records hold no document content. The CMS service port maintains these records. The editor’s own permissions still govern lock release.

Who is editing a document is one answer of the server: `GET /web-studio/api/web-studio/editing` with a collection and an ID (`apps/admin/src/cms/editing-endpoint.ts`). It names the state (`another` person, the same person in `another_tab`, `mine` or `nobody`), the holder, their last activity, the generation of the hold and the time of the newest save. Two records lie behind it. Payload's edit lock names a person and ends five minutes after the last change. For pages and menus, a row in the key-value table also names the browser tab and counts each takeover: that count is the generation, and a save from another tab or with an older generation is refused. Images and page forms have only the lock, so two tabs of one person both count as that person's. A save of an image or a page form therefore reads the lock once more after it has locked the document, and is refused when somebody took over in between. A bulk edit from the list does the same for each document, also for menus. Payload removes the edit lock before it writes and stores the rest of a bulk edit when one document is refused. So the refused document first gets its lock back (`checkEditorLease` in the service port). A Delete of a page, a menu or a page form asks once more in the same way (`refuseEditedDelete` in `stale-save.ts`). It locks the edit lock first and the document second, the order of a save and of a takeover, so that none of the three waits for another in a circle. For a page or a menu it then reads the row of the browser tab as well, as a save does (`lockEditorTurn` in the service port): Payload's bulk Delete removes the edit locks of all chosen documents first, also of one that it then refuses, and that row still names the person who edits it. Only the person counts here, so a Delete from their own other tab goes through. **Delete image** is different: it deletes the stored file first, by Core's own route, which doesn't read the edit lock. The button (`deleteMediaFile` in `media-upload.ts`) therefore asks who is editing right before that. It sends nothing when it is somebody else, or when no answer comes. It goes on when the image is no longer in the library, so that its file can still be deleted. A takeover in the moment after that question is not noticed.

`POST` to the same address takes over. It names the holder, the generation and the newest save that the person was shown. The server refuses it when one of these has changed, when nobody else holds the document, or when the tab has been closed since. The draft becomes a checkpoint in the history of the page or menu in the same transaction.

`apps/admin/src/cms/document-locks.ts` keeps the locks inside the organization. Payload's `form-state` check places or renews a lock only on a document that the person can read in the organization and on the website they selected. The answer about the form never depends on that lock: `withOrganizationLocks` first lets Payload build it without the lock, then looks who is editing, and places or renews the lock only when nobody holds the document or the person's own lock is due. For that it takes a place in the queue of the saves (`takeSavePlace` in `payload-save-queue.ts`), without a transaction of its own, and looks again whether the person may still lock the document. A check that has nothing to write doesn't wait. The lock collection accepts no new lock and no change through its API, and a person can delete only their own lock. The editor that Payload opens and the answers of its check name no holder, so Payload shows none of its own lock screens. For these documents the check also leaves out Payload's question for a newer version, because its window can only reload and takes unsaved text with it. The answer about who is editing brings the time of the newest save instead.

In the browser, `shell/web-studio-loaded-save.ts` keeps one value for each open document that says whether somebody else holds it, and `shell/web-studio-document-fetch.ts` sends no save of a held document, whichever part of the editor asks for one. The edit view of each kind is a server component (`edit-view-server-props.ts`, beside `NativeCollectionEditView.tsx`), so the page that opens a document already brings the name of another person who is editing it (`whoElseEdits` in the endpoint's file). The form is then read-only from the start, and the first answer in the browser decides whether it stays so. The same holds for a document that was held when the person left it and that they come back to. A question from before they came back no longer counts. If this answer says that nobody else is editing but names a newer save, the editor loads the newer draft and asks again before the form opens. In a drawer, or beside text that isn't saved, the notice offers **Reload** instead. The person's own other tab is known only from that first answer. After it, only the person's own press on **Take over editing** or **Continue editing** ends the hold. A refused save holds the document too, and until an answer names somebody the notice goes by the refusal: a 423 is another person, a 409 `editing_moved` the person's own other tab. `use-editing-look.ts` (beside `NativeCollectionEditView.tsx`) asks who is editing when the document opens, at the first change and two seconds later, at the first change after a pause of a minute, every ten seconds of typing in an image, a menu or a page form, after a refused save, when the tab comes back, and every thirty seconds while somebody else holds the document. `editing-notice.tsx` shows the answer above the form and takes over without a page load. A save of one's own that is still on its way never counts as a newer version there. When a takeover closes the window that asks before a Delete, the keyboard goes to the notice, as it does from the form.

Payload clears the mark for unsaved text when it sends a Delete. `web-studio-document-delete.ts` (in `shell/`) therefore follows each Delete, and while one is on its way, or after it failed, text that no save holds still counts as unsaved. Delete gets the time limit of a save (30 seconds), for the whole answer and not only for its beginning. Without an answer the editor says that it doesn't know yet whether the document was deleted, and asks the server once more. A change to a document that is gone is answered with 404 and a plain sentence (`answerGoneDocument` in `document-locks.ts`). After such an answer to a save the editor asks once more who is editing, and the notice then offers only **Reload**. Payload itself answers such a change with 403, the same as for a document of another organization, and the new answer doesn't tell the two apart either. The same answer comes when the document goes away while the change waits for its turn, for example for a second Delete. Restoring an earlier version of a page is the exception. Its request names only the version, and a page takes its versions with it, so the server can't tell a page that is gone from a version that is no longer kept. Payload's own 403 or 404 stays there, and the history window (`PageHistory.tsx`) says "This version is no longer available to you." A Delete that lands between two steps of a restore can also end it with a 500. The window then says that it couldn't confirm the restore.

Page data can reach an open editor after the person has begun to type: Next keeps a page that was left, shows it again at once on Back and then asks the server for it, and a slow answer or a refresh does the same. Payload's form takes every such answer as its new text. `document-page-data.tsx` (beside `NativeCollectionEditView.tsx`) therefore puts back what must not go, before the screen or the next key press can show the difference. Typed text stays. If the arriving version is newer than the one the typing began from, the document keeps the older `loaded-at`, so the next save is refused as stale and the notice above appears. A menu, an image or a page form has no autosave, so there the notice comes with the first answer about who is editing that names the newer version, and at the latest with the next Save. With nothing typed the editor shows the newer of the arriving version and the one it held last. Back often builds the editor anew from the page data of the first visit, about two seconds before the server answers; so the last saved text of the ten documents left last stays in the memory of the browser tab (`shell/web-studio-saved-texts.tsx`), and nowhere else. The new form gets that text as the first value of each field too, because Payload's rich text editor draws anew only when a field's first value changes. Text that the person agreed to leave is not brought back, unless its save was still on its way.

A page save that fails is shown, repeated and guarded. `web-studio-save-status.ts` in the same folder keeps the result of each open document's last save, and the save that started last decides it. A lost connection, an answer that cannot be read, a 408, 425, 429 or any 5xx is a failure that can pass: the editor says "Not saved", and `use-autosave-retry.ts` (beside `NativeCollectionEditView.tsx`) sends the form's current text again after about 5, 10, 20, 40 and then every 60 seconds. It waits as long as `Retry-After` asks (at most 5 minutes), holds while the browser is offline or a field is invalid, never sends within 2.5 seconds of typing or while another save is in flight, and tries at once when the connection or the tab comes back or the person presses "Try now". Payload's own Autosave takes the same wait: `web-studio-document-save.ts` holds every automatic save until the next try is due, so text typed after a failure goes with that try. A Save Draft is not held. If it fails without a `Retry-After` of its own, an earlier one still counts. A repeated save takes the same queue and the same stale-save check as any other. When a save is accepted, also while another is still on its way, the form is compared with the text that save sent, before Payload merges the answer, so a value the server stores differently is not taken for new text. If they differ, the page stays "Waiting" and the newer text is sent after the same 2.5 seconds. Payload's Autosave compares the form with the last text it looked at, not with the last text saved, so it sends nothing when a person puts back an earlier wording. Core therefore looks once more 2.5 seconds after the last change and sends any text the last save did not hold (`askForMissedText`). A save of newer or missed text is tried offline too, so the page then says that there is no connection, not that the changes will save in a moment. Newer text stays unsaved until a save that holds it is accepted, not only sent. If the last save on its way fails instead, the pauses above apply. After Payload's own saves the form then takes the server's values. After a save that Core sent it does not (`acceptValues: false`); it takes them with the next autosave. Payload's form remembers only the last field a person edited. `document-typed-text.tsx`, around the page editor, therefore compares each answer with the form as it was when that request left: a field that changed since then keeps what the person did, a list whose sections or rows changed takes nothing from that answer, not even for its unchanged fields, and everything else takes the server's value. Without a key press, click or paste in between, Core sends at most three saves of newer text in a row, so a field that rewrites itself cannot save for ever. A 401, 403, 404, 409 or 413, any other refusal and a retired document scope stop autosave, also when the person types again, and the editor says why; it starts again only after a Save Draft that is accepted, or a reload. A 423, or a 409 because another tab took the document over, holds the document instead (see above). A Save Draft that fails leaves autosave stopped. An autosave without an answer after 30 seconds counts as lost, because the queue would otherwise hold every later save. An unanswered save may still have been written, so when the next one is then refused as stale the notice says that. A change that is typed and undone leaves nothing to save: `document-undone-text.ts` marks the page as saved again. While a page has unsaved text, `document-leave-guard.tsx` asks once before a link, Back, Forward or a page load leaves it; Back between two places of the same page and a page whose session is retired do not ask. **Reload** in a notice about the document asks when there is unsaved text. Back and Forward are heard by `apps/admin/components/studio/use-back-guard.ts`, which Mission Control uses too: it returns to the page first and then asks. An answer counts only for the move it was asked about: when another page opens first, it moves nothing, and the next Back asks again. Next can load the agreed page as a new document; the browser then asks no second question, but it still asks before the tab is closed or once the person types again. A browser without the Navigation API does ask a second time there. No unsaved text is kept outside the form. The New page form asks in the same way until its draft exists. A document in a drawer also asks before Escape, a click beside the drawer, its close button or “Create New” takes the text away. The question opens inside the drawer, because an open drawer keeps the keyboard, and Escape there means “Stay on this page”. While a document is being copied, nothing can be typed into the original. Navigation menus and media have no autosave: a failed Save is shown, is not repeated, and Payload's own leave question applies to links and page loads, Core's to Back and Forward. When Back or Forward follows a link whose question is still open, Core's question takes its place, so one answer is enough; it opens when Payload's has closed and given back the focus.

When a staff session expires while a page has unsaved text, the page is covered and keeps that text for the same person ([ADR 0011](../../../packages/auth/docs/adr/0011-document-scope-guards.md), decision 10). The editor reports its unsaved text with `registerUnsavedWork`, because rich text, pickers and sections are not plain fields. Automatic saving stops as the page is covered, and a save that waited behind another one is not sent. After the same person has signed in again the editor says that the session ended before the latest changes were saved, and still asks before leaving. Nothing is sent until they press Save Draft. That save takes the usual queue and stale-save check, so it cannot replace a version saved in the meantime, and autosave goes on once it is accepted. A Publish, Withdraw or other change that met the end is not repeated either, and the page says that it may not have been saved. The publication state is only read, so a read of it that met the end is repeated after the same person is back. Another person, a sign-out or 12 hours wipe the page as before.

Web Studio registers its lists and editors for pages, menus, forms and media in each collection's `admin.components.views`. Payload stores drafts and provides access checks, list state and the document form runtime, including Lexical, relationships and arrays. Core and Supabase own identity and permissions. Only a Core release can supply a public page.

`apps/admin/src/cms/web-studio-operations.ts` names the pages and REST operations that staff can use. Both page rendering and metadata check the page list. Only pages have version views. The draft preview has its own route and checks. After the organization, origin and lock checks, an unlisted REST operation returns the same 404 whether Payload knows it or not. The warning records the method, the route pattern (or "other") and the status. It holds no ID and nothing that was typed. The provider contract test accounts for the other routes in the sanitized configuration, including the internal collections and Next.js adapter. Server functions have a separate list in `web-studio-server-function.ts`.

Payload's cookie check applies to its local sign-in strategy. Web Studio uses Core sign-in, so writes also need proof of same origin. The route checks Origin first, then Sec-Fetch-Site when Origin is absent, then the Referer origin if both headers are absent. A write without evidence is refused.

List pages redirect once when a bookmark needs nested filter groups. The list drawer applies the same grouping before rendering. This keeps rows, totals, selection and bulk actions on the same filter.

While a page change runs, Payload's route transition counts up a progress value four times a second. Every count draws all links, forms and lists again, and React starts a page that still waits for its code or data from the beginning. On a slow computer the new page could fail to arrive. `StudioRouteTransition` (`apps/admin/src/cms/web-studio-route-transition.tsx`) stands directly below Payload's provider, in the router adapter, and gives everything below it the same functions without the counter. `useRouteTransition` still says whether a page change runs, and CSS moves Payload's line at the top (`payloadStyles.css`). Payload exports the provider but not its context, so the context comes from the element that the provider returns. If a Payload upgrade changes that, or puts the line outside the adapter, `web-studio-route-transition.test.tsx` fails: it opens Payload's own root, counts how often the shown page is drawn and reads the width of the line.

The Web Studio shell renders inside the Payload `(payload)` layout. `MCShell`
(`apps/admin/app/mc-shell.tsx`) skips its own chrome for `/web-studio` paths, so
do not wrap Web Studio views in the Mission Control shell a second time.

## Data model boundaries

- Existing platform tables remain in `public`.
- Payload-managed CMS tables live in `cms` schema.
- SQL schema creation: `supabase/migrations/20260223100000_create_cms_schema.sql`
- Payload migration execution is handled by `bun run cms:migrate`.
- The clean baseline (`apps/admin/src/migrations/20261125_120829_clean_baseline.ts`) drops the prototype's tables and creates the five collections' tables in one transaction. Its first statements are a guard: it refuses, naming each table and count, when any prototype table other than the login, preference, lock, key-value and ledger tables holds a row, or when `cms` holds anything beyond the prototype's known tables, views, sequences and enum types. A refused run changes nothing and writes no ledger row.
- Tenant consistency is also enforced in the database: `afterSchemaInit` (`apps/admin/src/cms/tenancy/constraints.ts`) adds the composite keys and checks that tie a page, its versions and a menu to a Site of the same tenant and forbid a null `tenant` or Site.

## Authentication model

- Supabase remains the identity provider.
- Payload auth uses a custom Supabase session strategy (`supabase-strategy`). It reads the session and the caller's staff assignment, uses no service key and reads no `public.tenants`, and ensures the caller's `principal-links` row through the service port. `req.user` carries the assignment's tenant, row, sub-role and admin flag for the request; none of them is stored.
- The admin proxy (`apps/admin/lib/proxy-pipeline.ts`, `createAuthMiddleware`) admits only `staff` and `admin` roles to every non-public route, including `/web-studio`.

## Tenant isolation model

- Tenant context is the assignment the strategy resolved (`apps/admin/src/cms/access/tenant-context.ts`); only an actor holding `web_studio.edit` edits.
- Collection access is deny-by-default and scoped to the selected organization's tenant for every actor; a foreign `tenant` on create or a changed `tenant` on update is refused, not rewritten, and a reference to another tenant's Site, page or media is refused with its field path.
- `apps/admin/src/cms/ports/actor-port.ts` passes the editor and request with access checks on. Queries use the selected organization. Single records and versions also have their own checks. Locks have no tenant field, so lock access checks the linked document.
- `apps/admin/src/cms/ports/service-port.ts` provides named operations for internal work. `SERVICE_COMMANDS` in the adjacent `service-commands.ts` names each operation’s purpose, data, read or write effect, callers and source of authority. Each entry states the input limit, required state, effect of a repeat, how to retry and when authority ends. The port enforces the limits from the same constants. It supplies the verifier's `SERVICE_PORT_CALLERS`. General fixture reads and writes live in `fixture-port.ts`. The running application cannot import it.
- `bun run verify:cms-override-inventory` checks direct Local API calls, access overrides, database calls and port imports. The runtime exceptions are the documented lock reads in `document-locks.ts`, the connection role check in `payload-pool-verdict.ts` and the place in the queue of the saves that `takeSavePlace` in `payload-save-queue.ts` takes. The verifier counts offline qualification calls separately.
- `scripts/verify/cms-public-sole-entry.mjs` rejects donor public routes that read the CMS schema or call the retired HTTP endpoints.

**28 December 2026.** Publishing is the registered non-interactive command. The editor requests a short-lived intent. The system supplies its ID and exact publication inputs to `fulfil_site_publish`, which rechecks the assignment, Site, version and expected head before committing. Web Studio has no separate scheduled worker. The first release needs none, and adding one would require the Phase 12 staff-access owner's contract for registered service purposes.

### Publication outcomes

The publish endpoint and `fulfilSitePublish` use `PUBLISH_CODES` in `packages/api/src/cms/publish/fulfil.ts`. Keep the confirmation key until the outcome is known.

- `published` returns the receipt. `replay` returns the original release IDs, even if a later publication has replaced them.
- For `stale`, reload the draft. For `live_release_changed`, review what went live in the meantime. For `intent_expired`, review and confirm again.
- `revoked` means publishing access ended or the website was deactivated. Check both. `not_found` deliberately gives the same answer for a missing ID and a document outside the organization or website so callers cannot discover another organization's records.
- A `busy` answer (409 or 503) covers only that attempt. If every attempt came back busy, clear the confirmation and show the server's message. The ordinary Publish or Withdraw button starts a fresh attempt. A lost reply or `outcome_unknown` on any attempt, including an earlier submission of the same choice, still calls for a receipt check.
- Publication and withdrawal can wait for the website lock before a receipt is visible. Keep the question open when a check returns `not_published` or `not_withdrawn` within five minutes of the latest submission. A page moved with its parent can still be withdrawn using its earlier release ID. After five minutes, a missing record ends the question. An unavailable check or a pending receipt cannot establish the outcome. A 401 or 403 during recovery keeps the question for a check after access returns.
- **Try again** in an open dialog resends the same choice. **Check again** outside the dialog only reads the result. Another publication waits while the question is open. A publisher can still withdraw a live page or menu. The command checks the release they chose. A successful withdrawal clears the question, a refusal restores the earlier question if it is still within five minutes, and a lost withdrawal reply replaces it.

### What the override gate cannot see

`scripts/verify/cms-override-inventory.mjs` reads each file's syntax tree alone, so it cannot see:

- options passed through parameters or helpers: an options object built in one function and handed to a Local API call in another;
- port functions passed on as values: a listed caller that hands a port function to a module that is not listed;
- computed keys outside a Local API call: a computed key in an object that later reaches a call (it fails only a computed key written in a call's own options, for every method Payload's Local API has, `jobs.queue`, `renameFile`, `validate` and `validateGlobal` included);
- computed import paths: a specifier built at run time, such as `cms:qualify`'s `fromAdmin("src", "cms", "ports", "fixture-port.ts")` (`scripts/cms/lib/payload-qualification-body.mjs`), whose overrides the gate's allowlist counts instead.

Review covers these; the gate keeps the literal cases out.

## Public rendering flow

1. The donor catch-all in `apps/donor/app/(public)/(solid)/[[...cmsSlug]]` checks the address and public admission. A missing page returns a 404.
2. `readPublicRelease` in `packages/api/src/cms/public/release.ts` reads the immutable release by host, path and release ID. The site and frame readers in the same directory supply the menu and the worker or project details. The generation tag identifies the site generation.
3. `packages/lib/cms/public-page.ts` owns page shapes, paths and giving links. `@asym/ui/components/public/blocks` renders the released sections and `public-page-renderer.tsx` renders rich text. Released images use Core media URLs under `/api/media/<id>` with the requested variant.

The authenticated draft preview uses `apps/admin/src/cms/preview/serialize-published-page.ts`. Its sibling `closed-fund-buttons.ts` hides a button to a closed fund, as the live page does, and the preview says when it could not check.

Payload runtime access stays in `apps/admin`. Neither donor nor shared packages may import its client.

## API surface and contracts

### Staff-only management APIs (Payload runtime)

Payload's REST routes answer under `/web-studio/api` (`routes.api`; plan 5.2, AL-2675 WP2b), inside Web Studio's path. The organization Web Studio works in travels in a signed, HttpOnly cookie scoped to `/web-studio` (`asym_web_studio_tenant`, keyed from `PAYLOAD_SECRET`), which reaches these routes and never Mission Control's `/api`. It only narrows: Payload's strategy proposes its tenant and membership row to the principal resolver, which checks them against the caller's live staff rows on every request. On these routes the admin proxy only refreshes the session; an ended session gets a JSON 401, a call from a page opened for another organization a JSON 409, and a cross-origin write a JSON 403. Nothing of Payload's answers under `/api`.

**The release that moves these routes.** The release job promotes admin, then donor, then missionary, one after another (`scripts/release/vercel-release.mjs`). So a Web Studio tab left open across the deploy still calls `/api/...`; those calls get 404 until the tab is reloaded, and nothing is saved meanwhile.

Staff edit media metadata in Web Studio. Core checks custody and release use when serving a published image.

| Method                              | Endpoint                                    | Auth        | Source file                                                  | Notes                                                                                                                                                                                                                                                                                                          |
| ----------------------------------- | ------------------------------------------- | ----------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET/POST/PATCH/PUT/DELETE/OPTIONS` | `/web-studio/api/*` (Payload REST handlers) | Staff/Admin | `apps/admin/app/(payload)/web-studio/api/[...slug]/route.ts` | Includes collection CRUD from Payload REST API; no upload since WP6 part 2b. Writes must be same-origin and refuse (`403`) any query where `overrideLock` appears in any decoded key or value, unless it appears once as the whole of one key with exact value `false`. GraphQL is disabled and returns `404`. |

### Public, tenant-scoped read APIs

The five prototype `/api/cms/public/*` routes (`pages`, `missionary-pages`, `project-pages`, `navigation`, `updates`) were retired in WP6 part 2a (AL-2679): the route itself answers `404`, and with `CORE_SERVE_UNDER_PATHS=1` an unstamped request to those paths is refused by the staff app's proxy with `403` before any route is reached. Public reads go through `@asym/api/cms/public`.

## Operational guarantees

- CI integration job executes SQL migrations + Payload migrations in deterministic order.
- Payload migration status is checked in CI to catch drift.
- Tenant access logic is covered with unit tests and focused Playwright checks.

## Phase 22 D17 current-state qualification

The earlier project wizard, Payload `fundId`, copied fund details and retired
project serializer provide migration evidence only. They do not establish the Page subject, an operational Ministry
Project, the D7 Giving destination, D6 progress, permissions, or publication.
The target runtime reads one operational D17 Page identity and its immutable
release-pinned Phase-10-safe subject snapshot; Payload remains presentation only
and anonymous public requests never join to raw source tables.

## Phase 22 D18 current-state qualification

The donor app reads immutable Core releases. This alone does not establish
the full D18 Public Ministry composition contract. Phase 5 owns reads and caching. Phase 22 owns current-serving
admission, public-ministry semantics, and adverse-first controlled-surface
convergence. No Asym-controlled response may bypass that current-serving
evaluation, and Payload `_status`, cached bytes, deployment state, or provider
acceptance cannot become a second public authority. See
[ADR-0135](../../adr/0135-release-bound-public-ministry-runtime-composition.md).

## Phase 22 D19 current-state qualification

The shipped single-person `missionary_id`, service-role data path, and any
page/CMS relationship are prototype and migration evidence only. They do not
make a Party, household, page, Designation, Support Assignment, or Field Account
the Missionary Ministry Page subject, and they grant no support access. The
target page references one CRM-authoritative organization-owned Ministry
Assignment. Every spouse, teammate, leader, and contributor keeps a separate
Party, principal, participant membership, display/contributor assignment, and
Phase 12 authorization. One optional Phase-21-owned Support Binding may connect
the Ministry Assignment to one Support Assignment, but public/CMS reads never
traverse raw financial tables and browser-visible credentials never decide
access. See
[ADR-0136](../../adr/0136-organization-owned-ministry-assignments-and-separated-support-access.md).

## Phase 22 D20 current-state qualification

The shipped generic Payload block builder, copied templates, free-form CTA
URLs, generic collection forms, and duplicated public/preview serializers are
authoring and migration evidence only. They are not Page Family Semantic
Catalog, role, profile, release, or compatibility authority. The target runtime
accepts only D20-certified family-qualified presentation, rejects unknown roles
fail closed, and serves a D2 release pinned to its exact catalog, renderer,
profile, content, locale, brand, and managed-reference generations. See
[ADR-0137](../../adr/0137-two-bounded-page-family-semantic-catalogs.md).

## Phase 22 D21 current-state qualification

The retired public CMS endpoints and donor helpers, the mock `/workers`
surface, Payload `_status`, free slugs and serializers are historical
implementation evidence. D21 prepares one complete dependency-closed Site/host/locale
cohort privately, then one separately authorized CAS advances its sole reader-
generation head. Before that event, legacy responses remain behind the Phase
5/10/D8 safety choke point or fail closed. After it, every request uses the sole
Phase 5/D18 gateway; disabling a Web Studio UI or rolling back a deployment may
not restore the old reader, raw Payload public path, mock source, or old cache.

A compatible legacy appearance is allowed only as a one-time normalized,
immutable, family-qualified D2 release in the new gateway. It is never a raw
request-time Payload read, fallback reader, or continuing legacy editor. D10
continues to own exact-version human preview; D21's distinct private full-
surface shadow creates no release, serving, Giving, measurement, cache, search,
or social-refresh truth. See
[ADR-0138](../../adr/0138-complete-public-ministry-surface-authority-cutover.md).

## Phase 22 D22 current-state qualification

D22 is not implemented by the current Payload collection lists and `_status`,
the public directory, or generic Mission Control **Needs attention** and task
records. Those surfaces are migration and UI evidence only. The target is one
private, derived, permission-filtered Public Pages operations projection with
exactly **To review**, **Needs attention**, and **All pages** views. It derives
source causes and their Page impacts without creating Page health or resolution
truth. Every action routes to the applicable current owner; optional shared task
lifecycle is non-authoritative and closes nothing. See
[ADR-0139](../../adr/0139-derived-public-page-operations-with-cause-owned-actions.md).

## Phase 22 D23 current-state qualification

D23 is not implemented by the retired `org-settings` route,
`tenants.org_settings`, Payload preferences or collection defaults, or any
client-side settings form. Those seams are migration and UI evidence only. The
target is one private, scope-first, disposable Public Page Setup & Settings
Projection over exact current source-owned versions. It stores no setting and
invokes only one current-authorized owner command per amendment. D23 failure
must not block public serving or a direct owner workflow, and no CMS status,
default, global save, or restore may activate D21, clear D22 work, publish a
Page, or mutate per-Page truth. See
[ADR-0140](../../adr/0140-derived-public-page-setup-and-settings.md).

## Phase 22 D24 current-state qualification

D24 is not implemented by current broad tenant staff/admin update access,
Payload locks, autosave/version history, `_status`, restore, Publish/Unpublish,
REST/GraphQL/Local API access, or the coarse CMS audit hook. Those are storage,
editor, and migration seams only. The target uses one exact Phase 12 staff
Page-content-edit capability, the D3/D20 semantic allowlist, and the D1/D24
server command to append an attributed ordinary Page Revision and CAS-advance
one coherent head. Actor-context Payload calls use `overrideAccess: false` and
`overrideLock: false`; Payload stores bounded private content/version bytes but
does not own staff authority, provenance, review, release, or the working head.
See
[ADR-0141](../../adr/0141-attribution-preserving-staff-authored-page-revisions.md).

## Phase 22 D25 current-state qualification

D25 is not implemented by current Payload autosave, locks, version history,
`maxPerDoc`, `_status`, restore, trash, audit hooks, or native publish. The
target derives action-specific current permission from existing owner heads and
stores no D25 lifecycle state in operational Postgres. Payload may hold one
private, coalesced recovery buffer beneath the exact Page-and-locale coherent
head, but a revision or candidate may reference only a sealed immutable
semantic version and digest. The adapter uses the fixed two-second trailing
dirty debounce, 15-second maximum wait, explicit save/flush, digest no-op
suppression, one in-flight write, and generation fencing. Blind native pruning
is disabled for the governed Page collections; D24's reconciler alone may
reclaim reference-proved scratch or inert prepares. Exact behavior must be
certified against the installed Payload prerelease. See
[ADR-0142](../../adr/0142-derived-editorial-actionability-and-bounded-recovery.md).

## Phase 22 D26 current-state qualification

D26 is not implemented by current Payload uploads, media configuration, terms,
autosave, roles, `_status`, version history, or native publish. The target uses
the existing D4/D5 final command to atomically freeze one exact candidate and
its actual-actor Public Content Sharing Attestation; D2 or D11 only pins that
candidate at release. No checkbox, D26 table, Page Boolean, rights or consent
system, public-render lookup, inherited evidence, fabricated legacy evidence,
or Payload-native bypass is permitted. See
[ADR-0143](../../adr/0143-candidate-bound-public-content-sharing-attestation.md).
