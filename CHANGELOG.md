# Changelog

## 1.9.2 - 2026-12-25

Patch release. No storage migration is required.

### Fixed

- **Time reminder timeline repaints when peak windows arrive or change.** The 24h timeline cache key now includes the peak windows, so a dashboard render that happens before its rate config loads (or after picking another model) no longer stays all grey for the rest of the hour while the badge and countdown are already correct.
- **Startup no longer clears the saved reminder model.** While the dashboard's rate config is still loading, the empty model list keeps the stored selection instead of overwriting it with an empty string.

## 1.9.1 - 2026-12-15

Hardening release: corrupt or truncated data now fails loudly instead of silently mis-pricing or double-counting, concurrent syncs can no longer lose batches, and the daily price pipeline reports failures instead of false success. No storage migration is required; existing records and old backups remain readable.

### Fixed

- **Data integrity.** Negative or infinite token fields are rejected per-field instead of entering totals. Fallback record ids now cover reasoning/session/key fields (no more collision overwrites), spend ids no longer change on every restore (re-restoring a backup no longer re-adds the same spend), and a corrupt stored record map no longer marks the schema migration complete. Day-anchored import copies are only hidden against crawl rows from the same day, and rows stored under the legacy inclusive-output encoding now match their crawl rows instead of double-counting.
- **Imports reject damaged files instead of partially applying them.** Unterminated CSV quotes, XLSX shared-string cells without a value, and ZIP entries failing CRC or with a corrupt central directory are now errors. ZIP fixtures in tests now carry real CRCs.
- **Pricing guards fail closed.** A corrupt or negative vendor-reported amount is unpriced instead of billed as $0 (or a negative price); an empty flat rate table no longer validates; price-list drift detection follows fingerprint/alias resolution to the shipped list; rows listing only one side of a token-threshold price pair fail the opencode preset build instead of emitting an empty table, and malformed extract-preset rules fail the build instead of being skipped. "Reset to preset" in Settings now refuses to overwrite your price list when the shipped preset fails to load, and backs up the current list before a successful reset.
- **Vendor parsers fail closed on layout drift.** Z.ai: duplicate model ids throw, `USD`-prefixed prices parse, and `cacheRead > input` is rejected per model. TypeSafe reads the per-Mtok column from the header order (with a sanity check against swapped pairs). Meta reads the Ember model id and its context threshold from the page. MiMo imports throw when a required token column is missing instead of importing all-zero rows. OpenRouter retries 429/5xx windows with `Retry-After` backoff instead of aborting the 365-day crawl, and the opencode sync restarts a bounded number of times with a cleared cursor when the server returns 409.
- **Concurrent syncs cannot lose batches.** Crawl/local writes to each store are serialized per store, and the auto-sync tab id is persisted so a service-worker restart no longer leaks opened Console tabs.
- **Price pipeline honesty.** Crawl commit headers are written as invariant UTC ISO (the cursor no longer drifts by hours from culture-formatted local times), a failed commit fetch stops the run with a non-zero exit instead of being skipped forever, and the manifest `--check` is line-ending-insensitive.
- **UI robustness.** Popup load failures now show an error instead of freezing on the placeholder (with sequence-guarded status reloads and a trailing-edge throttle); the time reminder follows rate-config changes, renders `NO RATES` for a null window list instead of crashing, and rebuilds its timeline once per hour instead of every second; aggregated and single-model daily tables sort independently; the heatmap no longer produces NaN opacity when the maximum is zero; the import picker accepts `.zip` backup files; a failed backup export surfaces an alert.

### Security

- The Groq session-JWT read and the crawl-completion message are now bound to their vendor sender (like crawl data already was), and crawl-done counts must be non-negative numbers.
- Update-banner links are restricted to this repository's releases pages.
- Parser modules loaded by the price-watch tools are allowlisted to the declared vendor parsers, and the probe tool no longer prints credentialed response snippets.

### Changed

- **Developer-facing tools and CI are stricter.** GitHub Actions are pinned by commit SHA, CI runs with least-privilege permissions, a timeout and concurrency cancellation, and the Node version is pinned via `.nvmrc`. Release builds run the test suite first, fail when the CHANGELOG section is missing, exclude `.env*` files from the zip, include `LICENSE`, and ship a `.sha256` alongside the archive. Backfill, probe and cost-gap verification now exit non-zero on real failures (including "no records matched") instead of reporting false success.

## 1.9.0 - 2026-12-02

This is a major update: the price list is now versioned and can be refreshed from GitHub without reinstalling the extension, and many previously unpriced models now have prices.

### Added

- **Versioned remote price list.** `shared/unified.preset.json` now carries a `version` (date). The dashboard fetches the latest version from GitHub at most once per day (on first load), caches it locally, and falls back to the cached or bundled copy when offline. The existing "Update price list" notice and Undo flow are reused, so user-edited prices are never silently overwritten.
- **Manual / provisional prices for models without an official per-token price.** Grok 4.1 Fast, Beam, Crouton Alpha (Muse Ember), Fledge Alpha (Inkling 2 Small), Ant Ling variants (Ling 3.0 Flash, Sante, Fin), Arcee Trinity Large Preview and Tongyi DeepResearch 30B are now priced. Arcee and Tongyi entries are marked provisional until the vendors publish official rates.
- **Stealth reveals priced via aliases.** `sherlock-dash-alpha` / `sherlock-think-alpha` now resolve to Grok 4.1 Fast non-reasoning / reasoning through `model-aliases.json`.
- **Free Beam variants priced.** `beam-free` and `beam-contributor` are billed at the hosted rate ($0.40 / $1.20 per 1M) instead of showing as unpriced.

### Changed

- **Price list updates no longer require an extension update.** The dashboard compares the stored list against the remote shipped list and offers a one-click update with Undo.
- **CI keeps the price list current.** `price-watch` rebuilds `unified.preset.json` and commits it automatically, so the remote copy tracks daily price changes.
- **`cookies` permission added** to `manifest.json` so the Groq crawler can read the httpOnly session cookie. Optional host access for `console.groq.com` / `api.groq.com` still has to be granted under Settings → Vendors for the cookie read to succeed.

### Fixed

- **Unpriced model count reduced.** Iceman Contributor, Crouton Alpha, Fledge Alpha, Ling variants and Beam no longer appear as unpriced where a price is available.
- **Groq sync no longer reports "not logged in".** Groq moved the `stytch_session_jwt` to an httpOnly cookie on `.groq.com`, so `document.cookie` in the content script could never see it. The crawler now reads the cookie through the extension `cookies` permission (background-mediated `chrome.cookies.get`), with the old `document.cookie` path retained as a fallback. Org ids and the JWT are still discovered at runtime; nothing is hardcoded.

## 1.8.2 - 2026-11-22

The shipped price list is current through 2026-11-22: Tencent Hy4 Flash and Google Gemini 4 are priced from official sources, so `hy4-flash-free` no longer shows as unpriced.

### Added

- **Google Gemini 4 is watched daily (`google-official`).** Gemini 4 publishes an intro rate that rolls into a list rate inside one table, so the parser keeps the dated chain verbatim (`versions`) instead of treating the page as one diff step. `gemini` joins `PREFERRED_BY_SERIES`, and the older hand-transcribed Gemini rows stay as they are.
- **Tencent Hy4 Flash** is priced from the official page (snapshot 2026-11-16): $0.07 / $0.281 / $0.003 per 1M input / output / cached input.

### Fixed

- **`hy4-flash-free` showed as unpriced on 1.8.1.** The model first appeared on 2026-11-16, a week after 1.8.1 was built, and its paid sibling `hy-4-flash` got a rate group only that same day. The price list ships inside the extension, so "Reset to preset" on 1.8.1 kept reloading the 1.8.1 copy and could never price it. 1.8.2 carries both: the free id resolves through its `hy:4:flash` fingerprint to the `hy-4-flash` group. It deliberately has no literal `assign` key, so looking for `opencode:hy4-flash-free` in the JSON will not find it even while pricing works. A customized stored list is offered **Update price list** in the unpriced notice.

### Security

- **ZIP prototype pollution guard.** A crafted ZIP entry named `__proto__` could replace the `files` object's prototype; the reader now builds the map with `Object.create(null)`.
- **XLSX relationship target validation.** Relationship targets containing `..` or backslashes, or resolving outside `xl/`, are now rejected instead of being read as arbitrary archive entries.
- **Heatmap tooltip escaping.** The heatmap tooltip heading is now passed through `escHTML` before injection.

## 1.8.1 - 2026-11-09

### Fixed

- **The dashboard works again.** The sender check no longer excludes extension pages opened in a tab. `chrome.tabs.create` sets `sender.tab`, so `get-status`, `get-database`, import and clear were all rejected with `forbidden`. Content scripts remain limited to the allowlisted message types and their vendor host.
- **Vendor crawls load their mappers again.** Web-accessible resources no longer set `use_dynamic_url`; the dynamic URL made `import(chrome.runtime.getURL("vendors/.../mapper.js"))` fail for every crawl vendor.
- **An invalid `costScale` is unpriced instead of billed at the raw 1e8 value.** A zero/non-finite scale now returns `unpriced` (visible in the dashboard's unpriced badge) instead of dividing by 1.
- **DeepSeek includes today's usage.** The scan ends at tomorrow's +08 midnight, and a failed hourly request is reported as partial data instead of discarding the whole sync.
- **CommandCode retries transient failures and keeps successful days.** 429/5xx/network errors get backoff; 401/403 report "not logged in"; one bad day no longer aborts the batch.
- **The CSV formula guard accepts real numeric spellings.** `-.5`, `+.5`, `1.` and `1e3` are preserved; text such as `+1_000` still gets the `'` prefix.
- **Zip and backup imports are bounded.** Entry/total/entry-count limits and truncated-entry checks prevent zip bombs; files over 256MiB are rejected before parsing.

### Security

- Content scripts can no longer clear, import or read the whole database; `vendor-crawl-data` is pinned to its source host.
- `__proto__` record ids stay own keys; dashboard escaping uses the full `escHTML`; update links are restricted to GitHub; the extension CSP now uses `object-src 'none'`.

### Changed

- Removed the unused DeepSeek export-import module and its tests, and pruned dead CommandCode mapper tests.

> **Upgrade note.** No storage migration is required; existing records and old backups remain readable. A backup larger than 256MiB (or a truncated zip) is now rejected instead of partially imported.

## 1.8.0 - 2026-11-07

### Added

- **Backup is one `.zip` package.** Export downloads `opencode-usage_backup_<stamp>.zip` holding the settings JSON plus the records CSV split into 4MiB parts (every part repeats the header). Import reads the zip and restores both halves; old loose files (single `records.csv`, settings JSON, opencode JSON) still restore, and the opencode JSON path is chunked like the CSV path so big files no longer fail as one message.
- **Oversized record stores shard automatically.** Maps over 3MiB split into `base_YYYY-MM_NNNN` shards (small stores stay one key); readers merge legacy + shards with shards winning, writers re-shard, and a v3 migration moves old monoliths in one-base-per-startup runs with legacy read-through until done.

### Fixed

- **The dashboard loads large stores again instead of failing with a 64MiB message error.** `get-dashboard-data` used to return the whole merged snapshot in one `chrome.runtime.sendMessage` response, so a large local import plus API store crossed Chrome's 64MiB message cap and the dashboard stopped at "Failed to load data". The background now slices the snapshot into 4M-character chunks (never splitting a surrogate pair) and the dashboard joins them before parsing; the records stay in `chrome.storage.local` and nothing is deleted. Tests cover lossless reassembly and the surrogate boundary.
- **Hardened the new paths.** Chunked transfers are pinned by id (concurrent loads and worker restarts restart cleanly instead of interleaving), record stores treat `__proto__` ids as plain keys, and byte budgets are measured in UTF-8 bytes.

> **Please update.** If your dashboard shows "Failed to load data" (or your stored data is approaching 64MiB), update to 1.8.0 and reopen the dashboard: loading, export and import work again with no action needed — old monoliths migrate to shards automatically in the background and nothing is deleted.

## 1.7.0 — 2026-10-28

Groq syncs on the first click after opening its console tab, LongCat-2.5-Preview is priced from an official crawl, and the unpriced notice can refresh an out-of-date price list even when only one model is recoverable.

### Added

- **Price-watch: LongCat official (`longcat-official`)** — the first source that fetches more than one page: LongCat (Meituan) publishes one VitePress pricing page per model, so `VENDORS[...].pages` fetches `longcat.ai/platform/docs/pricing/longcat-2.5` and `/longcat-2.0` and `mergeSnapshots()` folds them into one committed snapshot under `extension/vendors/longcat-official/price-snapshots/` (a model named by two pages refuses, rather than letting the last page win). Each page renders its table twice — USD for the `longcat.ai` edition, CNY (`¥`) for `longcat.chat`/`longcat.com` — so the parser keys off the `$` cells and the model identity comes from the page `<title>`; a missing title, a missing row or a non-USD-only page fails closed. The published column is the limited-time discounted price, which is the current pay price. `PREFERRED_BY_SERIES.longcat` now points here, so the hand-transcribed LongCat-2.0 override is gone and **LongCat-2.5-Preview** ($0.30 / $1.20 / $0.006 per 1M input / output / cached input) is priced for the first time.

### Fixed

- **Groq sync no longer needs a second click after it opens the console tab.** The first click created the tab and messaged the content script after a fixed 1.5 s, so the crawl often read the console's *previous* `stytch_session_jwt` (the page provisions/rotates it while booting) and failed with "session expired" — the retry only worked once the page had finished loading. The background now waits for the tab's `status === "complete"` (event-driven, 15 s cap, no fixed delay) before messaging, and the Groq crawler treats a missing or rejected key as a wait rather than a failure: it polls up to 20 s for the cookie to appear or rotate, then retries with the new JWT; a genuinely dead session aborts the crawl immediately instead of stalling on every window. Both paths are covered by tests.
- **The unpriced notice offers "Update price list" even for a single recoverable model.** The saved-list drift prompt only fired at ≥3 recoverable or ≥5 repriced models, so a new model that the shipped list *can* price (e.g. `longcat-2.5-preview-free`, one record) sat in the unpriced badge with no way to act: the badge said "assign it in Settings → Pricing" while the shipped list already had the rate. `computePresetDrift()` now also reports `offer` (the drift is material **or** the notice is already listing models the shipped list can price), and the dashboard's unpriced notice keys its button off that — one new model is enough, because the user is looking at the unpriced list anyway.

## 1.6.0 — 2026-10-26

Backups are self-contained and restore sanely on another browser: the records CSV now carries the spend ledger, a two-file restore always reports both files, and opencode's first sync after a restore no longer re-scans its whole retention window. Export filenames are stamped to the minute.

### Added

- **The spend ledger rides in the records CSV.** `recordsToCSV` appends `kind="spend"` rows (`SPEND_COLUMNS`, after the unchanged 27 record columns), so a records-only restore still keeps what you paid; `csvToSpendEntries` reads them back and the dashboard merges by id into `spendEntries`. The settings JSON keeps carrying the ledger too, so either half restores the full picture and older CSVs (no spend rows) restore exactly as before.

### Changed

- **Backup filenames are stamped to the minute, in local time**: `opencode-usage_settings_2026-10-26_14-32.json` and `opencode-usage_records_2026-10-26_14-32.csv` (`exportStamp`). Two exports in one day no longer overwrite each other, and the name reads as the moment Export was clicked.

### Fixed

- **A restored backup now counts as known data for the next opencode sync.** The crawler's early-stop marker (`newestStoredTime`) read only the API store (`opencodeImportData`), while a restore routes every opencode row into the local store (`localImportData`) — so the first sync after moving to another browser logged `stopAt=(none, full scan)` and re-walked the whole ~30d retention window. The marker now spans both stores through `newestTime` (shared, tested), so an incremental sync stops at the newest restored record (minus the 1-day overlap). Records were never double-counted: the store is id-keyed. The export carries no fingerprint column by design — `fingerprintOf()` derives it from model + token counts + time bucket when deduping.
- **A two-file backup restore always reports both files, and a large records CSV no longer fails as one blob.** Records are sent to the background in 5,000-row batches (`chunkRecords`, pure + tested), so an oversized `import-local-data` payload can't take the whole restore down. The shared summary now survives a failed dashboard refresh, and a restore that adds nothing says "no new records" instead of looking like a no-op.

## 1.5.0 — 2026-10-24

This release keeps prices current after an update: the dashboard now detects a saved price list that fell behind the shipped one and refreshes it in one click. Price-watch adds MiniMax and resolves every stealth label it knows, and model-watch reads ids and names separately.

### Added

- **Stale price list detection with a one-click refresh.** The Pricing board saves the whole price list the first time it is touched (even the master toggle), so an update that improves `shared/unified.preset.json` never reached that user until they pressed "Reset to preset" — a step nothing told them about. `shared/preset-drift.js` (pure, tested) now compares the saved list with the shipped one against the user's own records: unpriced models the shipped list can price, plus models whose bill would change. When the gap is material (≥3 recoverable or ≥5 repriced models) the dashboard's unpriced notice offers **Update price list** directly — no Settings trip — naming what it fixes and how many self-priced models it would unprice, and keeps the replaced list in `unifiedPricingPrev` so the same notice can **Undo** it. The reset only swaps the price list; the unified-pricing on/off choice and every record are untouched.
- **Price-watch: MiniMax official (`minimax-official`)** — daily crawl of `platform.minimax.io/docs/pricing/overview.md` (the `/docs/guides/pricing-paygo` path 308-redirects there), committed to `extension/vendors/minimax-official/price-snapshots/`. Reads only the Standard tier (Priority is 1.5x `service_tier` and must not overwrite the list price), resolves `~~old~~ new` promos to the live price, and folds the `> 512k` row into MiniMax-M3's 512k tier. No cache-write column is published, so `cacheWrite` stays 0.
- **Every Space Bunny spelling prices as MiniMax M3.1 Flash.** MiniMax confirmed on 2026-10-19 that Space Bunny was M3.1 Flash under an anonymous label, and opencode renamed the listing to `minimax-m3.1-flash-free` (old id `space-bunny-free` deprecated). The reveal is declared once in `tools/model-aliases.json` as a vendor-neutral token, so `opencode:space-bunny`, `commandcode:stealth/space-bunny-alpha`, `openrouter:alpha-space-bunny-test` and any future spelling resolve to the official $0.15 / $0.60 / $0.015 group - never the third-party spacebunnymodel.com table removed in 7d73035.
- **Price-watch: TypeSafe Jev (`typesafe-official`)** — daily crawl of `docs.typesafe.ai/models.md` for Jev 1.13/1.14 pricing ($0.042/Mtok input, output free), committed to `extension/vendors/typesafe-official/price-snapshots/` and folded into the unified preset.
- **Price-watch: Z.ai official (`zai-official`)** — daily crawl of `docs.z.ai/guides/overview/pricing` (USD per 1M tokens), committed to `extension/vendors/zai-official/price-snapshots/`. It reads every 5-column `Model / Input / Cached Input / Cached Input Storage / Output` table and ignores the 2-column tool/image/agent ones, so one parser covers GLM-5.3, 4.x and the vision/OCR rows (19 priced models). "Cached Input Storage" is a storage promo, not a per-token write, so `cacheWrite` stays 0; `-`/`\` cells bill nothing and become 0; all-"Free" rows stay unpriced (a genuinely free model needs an authored 0/0/0/0 override, as with `big-pickle`). `PREFERRED_BY_SERIES.glm` now points here, so the hand-transcribed `OVERRIDE_RATES` block for GLM-5/5.1/5.2/5.3/5.3-Flash is gone — the parser reports the same numbers and adds the 14 models the overrides never covered.

### Changed

- **Stealth reveals are data, not per-vendor literals.** `tools/model-aliases.json` maps a lowercase token (`space-bunny`, `ox-alpha`, `x-preview-f`) to its real model; the builder unions that fingerprint with the canonical model's and emits an internal `alias:<token>` assign key, and `shared/unified.js` resolves an unassigned id whose text contains the token (longest match wins). The old `AUTHORED_FOLDS` stealth rows (opencode/OpenRouter ox-alpha and Space Bunny) are gone, so a new vendor reporting the same label needs no code change; alias keys are never shown as model chips or picker entries.
- **MiniMax-M3's hand-transcribed rate is gone**; the new parser owns it (identical numbers), so `PREFERRED_BY_SERIES.minimax` keeps the official table ahead of any resale row. M2.5/M2.7 stay hand-transcribed: the page has delisted them (they retire 2026-11-18), and dropping their price would leave historical usage unpriced.
- **CommandCode is watched again, now as a names-only catalog under the `warn` policy.** b8dd9c6 dropped it because a rotating catalog under the `block` policy left the daily run red with nothing to act on. It returns with `names: true`: `extension/vendors/commandcode/models.snapshot.json` keeps `{id, name}`, and `build-unified-preset.mjs` unions `fp(id)` with `fp(name)` **only when the name already has a price**. Routing ids that carry deployment noise therefore adopt the price of the model they name - `nvidia/nemotron-3-ultra-550b-a55b` ("Nemotron 3 Ultra", $0.63/M) now prices with no per-id entry - while an unpriced or delisted name can never invent one. A drop is reported, never blocked.

### Fixed

- **Price watch reads both OpenAI price tables again.** `pricing.md` split its Standard section into a short/long-context table (with 30m/12h cache-write columns) plus a plain Input/Output/Cached-input table, which the position-based parser read as 11 models and rejected as layout drift. Columns are now read by header name across both shapes; the 30m write column is the `cacheWrite` (12h is ignored — one cacheWrite per entry). Prices are unchanged; the 4 legacy rows OpenAI dropped (`babbage-002`, `davinci-002`, `gpt-3.5-turbo-1106`, `gpt-3.5-turbo-instruct`) are allowlisted in `tools/snapshot-shrink-allowlist.json`.

## 1.4.0 — 2026-10-18

Track what you actually paid alongside what the usage was worth. Settings → Spend is a manual USD ledger (platform + date + amount + note) with add/edit/delete, and the dashboard gains a Spend vs Value card (total spent vs usage Value with a value/spend ratio).

### Added

- **Settings → Spend ledger.** Manual USD entries per platform and date with add/edit/delete/clear-all, a month-by-month spend table, and a total / last-12-months / entries summary. Entries persist in `chrome.storage.local` (`spendEntries`), are normalized and validated on read, and ride along in the settings backup export/import.
- **Spend vs Value card.** Dashboard KPI showing total spent (date-filtered) against usage Value, with a `Nx` value-per-dollar ratio (`-` when nothing is spent).
- Pure ledger helpers in `shared/spend.js` (normalize/validate/aggregate/ROI, no chrome/DOM) covered by `tools/tests/spend.test.mjs`.

### Changed

- **Removed the Avg Cache Hit Rate KPI card.** Per-model hit rates still live in chart 5 (Cache Hit Rate by Model) and the workspace/model tables; only the summary card is gone. Its `maxHitRate`/`minHitRate` aggregate fields are removed with it.
- The Spend date picker reuses the filter bar's shared calendar grid instead of its own copy.

## 1.3.0 — 2026-10-14

Costs come from exactly two places now: the vendor-reported amount, or the unified price list. New vendor: Groq. We recommend leaving unified pricing on — vendor APIs keep changing or dropping fields, and one day a field we rely on may be gone.

### Added

- **`groq-official` crawl vendor** (opt-in under Settings → Vendors). Syncs the same `/platform/v1/organizations/{org}/activity` endpoint the Groq console Usage page uses (Stytch JWT + org header, orgs auto-discovered), one record per day × model × API key with vendor-reported USD cost. Keeps `unifiedPassthrough`: per-second audio billing (e.g. whisper `num_seconds_billed`) has no token-rate expression, so the vendor spend stays authoritative in both modes.
- **CI now reads the crawl artifacts.** A new test suite parses every committed price snapshot and model snapshot, recomputes each vendor's `rates.preset.json`/`rates.source.json` from its snapshots, and rejects any shrink that is not named in `tools/snapshot-shrink-allowlist.json` — these files previously passed CI without anything reading them.

### Changed

- **No more rate-table estimation.** A record bills its own `vendorCost` when the vendor reports one, and bills **0** when it does not. The author-maintained fallback tables no longer price anything at render time; they survive only as an input to the unified preset and as peak/off-peak window definitions.
- **Consequences:** with unified pricing off, `deepseek-official` and `mimo` (tokens only, no reported amount) and opencode records the Console sends `cost: null` for bill 0; their `savings` column is 0. With unified pricing on (the default) token vendors are unchanged — deepseek/mimo are priced from their official group.
- **Recommendation: keep unified pricing on.** Vendor-reported fields shift without notice (opencode already removed `usage/rows` and now sends `cost: null` for some rows); the unified list prices from the makers' published rates with daily watches, so history stays comparable even when a vendor stops sending a field.
- **Settings → Vendors** cost-basis line for a token-only vendor reads `cost 0 (no vendor cost)` instead of `cost estimated`.
- **A partial scrape is refused, not committed.** Both watchers now compare the freshly crawled model count against the committed one and abort the write when it drops, naming the ids that would disappear (`--allow-shrink`, or the workflow's `allow_shrink` input, accepts a real retirement). Previously only wholly empty payloads were rejected, so a truncated response could silently gut a snapshot.
- **The shrink policy is per source.** A count drop on a stable catalog (`commandcode`) still blocks the write, but `opencode`'s gateway catalog is regenerated per request and legitimately rotates, so a drop there is recorded and warned about instead of failing the daily run.
- **A failing source no longer blocks the healthy one.** `model-watch` and `price-watch` still fail red, but the sources that parsed are committed in the same run instead of being discarded with the failure.
- **The openai parser fails closed on a duplicate model id** instead of keeping whichever row it read last.
- **`rates.source.json` provenance is now enforced.** For parser-backed official vendors it is a generated mirror of the price snapshots; the daily job refuses to overwrite a file it would not itself have produced, so hand-editing one there no longer disappears silently.

## 1.2.0 — 2026-09-29

The dashboard no longer freezes on open, and a filter change no longer re-scans the whole history three times.

### Changed

- **Staged, observable load**: settings → storage read → parse → normalize → aggregate → charts, yielding between stages, behind a full-screen progress overlay. Countable stages show a real n/N; nothing fakes a percentage. Filter/table/chart interactions are gated until the first render lands.
- **One merge per open**: opening the dashboard no longer pre-builds and writes the merged snapshot (`handleOpenDashboard` stopped calling `sendDashboardData`), so the pipeline runs once instead of twice. `sendDashboardData` now only refreshes `cachedMeta`; the full `cachedData` snapshot is no longer written (the legacy key is kept, never deleted).
- **Charts update in place** (`chart.update("none")`) instead of destroy/recreate, and the yearly heatmap reuses its ~371 cells when the week layout is unchanged (measured 93% reuse), repainting only the cells whose shade moved. Chart animations on filter change are gone by design.
- **One full scan per render**: `aggregate()` now also emits the date-range-free `dailyAll`/`hourlyAll` maps the yearly heatmap consumes, and the unpriced-model set is memoized by a data version — the separate heatmap and unpriced scans are gone.
- **Decorative canvas pauses during load** and runs at ~30 fps steady state.
- **Popup status line** reads `Dashboard opened (N records)`; the always-false `cached`/`latest` qualifier is retired.

### Fixed

- Clicking the hourly view-toggle buttons before the first load no longer throws (the handler is gated behind the data-ready flag).

### Added

- `tools/tests/data-safety.test.mjs` — record stores survive imports (union preserved, repeat import idempotent, `cachedMeta`/`localImportMeta` kept, `cachedData` optional).
- `tools/bench/dashboard-load.mjs` + smoke test — deterministic load benchmark with median-of-N and a no-op pricer control.

## 1.1.2 — 2026-09-27

opencode removed `GET /console/api/usage/rows` (404), so the sync moves to the Console request log.

### Fixed

- **opencode data source**: `GET /console/api/request-logs?category=inference` (session cookie + `x-org-id`), `cursor` + `until` pagination, one record per succeeded inference request. Retention is ~30d, so a full sync covers the window instead of full history.
- **opencode mapper**: request-log schema (`startedAt` ms epoch, single `cacheWriteTokens` bucket, numeric `cost`, no `billingSource`); non-succeeded and non-inference rows are skipped. Rejected rows carry no tokens/cost and never reach the store.

## 1.1.1 — 2026-09-25

Official prices only: the unified list now takes every rate from the model maker's own published pricing, guarded by two daily watches.

### Added

- **model-watch**: a daily job diffs opencode and commandcode model-id snapshots and reports additions/removals in the job summary; the snapshot is committed only when it changes (tests run before the commit).
- **price-watch** covers six sources — DeepSeek, MiMo (official models API), xAI, OpenAI, Qwen and Tencent — each with its own fail-closed parser and committed price history.
- The unified price list ships **enabled by default**; the dashboard and Settings → Pricing toggles remain as opt-outs.

### Changed

- **Unified prices come only from official sources.** go.mdx resale prices drop out as a rate source; legacy go.mdx pricing survives only in the pre-unified path, reached when the unified list is switched off. 17 parser-less groups carry authored official overrides with citations.
- price-watch is fail-closed: any source failing fails the whole run (no commit). On an actual diff it rebuilds the unified preset, runs the test suite, and commits the regenerated preset together with the snapshot.

### Fixed

- Three wrong override rates corrected against first-party evidence: `o1-mini` ($1.1 / $4.4, the stale value was the 2024-09 launch price), `gemini-2.0-flash` ($0.1 / $0.4 / $0.025 — the old $0.15 / $0.6 never appeared on any Google page), and `laguna-s-2.1` (official $0.10 / $0.20 / $0.01 instead of an OpenRouter promo price).
- Removed the `gemini-2.5-flash-8b` override — that model id never existed; the rate was copied from Gemini 1.5 Flash-8B.
- `big-pickle` prices as free (all-zero) instead of unknown: an authored all-zero override now counts as a price.
- `nemotron-3-ultra` keeps a marked-provisional rate (NVIDIA publishes no per-token price yet), and its `-free` sibling is pinned to the same group and rate.

## 1.1.0 — 2026-09-20

opencode now syncs from the Console Usage API instead of crawling the RSC `/_server` protocol.

### Changed

- **opencode data source**: `GET /console/api/usage/rows?range=all` (session cookie + `x-org-id`), cursor-paginated, one record per request. Full history via `range=all`; incremental via `since`. Records land in `opencodeImportData`.
- **opencode cost**: always the Console-charged amount (`cost_micro_cents / 1e8`). Peak/offpeak is labelled from the record's timestamp and the model's rate windows, so the split stays meaningful without changing the price.
- **Usage link**: the popup's "Open Usage" link and the auto-opened tab now use `/console/<org>/usage` (was `/workspace/<workspace>/usage`).
- **Popup button**: "Crawl <vendor>" → "Sync <vendor>" (Shift = Full Sync).
- **Import Usage (opencode)**: records are now upserted by content fingerprint (`model|input|output|reasoning|cacheRead|cacheWrite`, ±2 min), checked under both output encodings (no date cutoff). A duplicate merges into the stored record (filling missing fields; the API store wins on conflicts) instead of being skipped or double-counted. Old crawl backups can therefore be restored alongside the live API history.

### Removed

- The opencode RSC crawler: `interceptor.js`, `crawl-worker.js`, the OPFS cache, the D23 output heal, and the `/workspace/.../usage` crawl path. Other vendors are unchanged.

## 1.0.0 — 2026-09-15

Multi-vendor support, a unified price list, and version-aware pricing. **This is a breaking release — read the upgrade notes.**

### ⚠️ Upgrading from 0.8.x

1. **Remove the old extension before loading this one.** `chrome://extensions` → remove the 0.8.x card → **Load unpacked** → select the `extension` folder. Two copies would both crawl and double-count.
2. **Your usage history is kept.** opencode crawl data lives in OPFS on the `opencode.ai` origin, independent of the extension ID. After loading, open your opencode.ai Usage page and click **Crawl Now** to rebuild it.
3. **Your settings reset once.** This release pins a stable extension ID (`key`), which changes the storage namespace one time. Re-set: the peak-reminder toggle/model, workspace display names, enabled vendors, and default crawl vendor.
4. **Custom Rate Settings from 0.8.x are not carried over.** Costs fall back to the shipped price tables; edit them in **Settings → Pricing**. (The 0.8.x rates JSON is not importable by 1.0.0.)
5. **Local DB imports must be redone.** Records imported with `tools/import-local.mjs` are stored in extension storage (not opencode.ai) and do not survive the ID change — re-run the tool and **Import Usage** again.

### Added

- **Multi-vendor usage**: opencode, OpenRouter, DeepSeek, CommandCode, MiMo — separate pipelines, one dashboard. Enable per vendor in **Settings → Vendors**; each optional host is requested on first enable.
- **Unified pricing**: one user-authored price list for every vendor, keyed by `<source>:<model>`, with per-model rate groups and versioned rates. Recompute costs at any time.
- **Fingerprint grouping**: rate groups are derived from a model fingerprint (series / version / variant), so spelling, routing-prefix and date-stamp variants collapse into one group. Unenumerated spellings still resolve through a fallback key.
- **Version-aware pricing**: each rate carries effective and retired versions; peak windows come from the version in force, so a superseded promo stops announcing. A retired version no longer prices history.
- **Import Usage**: a single entry that accepts MiMo XLSX, opencode local JSON, vendor exports, and backups (multi-select a mix of types).
- **Settings → Database**: lists every usage store and where it lives (OPFS vs `chrome.storage.local`), with per-record and per-store deletion for extension-owned stores. Records are grouped by bucket membership, so each one appears exactly once. Backup export lives here.
- **Export Backup**: one button, two disjoint files — `opencode-usage_settings_*.json` (settings + pricing) and `opencode-usage_records_*.csv` (every record, every source, with lossless `raw`). Import restores either.
- **Stable extension ID**: a `key` in the manifest pins the ID so the folder can be moved/re-cloned without losing data.
- **Storage migrations**: storage carries a `schemaVersion` and additive, idempotent migrations run at startup.
- **How it works diagrams**: each pipeline section renders a self-drawn SVG flowchart alongside its notes.
- Automatic per-vendor price presets and a price-watch workflow.

### Changed

- Cost source is per vendor: token-derived by default, or vendor-reported spend where trusted (OpenRouter, CommandCode).
- Records are canonical and immutable; costs are recomputed on render, so a corrected price retroactively fixes history.
- Dashboard settings are split into General / Vendors / Pricing / Database / How it works. The local-import how-to moves to **How it works**, Backup to **Database**, and General keeps only crawl and display options.
- The popup and dashboard share one copy of the switch, time-reminder card, heatmap and custom-select/resizable-editor widgets, with no visual change.
- Guardrails: CI verifies the generated manifest and registry, runs the test suite, and fails if the manifest version falls below the latest tag.

### Fixed

- Day-granular records billed the oldest rate version; the migration backfills each map's `time`/`v` (DeepSeek flash cache-hit $0.028 → $0.0028).
- The pricing board no longer lists a structurally-billed model as Unassigned — pricing and the board resolve a chip through one fingerprint rule, and structurally-pinned chips are marked.
- Restored the vendor alias folds lost in the fingerprint refactor (deepseek-chat/reasoner, the flash expiry label, and the muse-spark contributor lines).
- The peak-reminder picker drops retired and flat-version models and heals a stale selection.
