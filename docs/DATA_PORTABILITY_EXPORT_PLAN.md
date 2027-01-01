# Full Data Portability Export: Architecture and Implementation Plan

Covers [sshf-api #85](https://github.com/Stars-and-Stripes-Honor-Flight/sshf-api/issues/85).
The companion UI that exposes this export to administrators is
[sshf-ui #144](https://github.com/Stars-and-Stripes-Honor-Flight/sshf-ui/issues/144).

**Status:** decisions 1–6 (2026-12-20) and follow-up decisions A–D
(2026-12-28) are recorded in [Section 10](#10-decisions).
The v2.3.0 buffered implementation shipped in PR #257 (`be30d82`) and
crashed Cloud Run on 2026-12-28 (`Memory limit of 512 MiB exceeded`).
The maintainer approved a two-pass streaming rewrite on 2026-12-28;
see [Section 12](#12-streaming-rewrite-flat-memory).
This document is the design and test-first plan for `#85`.
The streaming Phase 1 PR adds this plan update and the failing tests
only. Production code, Cloud Run workflow flags, and `docs/DEPLOYMENT.md`
change in streaming Phase 2 after maintainer review of the tests.
API version stays **2.3.0** (same endpoint and response contract).

Copied from `origin/85-api-database-update-full-export-functions` at
commit `1a9db22` and updated with the approved decisions and the
corrections from the 2026-12-28 read-only review of `origin/main`
(`43cd856`, API 2.2.0). That source branch is not merged.

## Background

The original issue definitions referenced unpublished CouchDB list functions
(`veteran-full-csv.js` and `guardian-full-csv.js`). That approach fell out of
sync whenever new document properties were added, and operational exports have
since moved into the API (`routes/exports.js`, `models/export_csv.js`).
`couchdb/design/basic/` no longer defines list functions.

Going back to first principles: Stars and Stripes Honor Flight owns its data
and needs a reliable, zero-maintenance way for authorized administrators to
extract **100%** of Veteran, Guardian, and Flight records (plus any legacy or
future document types) in both lossless JSON and flattened tabular CSV formats.
At the same time, bulk extraction must stay tightly gated, rate-limited, and
audited so everyday users cannot pull the entire database onto a laptop.

---

## Summary

| Piece | Behavior |
|---|---|
| Endpoint | `POST /exports/full` |
| Permission | `exports:admin` (`FULL` only; not `READ`, `WRITE`, `MEDICAL`, or `REVIEW`) |
| Data source | Main logistics CouchDB database (`DB_NAME`) only, via paged `GET /_all_docs?include_docs=true` |
| Raw fidelity | Raw CouchDB JSON verbatim (never instantiate `Veteran`, `Guardian`, or `Flight` classes) |
| Flattening | Recursive dot-path flattening, 2-pass dynamic column union. Stored fields stay 1:1. The only derived parent-CSV columns are `<path>_count` values that signal child rows (Decision A). |
| Child tables | Normalized CSVs for `*.history` arrays and `Guardian.veteran.pairings`; compact `JSON.stringify` for other arrays |
| CSV safety | RFC 4180 quoting plus formula-injection prefix (`'`) for leading `=`, `+`, `-`, `@`, `\t`, `\r` on **string** cells only. Numeric negatives are written as-is. Cells are not trimmed. |
| JSON format | Standard JSON arrays (`json/veterans.json`, `json/guardians.json`, `json/flights.json`, optional `json/other.json`) |
| Other docs | When non-standard types exist, write **both** `json/other.json` and `csv/other.csv` (Decision B) |
| Delivery | Single ZIP archive (`application/zip`) piped to the response with `yazl`. Peak memory stays roughly one `_all_docs` page plus CSV header sets, independent of database size (Section 12). |
| Audit | Always-on Cloud Logging `NOTICE` events + pluggable two-phase external sink defaulting fail-closed (`FULL_EXPORT_AUDIT_FAIL_OPEN=true` override) |
| Protections | `RATE_LIMIT_FULL_EXPORT_MAX=2` / `3600000` ms per user + in-process single-flight concurrency guard |
| CORS | `exposedHeaders: ['Content-Disposition', 'X-Export-Id']` |
| API version | **2.3.0** (Decision C). Three-file bump in Phase 2: `package.json`, `package-lock.json`, `swagger/swagger.js`. |

Out of scope for `#85`:
- Exporting `REVIEW_DB_NAME` or any other database (Decision 1).
- Changing the existing `exports:read` flight CSV routes (`/exports/flight`,
  `/exports/callcenterfollowup`, `/exports/tourlead`).
- Implementing the future System Settings / Audit CouchDB database writer (only
  the pluggable hook interface is included here).

---

## 1. Authorization, Rate Limiting, and Abuse Resistance

As anticipated in [AUTHORIZATION_PLAN.md](AUTHORIZATION_PLAN.md#L232-L239),
operational flight exports stay on `exports:read`, while bulk data portability
receives its own dedicated admin permission:

- Add `exports:admin` to `FULL_ONLY_PERMISSIONS` in
  [`utils/permissions.js`](../utils/permissions.js).
- Add `'POST /exports/full': Object.freeze(['exports:admin'])` to
  `ROUTE_PERMISSIONS` in [`utils/permissions.js`](../utils/permissions.js).
- `GET /user/permissions` automatically exposes `exports:admin` to `FULL`
  users only (`READ`, `WRITE`, `MEDICAL`, and `REVIEW` do not inherit it).

Route middleware order in [`index.js`](../index.js):

```js
app.post(
  '/exports/full',
  authenticate,
  requireRoutePermission('POST', '/exports/full'),
  fullExportRateLimiter,
  dbSession,
  exportFullData
);
```

### Rate limiting

Add `readFullExportRateLimitConfig(env = process.env)` in
[`utils/rate_limit.js`](../utils/rate_limit.js), following the same pattern as
`readAiRateLimitConfig`:

| Env var | Default | Meaning |
|---|---|---|
| `RATE_LIMIT_FULL_EXPORT_MAX` | `2` | Full data exports per signed-in user per window |
| `RATE_LIMIT_FULL_EXPORT_WINDOW_MS` | `3600000` | Window in milliseconds (1 hour) |

`RATE_LIMIT_DISABLED=true` skips the limiter only off Cloud Run (when
`K_SERVICE` is unset), matching existing rate-limiter rules.

### Single-flight concurrency guard

Allow at most **1 active full export per Cloud Run instance** at a time. A
concurrent request receives `429` with `Retry-After` and:

```json
{ "error": "A full data export is already in progress. Please try again shortly." }
```

The lock must always be released in a `finally` block (including when the
database request throws, the audit sink throws, or the client disconnects early,
including on `res` `close`).

The rate limit and the single-flight guard are **per instance**. Dev runs max 2
instances and prod max 5 (`docs/DEPLOYMENT.md`), so up to that many exports can
run at once.

---

## 2. HTTP Contract (`POST /exports/full`)

`POST` is used rather than `GET` because the export has side effects (audit
logging and a full database scan) and must not be triggered by browser
prefetching, link previews, or history autocomplete.

### Request body (optional JSON)

```json
{
  "reason": "Annual board data backup"
}
```

- Omitted body or `{}` is valid.
- `reason` is optional; when provided, it must be a string. It is trimmed and
  bounded to **500 characters** max.
- A non-object body (e.g. JSON array or primitive), non-string `reason`, or
  `reason` exceeding 500 characters returns `400` `{ "error": "..." }`.
- Malformed JSON is rejected by `express.json()` before the route runs, using
  Express's default HTML `400` rather than `{ "error": ... }`. This matches
  existing behavior. Document `400` generally; do not add a new error handler.
- Before logging or writing to `manifest.json`, `reason` is scrubbed with
  `redactSsn` from [`utils/ssn_guard.js`](../utils/ssn_guard.js).

### Success response (`200`)

Headers:

- `Content-Type: application/zip`
- `Content-Disposition: attachment; filename="sshf-data-export-YYYY-MM-DDTHH-MM-SSZ.zip"`
- `Cache-Control: no-store`
- `X-Export-Id: <uuid>`

Update [`utils/cors.js`](../utils/cors.js) to expose those headers to browser
clients:

```js
exposedHeaders: ['Content-Disposition', 'X-Export-Id']
```

Send response headers only once ZIP streaming starts (after pass 1
succeeds). Failures before the first byte keep the existing JSON status
codes (`400` / `403` / `429` / `500` / `503`). Once ZIP bytes are sent, a
failure (CouchDB page error mid-scan, session error, archive error)
cannot become a JSON `500`. Abort the response with `res.destroy()` so
the client sees a broken download instead of a valid-looking truncated
ZIP. Log `full_data_export_aborted` or `full_data_export_failed`. Keep
the single-flight lock released in `finally`, the rate limiter, audit
events, `Cache-Control: no-store`, `Content-Disposition`, and
`X-Export-Id`.

### Status codes

| Status | When | Body |
|---|---|---|
| `200` | Archive generated and streamed | ZIP binary (`application/zip`) |
| `400` | Invalid JSON body or invalid `reason` | `{ "error": "..." }` for route validation; Express default HTML for malformed JSON |
| `401` | Missing, invalid, expired, or wrong-audience token | `{ "message": "Unauthorized: ..." }` |
| `403` | Signed in without `exports:admin` (or no role / rejected domain) | `{ "message": "Forbidden: requires permission exports:admin", "requiredPermission": "exports:admin" }` |
| `429` | Per-user rate limit exceeded or another full export is already running | `{ "message": "..." }` (rate limiter) or `{ "error": "A full data export is already in progress. Please try again shortly." }` (single-flight guard) |
| `500` | CouchDB read error before streaming, archive failure, or fail-closed audit sink failure | `{ "error": "..." }` |
| `503` | CouchDB session could not be established (`DatabaseSessionError`) | `{ "error": "..." }` |

---

## 3. CouchDB Extraction and Document Partitioning

- Read **only** the main logistics database (`DB_NAME`) via paged
  ```text
  GET ${DB_URL}/${DB_NAME}/_all_docs?include_docs=true&limit=500
  ```
  continuing with `startkey=<JSON-encoded lastId>&skip=1` until a page returns
  fewer than 500 rows. `startkey` must be JSON-encoded (`startkey="lastId"`),
  as `utils/exact_view.js` and the maintenance scripts do. The earlier
  shorthand `startkey=<lastId>` is not the wire format.
  Streaming uses this same paging in a discovery pass and again while
  writing ZIP entries (Section 12). Do not retain documents between pages.
- Use `dbFetch` behind `dbSession` ([`utils/db.js`](../utils/db.js)) to
  preserve session caching, automatic refresh on `401`, and `503` handling on
  `DatabaseSessionError`. Never use `reviewDbFetch`.
- No new CouchDB views or design-document deployments are required.
- Skip rows where:
  - `id` starts with `_design/` (design docs are open-source code in
    `couchdb/design/`, not organization data),
  - `doc` is missing/null, or
  - `doc._deleted === true`.
- Keep raw CouchDB JSON documents **verbatim**. Never construct
  `new Veteran(doc)`, `new Guardian(doc)`, or `new Flight(doc)`, because model
  constructors drop unrecognized/legacy fields and synthesize default values.
- Partition documents by `doc.type`:
  - `'Veteran'` → `veterans`
  - `'Guardian'` → `guardians`
  - `'Flight'` → `flights`
  - Everything else (missing or unknown `type`) → `other` (so no document is
    ever silently dropped)
- The paged `_all_docs` scan is not a snapshot, so concurrent edits can land
  mid-export. Pass 1 and later write passes may therefore see different
  documents or fields. Section 12 defines the drift rule.
- Follow-up operational check during rollout: verify whether any legacy
  unpublished list functions (`veteran-full-csv.js`, `guardian-full-csv.js`)
  remain in dev/prod CouchDB design docs and retire them once this endpoint is
  live. `npm run deploy-design -- --design basic` (dry run) reports
  `listsRemoved`. With `--apply` it writes a design doc without `lists`.
  Dropping lists does not rebuild view indexes (`scripts/design/README.md`).

---

## 4. Zero-Maintenance Flattening and CSV Generation

All flattening and serialization live in pure functions (`models/full_export.js`)
with no network or filesystem access.

`models/export_csv.js` `sanitizeCsvText` is private, trims, prefixes `'` only
for `/^[=+\-@]/`, and doubles quotes. It cannot be reused as-is. Write a new
RFC 4180 serializer in `models/full_export.js` that also covers `\t` and `\r`
and **does not trim**, because the JSON is canonical and CSV cells should stay
1:1 apart from the safety prefix.

### 4.1 Nested plain objects (1:1)

- Recursively flatten nested plain objects using **dot notation** (for example:
  `emerg_contact.address.phone_mbl`, `crew.crew_position`,
  `apparel.shirt_size`). Dot notation avoids collisions with existing
  `snake_case` keys and maps 1:1 back to the JSON path.
- Keep CSV columns **1:1 with stored CouchDB fields** (Decision 3). Do not add
  derived columns such as `flight.bus_label`. The Honor Flight bus color
  legend is documented in `README.txt` and `manifest.json`.
- The only derived parent-CSV columns are the `<path>_count` values in
  Section 4.4 (Decision A). Document them in `README.txt` and `manifest.json`
  as the only derived columns.

### 4.2 Dynamic 2-pass header discovery

For each entity bucket (`veterans`, `guardians`, `flights`, and `other` when
present):

1. **Pass 1:** Flatten every raw document in the bucket and collect the union
   of all discovered scalar leaf paths.
2. **Header ordering:** Place prioritized core identity columns first **when
   present** in the discovered set:
   `_id`, `_rev`, `type`, `name.last`, `name.first`, `flight.id`,
   `flight.status`, `app_date`.
   Follow with all remaining discovered paths sorted lexicographically.
3. **Pass 2:** Emit one CSV row per document using that header list.

Any field added to CouchDB in the future appears automatically as a column with
no code changes.

### 4.3 Edge-case value handling

- **Mixed scalar vs. object at the same path** across legacy docs (e.g., doc A
  has `a.b = "text"` and doc B has `a.b = { c: 1 }`): keep both `a.b` and
  `a.b.c` as distinct columns; neither throws nor overwrites the other.
- `null` or `undefined` → empty cell `""`.
- Booleans → `"true"` or `"false"`.
- Finite numbers → decimal string (`String(value)`).
- Prefix `'` for formula characters only when the **stored value is a string**.
  Numbers and booleans are written as-is. Stored numbers such as `capacity` or
  `booksOrdered` could be negative, and `String(-5)` starts with `-`. The
  existing `export_csv.js` already leaves numeric cells unprefixed.

### 4.4 Normalized 1:N relational child tables

To keep one row per Veteran and one row per Guardian without truncating arrays:

1. **History arrays** — any array property whose dot-path ends in `.history`
   (covering `flight.history`, `guardian.history`, `veteran.history`,
   `call.history`, and any future `*.history` array):
   - Extract rows into `csv/veteran_history.csv` (for `Veteran` docs) or
     `csv/guardian_history.csv` (for `Guardian` docs).
   - Columns: `parent_id` (`doc._id`), `history_source` (dot path such as
     `flight.history`), `entry_index` (0-based integer), plus dynamically
     flattened keys from all extracted entries (`id`, `change`, and any future
     fields).
   - If an element in a history array is a scalar rather than an object, store
     it in a `value` column.
   - On the parent CSV row, emit `<path>_count` (e.g. `flight.history_count`).
2. **Guardian ↔ Veteran pairings** — `Guardian.veteran.pairings`:
   - Extract every element (not just index `0`) into `csv/guardian_pairings.csv`.
   - Columns: `guardian_id` (`doc._id`), `pairing_index` (0-based integer), plus
     dynamically flattened keys from all pairings (`id`, `name`, and any future
     fields).
   - On `csv/guardians.csv`, emit `veteran.pairings_count`.

### 4.5 All other arrays

Primitive arrays and any unrecognized future arrays (for example,
`Flight.stops.alpha`, `Flight.stops.bravo`) are serialized in-cell using
compact `JSON.stringify(value)`. This keeps the archive file list predictable
while ensuring zero silent data loss.

### 4.6 CSV escaping and spreadsheet safety

- Follow **RFC 4180** quoting: double embedded quotes (`"` → `""`), quote fields
  containing `"`, `,`, `\n`, or `\r`, and terminate lines with `\n`.
- **Formula-injection protection (Decision 2):** Prefix **string** cell text
  starting with `=`, `+`, `-`, `@`, `\t`, or `\r` with a single quote (`'`).
  Canonical unmutated values remain intact in `json/*.json`.

### 4.7 Non-standard documents (Decision B)

When any document is partitioned into `other`:

- Write `json/other.json` as a standard JSON array of the raw documents.
- Write `csv/other.csv` with the same flattening rules as the parent CSVs,
  including a `type` column when present, so no document is missing from the
  CSV side.

When `other` is empty, omit both files.

---

## 5. ZIP Archive Structure & Delivery

Every call returns a single ZIP archive containing the complete export bundle
(Decisions 4 and 5):

```text
sshf-data-export-YYYY-MM-DDTHH-MM-SSZ.zip
├── manifest.json               # Metadata, counts, file checksums, busColorLegend
├── README.txt                  # Human-readable archive & schema guide
├── json/
│   ├── veterans.json           # Standard JSON array of raw Veteran docs
│   ├── guardians.json          # Standard JSON array of raw Guardian docs
│   ├── flights.json            # Standard JSON array of raw Flight docs
│   └── other.json              # Included only when non-standard doc types exist
└── csv/
    ├── veterans.csv            # 1 row per Veteran
    ├── guardians.csv           # 1 row per Guardian
    ├── flights.csv             # 1 row per Flight
    ├── veteran_history.csv     # parent_id -> veterans._id
    ├── guardian_history.csv    # parent_id -> guardians._id
    ├── guardian_pairings.csv   # guardian_id -> guardians._id, id -> veterans._id
    └── other.csv               # Included only when json/other.json is written
```

ZIP entry names use `/` separators on every platform.

### `manifest.json` fields

- `exportId`: UUID generated for this request (matches `X-Export-Id` and audit logs)
- `exportedAt`: ISO-8601 UTC timestamp
- `exporterVersion`: package version from `package.json`
- `actor`: `{ email, name }` from the authenticated user (no tokens). `req.user`
  has `firstName` / `lastName` (from `given_name` / `family_name`), not `name`.
  Build `actor.name` from those fields.
- `reason`: SSN-scrubbed string (empty string if omitted)
- `database`: logical database name (`DB_NAME`) only — never `DB_URL`, `DB_USER`, or `DB_PASS`
- `counts`: `{ veterans, guardians, flights, other, veteranHistoryRows, guardianHistoryRows, guardianPairingRows }`
- `files`: array of `{ path, records, bytes, sha256 }` for every data file in the archive (plus `README.txt`)
- `busColorLegend`: `{ "1": "Red", "2": "White", "3": "Blue", "4": "Green", "5": "Gold" }`
- `derivedColumns`: the parent-CSV `<path>_count` columns, documented as the only derived columns

### `README.txt` contents

- Explains each file in `json/` and `csv/`.
- Notes that `json/*.json` files are the unmutated canonical records and that
  `csv/*.csv` files apply RFC 4180 quoting and formula-prefix escaping (`'`).
- Documents foreign keys (`veteran_history.parent_id`,
  `guardian_history.parent_id`, `guardian_pairings.guardian_id`, and
  `guardian_pairings.id`).
- Documents the Honor Flight bus color mapping (`Alpha1` = `Alpha Red`,
  `2` = `White`, `3` = `Blue`, `4` = `Green`, `5` = `Gold`; same for `Bravo`).
- Documents the derived `<path>_count` columns as the only derived columns.

### Dependency choice and Cloud Run fit

- Use **`yazl`** (single tiny pure-JavaScript dependency, no native binaries) so
  `npm test` stays fast and clean on both Linux and Windows.
- Stream the archive directly to the HTTP response without writing sensitive
  PII to disk or Cloud Storage (no bucket retention policies, signed URLs, or
  cleanup jobs). `/tmp` on Cloud Run is memory-backed, so do not spill ZIP
  entries or documents to temp files.
- v2.3.0 held every raw doc, the flattened rows, the JSON strings, the CSV
  strings, and the whole ZIP `Buffer` in memory at once (about 3–4 copies of
  the DB). That path crashed Cloud Run at 512 MiB. Section 12 replaces it
  with two-pass streaming.

---

## 6. Audit Logging & Pluggable External Sink Hook (`utils/export_audit.js`)

Follow the structured logging pattern in [`utils/ai_audit.js`](../utils/ai_audit.js)
and allow a future CouchDB settings/audit database sink to attach without
modifying route or formatter code.

### 6.1 Always-on Cloud Logging sink

Emit single-line structured JSON with `severity: 'NOTICE'`:

- **`full_data_export_started`** (emitted **before** reading/streaming data):
  `severity`, `timestamp`, `event`, `exportId`, `actor: { email, name }`,
  `reason` (scrubbed with `redactSsn`), `database` (logical name only).
- **Terminal event** (`full_data_export_completed`, `full_data_export_failed`,
  or `full_data_export_aborted`): adds `counts`, `bytesSent`, `durationMs`, and
  (on failure) a safe error summary. Never log tokens, cookies, credentials, or
  exported document contents.

Using `severity: 'NOTICE'` with `event: 'full_data_export_started'` makes it
straightforward to configure a GCP log-based alert to notify administrators
whenever a full export runs.

### 6.2 Pluggable external sink contract

```js
// Sink shape:
// {
//   name: string,
//   recordStart(event): Promise<void>,
//   recordFinish(event): Promise<void>
// }
```

- Module exports `registerExportAuditSink(sink)` (plus `clearExportAuditSinks()`
  for tests) and accepts an injected `sinks` option on audit runner calls.
- `recordStart(event)` is awaited **before** reading documents or sending any
  response bytes.
- `recordFinish(event)` is awaited when streaming completes, fails, or aborts.

### 6.3 Failure policy (Decision 6)

| Env var | Default | Behavior when an external sink throws during `recordStart` |
|---|---|---|
| `FULL_EXPORT_AUDIT_FAIL_OPEN` | `false` | **Fail-closed:** log `severity: 'ERROR'`, abort before streaming any data, return `500` |
| `FULL_EXPORT_AUDIT_FAIL_OPEN=true` | — | **Fail-open override:** log `severity: 'WARNING'`, record failure metadata, allow export to proceed while the external audit DB hook is being rolled out |

Errors thrown during `recordFinish` are always logged as `severity: 'ERROR'`
without crashing the process (since response bytes may already be sent).

---

## 7. Module Layout & Files to Touch (Implementation Phase)

| File | Change |
|---|---|
| `models/full_export.js` | New pure module: partitioning, dot-path flattener, 2-pass header discovery, child-table extractors, RFC 4180 + formula-safe CSV serializer, `manifest.json` & `README.txt` builders |
| `utils/stream_full_export.js` | Streams ZIP entries with `yazl` to the response. The unused whole-archive `buildZipBuffer` helper is not part of the streaming path. |
| `utils/export_audit.js` | New helper: Cloud Logging `NOTICE` emitter, sink registry, two-phase lifecycle, fail-closed/fail-open handling |
| `utils/permissions.js` | Add `exports:admin` to `FULL_ONLY_PERMISSIONS` and `'POST /exports/full'` to `ROUTE_PERMISSIONS` |
| `utils/rate_limit.js` | Add `readFullExportRateLimitConfig()` |
| `utils/cors.js` | Add `exposedHeaders: ['Content-Disposition', 'X-Export-Id']` |
| `routes/exports.js` | `exportFullData` handler, paged `_all_docs` scans, single-flight guard, and Swagger JSDoc. Streaming Phase 2 replaces whole-DB buffering with the Section 12 passes. |
| `index.js` | Mount `POST /exports/full` with `fullExportRateLimiter` |
| `package.json` / `package-lock.json` | Add `yazl` dependency and bump version to 2.3.0 |
| `swagger/swagger.js` | Bump version to 2.3.0 |
| `env.example` | Document `RATE_LIMIT_FULL_EXPORT_MAX`, `RATE_LIMIT_FULL_EXPORT_WINDOW_MS`, `FULL_EXPORT_AUDIT_FAIL_OPEN` |
| `README.md` | Update endpoints and env var table |
| `docs/DEPLOYMENT.md` | Add new env vars to the scaling/rate-limit/config reference |
| `docs/AUTHORIZATION_PLAN.md` | Cross-reference `exports:admin` |
| `docs/DATA_PORTABILITY_EXPORT_PLAN.md` | This plan (Decision D) |

Phase 2 version-pin test files that currently assert `'2.2.0'` must move to
`'2.3.0'`: `test/swagger-specs.test.js` (8 places),
`test/search_paging_swagger.test.js` (2),
`test/recent_activity_paging_swagger.test.js` (2), and
`test/paging_cleanup.test.js` (2). `test/route_permissions.test.js` data-route
count goes from 72 to 73. Phase 1 already updates those assertions so they
fail until the bump and the new route land.

---

## 8. Phased TDD Test Plan

Per `AGENTS.md`, tests are opened first on a draft PR for maintainer review
before adding production implementation on the same PR:

- **`test/full_export.test.js`** (new, pure unit tests):
  - Raw document preservation (unknown/legacy properties kept verbatim; no model defaults injected).
  - Dot-path flattening and 1:1 stored columns (no derived `flight.bus_label`). Derived `<path>_count` columns are present (Decision A).
  - 2-pass dynamic header discovery and deterministic ordering (core columns first when present, remaining sorted lexicographically).
  - Mixed scalar vs. object at the same path across legacy docs produces distinct columns without error.
  - `*.history` extraction into `veteran_history.csv` and `guardian_history.csv`, including a synthetic future `medical.history` array and scalar array entries, plus `<path>_count` on parent rows.
  - `Guardian.veteran.pairings` extraction with 2+ veterans per guardian (no truncation to index `0`) and `veteran.pairings_count` on parent rows.
  - Fallback `JSON.stringify` for `Flight.stops.alpha`, `Flight.stops.bravo`, and an unrecognized future array.
  - RFC 4180 quoting (commas, quotes, newlines) and formula-prefix neutralization (`=`, `+`, `-`, `@`, `\t`, `\r`) on strings. Numeric negatives are not prefixed. Cells are not trimmed.
  - `json/other.json` and `csv/other.csv` omitted when empty and included together when unknown doc types exist (Decision B).
  - `manifest.json` counts, SHA-256 digests matching generated file bytes, `busColorLegend`, derived-column list, and absence of DB URL/credentials.
- **`test/export_audit.test.js`** (new):
  - Single-line JSON `NOTICE` log entries for `full_data_export_started`, `completed`, `failed`, and `aborted`.
  - `reason` scrubbed through `redactSsn`.
  - Pluggable external sink receives `recordStart` before data work and `recordFinish` afterward.
  - Fail-closed default aborts export when `recordStart` throws.
  - `FULL_EXPORT_AUDIT_FAIL_OPEN=true` logs `WARNING` and allows the export to proceed.
  - `recordFinish` errors are logged without throwing unhandled rejections.
- **`test/exports.test.js`** (extend):
  - `POST /exports/full` multi-page `_all_docs` happy path, skips `_design/*` and `_deleted`, returns valid ZIP containing expected entries and headers (`Content-Type`, `Content-Disposition`, `Cache-Control: no-store`, `X-Export-Id`). Tests read ZIP entries with a small Node `zlib` reader (no new dependency).
  - `400` on invalid request body or overlong/non-string `reason`.
  - `403` for `READ`, `WRITE`, `REVIEW`, and `MEDICAL`; `200` for `FULL`.
  - `429` when rate limit exceeded or when another export is in flight; concurrency lock released after success, error, and client abort.
  - `500` on CouchDB read failure and on fail-closed audit sink failure.
  - `503` on `DatabaseSessionError`.
  - Note for streaming Phase 2: the existing happy-path assertion that
    `_all_docs` is called exactly twice pins the v2.3.0 single scan of a
    two-page fixture. Two-pass streaming needs more reads. Do not change
    that assertion until a maintainer approves it on the streaming PR.
- **`test/full_export_stream.test.js`** (streaming Phase 1, failing until
  Section 12 is implemented):
  - With a mocked multi-page `_all_docs` (5+ pages), ZIP bytes reach the
    client before the last page of the write pass is fetched, and the
    handler does not call `res.send` with a full archive `Buffer`.
  - `_all_docs` is paged in a discovery pass and again while writing;
    `_design/*` and deleted docs are skipped in both.
  - For the same fixture set, streamed ZIP entry names and contents match
    the v2.3.0 `buildFullExportFiles` output. `manifest.json` is the last
    ZIP entry; its SHA-256 digests and byte counts match the actual entry
    bytes.
  - A CSV column or document that appears only in a write pass does not
    crash; extra columns are omitted and recorded on `manifest.warnings`;
    manifest counts match what was written.
  - A CouchDB or session error during a write pass after headers are sent
    destroys the response (no clean ZIP end), releases the single-flight
    lock, and logs aborted/failed. A failure during pass 1 still returns
    JSON `500`/`503` with no ZIP bytes.
  - Client abort mid-stream stops further page fetches and releases the
    lock.
- **`test/route_permissions.test.js`**, **`test/swagger-specs.test.js`**, **`test/cors.test.js`**, **`test/rate_limit.test.js`** (extend):
  - Permission matrix covers `POST /exports/full` → `exports:admin`. Data-route count is 73.
  - OpenAPI spec documents `POST /exports/full`, `x-required-permission: exports:admin`, `application/zip`, and all status codes. API version is 2.3.0.
  - CORS options expose `Content-Disposition` and `X-Export-Id`.
  - `readFullExportRateLimitConfig()` parses defaults (2 / 3600000), overrides, invalid values, and `RATE_LIMIT_DISABLED`.

Phase 1 tests fail for the expected reasons (missing modules or routes).
Existing tests stay green, except the version and route-count assertions that
intentionally target unimplemented behavior.

Pinned module surface used by the Phase 1 tests (Phase 2 implements these names):

- `models/full_export.js`: `partitionDocuments(docs)`, `serializeCsv(headers, rows)`, `buildFullExportFiles(input)`
- `utils/export_audit.js`: `logExportAuditEvent`, `registerExportAuditSink`, `clearExportAuditSinks`, `startFullDataExportAudit`, `finishFullDataExportAudit`
- `routes/exports.js`: `exportFullData`
- `utils/rate_limit.js`: `readFullExportRateLimitConfig`

---

## 9. Companion UI Scope (`sshf-ui #144`)

- Place the Full Data Export control in an admin-only area (Utilities / Settings),
  hidden unless `can('exports:admin')` is true.
- Gate download behind an explicit confirmation dialog that:
  - states the export is sensitive and will be logged with the user's account and
    timestamp, and
  - provides an optional short reason text input (max 500 chars).
- Call `POST /exports/full`, handle the binary `Blob`, extract the filename from
  `Content-Disposition` (with a timestamped fallback), and trigger download.
- Display a busy/in-progress indicator while generating and clear user-facing
  messages for `403`, `429`, `500`, and `503`.
- After the API ships 2.3.0, regenerate API client schemas with
  `npm run sync-schemas`.

---

## 10. Decisions

Locked in with Steve on 2026-12-20:

1. **DECIDED. Main database only.** Export only `DB_NAME`. Other databases
   (`REVIEW_DB_NAME`, future settings DB, etc.) are ephemeral or
   application-specific and are excluded.
2. **DECIDED. Prefix CSV cells for spreadsheet safety.** Neutralize leading
   `=`, `+`, `-`, `@`, `\t`, and `\r` with a leading `'` in CSV files.
   Apply the prefix only when the stored value is a string. `json/*.json`
   serves as the strictly unmutated canonical source.
3. **DECIDED. Keep CSV columns 1:1 with stored fields, plus child-row counts.**
   Do not add derived columns like `flight.bus_label`. Document the bus color
   legend (`1 Red`, `2 White`, `3 Blue`, `4 Green`, `5 Gold`) in `README.txt`
   and `manifest.json`. See Decision A for the `_count` columns.
4. **DECIDED. Standard JSON arrays.** Write `json/veterans.json`,
   `json/guardians.json`, `json/flights.json` (and `json/other.json` when
   needed) as standard JSON arrays rather than NDJSON.
5. **DECIDED. Single archive.** Always deliver one ZIP bundle containing
   `manifest.json`, `README.txt`, JSON files, and flattened/relational CSV
   files (no format-subset query options).
6. **DECIDED. Fail-closed audit hook with transition override.** Default to
   fail-closed (`FULL_EXPORT_AUDIT_FAIL_OPEN=false`) when a registered external
   audit sink throws during `recordStart`, while allowing
   `FULL_EXPORT_AUDIT_FAIL_OPEN=true` until the separate CouchDB
   system-settings/audit DB hook is in place.

Approved by the maintainer on 2026-12-28:

- **A. DECIDED. Keep derived `_count` columns** on parent CSVs
  (`flight.history_count`, `guardian.history_count`, `call.history_count`,
  `veteran.history_count`, `veteran.pairings_count`, and any future
  `<path>_count`). They signal that child rows exist. Document them in
  `README.txt` and `manifest.json` as the only derived columns.
- **B. DECIDED. Write both `json/other.json` and `csv/other.csv`** when
  non-standard doc types exist, using the same flattening rules.
- **C. DECIDED. API version 2.3.0** (additive minor). Phase 2 updates
  `package.json`, `package-lock.json`, and `swagger/swagger.js`.
- **D. DECIDED. Plan doc lands in this PR**, copied from
  `origin/85-api-database-update-full-export-functions` and updated with
  A–C and the review corrections. Do not merge that branch.

Rejected by the maintainer on 2027-01-01:

- **E. DECIDED. No ZIP encryption.** ZipCrypto is weak (the bundled
  `README.txt` is known plaintext). AES-256 ZIP archives require tools such
  as 7-Zip or Keka and a library swap away from `yazl`. Rely on existing
  controls (`exports:admin` / `FULL` only, audit log, rate limit and
  single-flight guard, HTTPS) plus the safe-handling note in `README.txt`.

---

## 11. Rollout Sequence

Following `AGENTS.md` Phased TDD:

1. Maintainer reviews this plan on `sshf-api #85` (and cross-linked
   `sshf-ui #144`). Decisions A–D were approved on 2026-12-28.
2. Open a draft PR (`Refs #85`) with the Section 8 tests and this plan only;
   confirm the new tests fail for the expected reasons.
3. Maintainer reviews tests and pinned decisions on the PR.
4. Add implementation on the same PR (without altering approved tests), keeping
   OpenAPI, `env.example`, `README.md`, and `docs/DEPLOYMENT.md` in sync.
   Implement in this order: permissions → rate-limit config → CORS → pure
   model → audit → archive → route → `index.js` wiring, then docs, `yazl`,
   and the 2.3.0 bump.
5. Verify `npm test` (count must exceed 3,034) and `node --check` on changed
   `.js` files (Linux and Windows compatible), dry-run against `dev`, and
   inspect a generated ZIP. Note peak memory.
6. Confirm/retire any legacy unpublished CouchDB list functions if still present
   in dev/prod design docs:
   - `npm run deploy-design -- --design basic --env dev` (dry run) and check
     `listsRemoved`.
   - If legacy lists are listed, and only after the new endpoint is live:
     `npm run deploy-design -- --design basic --apply --env dev`.
   - Repeat for prd with `--env prd`. `--apply` on prd prompts for the
     database name.
7. Release to production and unblock `sshf-ui #144`.

### Dev env vars (all optional; defaults apply)

- `RATE_LIMIT_FULL_EXPORT_MAX` (default `2`)
- `RATE_LIMIT_FULL_EXPORT_WINDOW_MS` (default `3600000`)
- `FULL_EXPORT_AUDIT_FAIL_OPEN` (default `false`; no external sink is
  registered yet, so this has no effect until one is)

---

## 12. Streaming rewrite (flat memory)

Approved by the maintainer on 2026-12-28 after `POST /exports/full`
(PR #257, v2.3.0, `be30d82`) exhausted Cloud Run memory on dev:
`Memory limit of 512 MiB exceeded with 586 MiB used`, about 13 s in,
then a Cloud Run `503`. Cause: `exportFullData` called
`loadAllDocumentsForFullExport` (every doc in an array), then
`buildFullExportFiles` (every JSON/CSV file as in-memory strings), then
`buildZipBuffer` (whole ZIP in one `Buffer`), then `res.send(zipBuffer)`.

API contract does not change (same endpoint, same ZIP response). No API
version bump; stays **2.3.0**.

### 12.1 Pass 1 — discovery

Page through `_all_docs` with the same rules as Section 3
(`include_docs=true`, `limit=500`, JSON-encoded `startkey`, `skip=1`,
skip `_design/*` and deleted rows). For each document, update only:

- per-file CSV header sets (core columns first when present, remaining
  paths lexicographic, same as Section 4.2), including child-table
  headers for `veteran_history.csv`, `guardian_history.csv`, and
  `guardian_pairings.csv`
- per-type counts (`veterans`, `guardians`, `flights`, `other`, plus
  child-row counts)
- whether any `other` docs exist (Decision B)

Do not retain documents between pages. Peak memory for this pass is one
page plus the header sets.

If pass 1 fails (CouchDB read error or `DatabaseSessionError`), return
JSON `500` or `503` with no ZIP bytes and no ZIP `Content-Type`.

### 12.2 Sequential ZIP entries

`yazl` writes ZIP entries sequentially. One write pass cannot emit
`json/veterans.json`, `csv/veterans.csv`, and `csv/veteran_history.csv`
at the same time without buffering those files. Holding every document,
or every output file, in memory is not allowed. Spilling to `/tmp` is
not allowed.

**Pinned approach:** after pass 1, write one ZIP entry at a time. Each
data entry is filled by its own paged `_all_docs` scan (a write pass).
Reading the database more than twice is required and acceptable.

Write order:

1. `json/veterans.json`, `json/guardians.json`, `json/flights.json`
2. `json/other.json` and `csv/other.csv` when pass 1 found other docs
3. `csv/veterans.csv`, `csv/guardians.csv`, `csv/flights.csv`
4. `csv/veteran_history.csv`, `csv/guardian_history.csv`,
   `csv/guardian_pairings.csv`
5. `README.txt`
6. `manifest.json` **last**

JSON arrays are written incrementally: `[`, comma-separated
`JSON.stringify(doc)` values, `]`, then a trailing newline, matching
v2.3.0 `JSON.stringify(array)` plus `\n`. CSV files write the pass-1
header row, then one row per matching document as it arrives. While
streaming each entry, compute SHA-256 and byte count. Pipe
`yazl` `outputStream` to `res`. Do not call `res.send` with a complete
archive `Buffer`.

For the same snapshot of data, file names, columns, flattening, formula
escaping, `_count` columns, bus legend, README text, and file bytes
must stay identical to v2.3.0.

### 12.3 Pass-to-pass drift

`_all_docs` is not a snapshot. Documents or fields may appear or vanish
between pass 1 and a later write pass.

Pinned rule:

- CSV headers are frozen from pass 1. A column discovered only in a
  write pass is omitted from that CSV (the row is still written). The
  export must not crash.
- Record each omitted column on `manifest.warnings` as a string that
  names the file and column, for example
  `csv/veterans.csv omitted column late_only_field discovered after header discovery`.
  Record that warning once per file and column, even if later rows in
  the same write pass omit the same column again.
  Omit `warnings` (or leave it empty) when nothing was dropped, so a
  stable snapshot still matches the v2.3.0 manifest fields.
- JSON entries write the raw documents seen in that entry's write pass,
  including fields that were absent in pass 1.
- Archive membership (whether `json/other.json` and `csv/other.csv`
  exist) is decided in pass 1. Other-typed documents seen only in a
  write pass are skipped and noted on `manifest.warnings`.
- Count records in the pass that actually writes each file and store
  that number on the matching `files[]` entry. A CSV file may therefore
  report a different `records` value than the JSON array for the same
  type when the database changes between write passes.
- Keep top-level `manifest.counts` consistent with what was written:
  `veterans`, `guardians`, `flights`, and `other` equal the number of
  documents written to the corresponding `json/*.json` arrays;
  `veteranHistoryRows`, `guardianHistoryRows`, and `guardianPairingRows`
  equal the rows written to the corresponding child CSV files. Do not
  copy pass-1 discovery counts into the manifest.

### 12.4 Headers, errors, abort, and lock

- Send `Content-Type`, `Cache-Control: no-store`, `Content-Disposition`,
  and `X-Export-Id` only once streaming starts.
- Errors before the first byte keep JSON `400` / `403` / `429` / `500` /
  `503`.
- After bytes are sent, abort with `res.destroy()`. Never finish a
  valid-looking truncated ZIP (no central-directory end record) and
  never `res.end()` a partial archive.
- Log `full_data_export_aborted` or `full_data_export_failed`.
- Use one abort/teardown path for request abort, response close,
  response error, and a destroyed socket.
- Cancel an in-flight `_all_docs` fetch with `AbortSignal` on client
  abort. `dbFetch` forwards that signal and does not retry after abort.
- Do not release the single-flight lock when abort is detected. Release
  it in `finally` after the pipeline has torn down, and only if this
  request still owns the lock.
- Client abort mid-stream stops further `_all_docs` page fetches.

### 12.5 Cloud Run memory (default 512 MiB)

Streaming keeps peak memory roughly one `_all_docs` page plus header
metadata so exports run on Cloud Run’s **default 512 MiB** without a
deploy `--memory` flag. `docs/DEPLOYMENT.md` documents this; workflow
`flags` inputs stay max-instances only.

### 12.6 Streaming Phase 1 / Phase 2

Streaming Phase 1 (this update): plan + failing tests in
`test/full_export_stream.test.js`. No production code changes.

Streaming Phase 2: implement Section 12 on the same PR after maintainer
review of the tests. Do not change approved tests unless a maintainer
agrees. `npm test` count must stay above the Phase 1 total. Confirm
`node --check` on changed `.js` files. Dry-run `POST /exports/full` on
dev and confirm the instance stays within the new memory limit.
