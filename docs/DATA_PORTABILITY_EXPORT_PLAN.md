# Full Data Portability Export: Architecture and Implementation Plan

Covers [sshf-api #85](https://github.com/Stars-and-Stripes-Honor-Flight/sshf-api/issues/85).
The companion UI that exposes this export to administrators is
[sshf-ui #144](https://github.com/Stars-and-Stripes-Honor-Flight/sshf-ui/issues/144).

**Status:** decisions 1–6 are recorded in [Section 10](#10-decisions).
Nothing is left open. This document is the design and test-first plan.
No production code, tests, OpenAPI specs, or environment files are modified
in this planning step.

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
| Flattening | Recursive dot-path flattening, 2-pass dynamic column union, strictly 1:1 with stored fields |
| Child tables | Normalized CSVs for `*.history` arrays and `Guardian.veteran.pairings`; compact `JSON.stringify` for other arrays |
| CSV safety | RFC 4180 quoting plus formula-injection prefix (`'`) for leading `=`, `+`, `-`, `@`, `\t`, `\r` |
| JSON format | Standard JSON arrays (`json/veterans.json`, `json/guardians.json`, `json/flights.json`, optional `json/other.json`) |
| Delivery | Single streamed ZIP archive (`application/zip`) containing manifest, README, JSON, and CSV files |
| Audit | Always-on Cloud Logging `NOTICE` events + pluggable two-phase external sink defaulting fail-closed (`FULL_EXPORT_AUDIT_FAIL_OPEN=true` override) |
| Protections | `RATE_LIMIT_FULL_EXPORT_MAX=2` / `3600000` ms per user + in-process single-flight concurrency guard |
| CORS | `exposedHeaders: ['Content-Disposition', 'X-Export-Id']` |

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
database request throws, the audit sink throws, or the client disconnects early).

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
  `reason` exceeding 500 characters returns `400`.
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

### Status codes

| Status | When | Body |
|---|---|---|
| `200` | Archive generated and streamed | ZIP binary (`application/zip`) |
| `400` | Invalid JSON body or invalid `reason` | `{ "error": "..." }` |
| `401` | Missing, invalid, expired, or wrong-audience token | `{ "message": "Unauthorized: ..." }` |
| `403` | Signed in without `exports:admin` (or no role / rejected domain) | `{ "message": "Forbidden: requires permission exports:admin", "requiredPermission": "exports:admin" }` |
| `429` | Per-user rate limit exceeded or another full export is already running | `{ "message": "..." }` (rate limiter) or `{ "error": "A full data export is already in progress. Please try again shortly." }` (single-flight guard) |
| `500` | CouchDB read error, archive failure, or fail-closed audit sink failure | `{ "error": "..." }` |
| `503` | CouchDB session could not be established (`DatabaseSessionError`) | `{ "error": "..." }` |

---

## 3. CouchDB Extraction and Document Partitioning

- Read **only** the main logistics database (`DB_NAME`) via a single linear
  paged pass over:
  ```text
  GET ${DB_URL}/${DB_NAME}/_all_docs?include_docs=true&limit=500
  ```
  continuing with `startkey=<lastId>&skip=1` until a page returns fewer than
  500 rows.
- Use `dbFetch` behind `dbSession` ([`utils/db.js`](../utils/db.js)) to
  preserve session caching, automatic refresh on `401`, and `503` handling on
  `DatabaseSessionError`.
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
- Follow-up operational check during rollout: verify whether any legacy
  unpublished list functions (`veteran-full-csv.js`, `guardian-full-csv.js`)
  remain in dev/prod CouchDB design docs and retire them once this endpoint is
  live.

---

## 4. Zero-Maintenance Flattening and CSV Generation

All flattening and serialization live in pure functions (`models/full_export.js`)
with no network or filesystem access.

### 4.1 Nested plain objects (1:1)

- Recursively flatten nested plain objects using **dot notation** (for example:
  `emerg_contact.address.phone_mbl`, `crew.crew_position`,
  `apparel.shirt_size`). Dot notation avoids collisions with existing
  `snake_case` keys and maps 1:1 back to the JSON path.
- Keep CSV columns **strictly 1:1 with stored CouchDB fields** (Decision 3). Do
  not add derived columns such as `flight.bus_label`. The Honor Flight bus color
  legend is documented in `README.txt` and `manifest.json`.

### 4.2 Dynamic 2-pass header discovery

For each entity bucket (`veterans`, `guardians`, `flights`):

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
- **Formula-injection protection (Decision 2):** Prefix cell text starting with
  `=`, `+`, `-`, `@`, `\t`, or `\r` with a single quote (`'`). Canonical
  unmutated values remain intact in `json/*.json`.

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
    └── guardian_pairings.csv   # guardian_id -> guardians._id, id -> veterans._id
```

### `manifest.json` fields

- `exportId`: UUID generated for this request (matches `X-Export-Id` and audit logs)
- `exportedAt`: ISO-8601 UTC timestamp
- `exporterVersion`: package version from `package.json`
- `actor`: `{ email, name }` from the authenticated user (no tokens)
- `reason`: SSN-scrubbed string (empty string if omitted)
- `database`: logical database name (`DB_NAME`) only — never `DB_URL`, `DB_USER`, or `DB_PASS`
- `counts`: `{ veterans, guardians, flights, other, veteranHistoryRows, guardianHistoryRows, guardianPairingRows }`
- `files`: array of `{ path, records, bytes, sha256 }` for every data file in the archive (plus `README.txt`)
- `busColorLegend`: `{ "1": "Red", "2": "White", "3": "Blue", "4": "Green", "5": "Gold" }`

### `README.txt` contents

- Explains each file in `json/` and `csv/`.
- Notes that `json/*.json` files are the unmutated canonical records and that
  `csv/*.csv` files apply RFC 4180 quoting and formula-prefix escaping (`'`).
- Documents foreign keys (`veteran_history.parent_id`,
  `guardian_history.parent_id`, `guardian_pairings.guardian_id`, and
  `guardian_pairings.id`).
- Documents the Honor Flight bus color mapping (`Alpha1` = `Alpha Red`,
  `2` = `White`, `3` = `Blue`, `4` = `Green`, `5` = `Gold`; same for `Bravo`).

### Dependency choice and Cloud Run fit

- Use **`yazl`** (single tiny pure-JavaScript dependency, no native binaries) so
  `npm test` stays fast and clean on both Linux and Windows.
- Stream the archive directly to the HTTP response without writing sensitive
  PII to disk or Cloud Storage (no bucket retention policies, signed URLs, or
  cleanup jobs).
- At Honor Flight scale (thousands to low tens of thousands of documents),
  `_all_docs` paging plus in-memory 2-pass flattening and streaming ZIP
  generation comfortably fits Cloud Run memory and timeout limits.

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
| `utils/export_archive.js` | New helper: assemble deterministic ZIP buffer/stream with `yazl` |
| `utils/export_audit.js` | New helper: Cloud Logging `NOTICE` emitter, sink registry, two-phase lifecycle, fail-closed/fail-open handling |
| `utils/permissions.js` | Add `exports:admin` to `FULL_ONLY_PERMISSIONS` and `'POST /exports/full'` to `ROUTE_PERMISSIONS` |
| `utils/rate_limit.js` | Add `readFullExportRateLimitConfig()` |
| `utils/cors.js` | Add `exposedHeaders: ['Content-Disposition', 'X-Export-Id']` |
| `routes/exports.js` | Add `exportFullData` handler, paged `_all_docs` loader, single-flight guard, and Swagger JSDoc |
| `index.js` | Mount `POST /exports/full` with `fullExportRateLimiter` |
| `package.json` / `package-lock.json` | Add `yazl` dependency |
| `env.example` | Document `RATE_LIMIT_FULL_EXPORT_MAX`, `RATE_LIMIT_FULL_EXPORT_WINDOW_MS`, `FULL_EXPORT_AUDIT_FAIL_OPEN` |
| `README.md` | Update endpoints and env var table |
| `docs/DEPLOYMENT.md` | Add new env vars to the scaling/rate-limit/config reference |
| `docs/AUTHORIZATION_PLAN.md` | Cross-reference `exports:admin` |

---

## 8. Phased TDD Test Plan

Per `AGENTS.md`, tests are opened first on a draft PR for maintainer review
before adding production implementation on the same PR:

- **`test/full_export.test.js`** (new, pure unit tests):
  - Raw document preservation (unknown/legacy properties kept verbatim; no model defaults injected).
  - Dot-path flattening and strictly 1:1 columns (no derived `flight.bus_label`).
  - 2-pass dynamic header discovery and deterministic ordering (core columns first when present, remaining sorted lexicographically).
  - Mixed scalar vs. object at the same path across legacy docs produces distinct columns without error.
  - `*.history` extraction into `veteran_history.csv` and `guardian_history.csv`, including a synthetic future `medical.history` array and scalar array entries, plus `<path>_count` on parent rows.
  - `Guardian.veteran.pairings` extraction with 2+ veterans per guardian (no truncation to index `0`) and `veteran.pairings_count` on parent rows.
  - Fallback `JSON.stringify` for `Flight.stops.alpha`, `Flight.stops.bravo`, and an unrecognized future array.
  - RFC 4180 quoting (commas, quotes, newlines) and formula-prefix neutralization (`=`, `+`, `-`, `@`, `\t`, `\r`).
  - `json/other.json` omitted when empty and included when unknown doc types exist.
  - `manifest.json` counts, SHA-256 digests matching generated file bytes, `busColorLegend`, and absence of DB URL/credentials.
- **`test/export_audit.test.js`** (new):
  - Single-line JSON `NOTICE` log entries for `full_data_export_started`, `completed`, `failed`, and `aborted`.
  - `reason` scrubbed through `redactSsn`.
  - Pluggable external sink receives `recordStart` before data work and `recordFinish` afterward.
  - Fail-closed default aborts export when `recordStart` throws.
  - `FULL_EXPORT_AUDIT_FAIL_OPEN=true` logs `WARNING` and allows the export to proceed.
  - `recordFinish` errors are logged without throwing unhandled rejections.
- **`test/exports.test.js`** (extend):
  - `POST /exports/full` multi-page `_all_docs` happy path, skips `_design/*` and `_deleted`, returns valid ZIP containing expected entries and headers (`Content-Type`, `Content-Disposition`, `Cache-Control: no-store`, `X-Export-Id`).
  - `400` on invalid request body or overlong/non-string `reason`.
  - `403` for `READ`, `WRITE`, `REVIEW`, and `MEDICAL`; `200` for `FULL`.
  - `429` when rate limit exceeded or when another export is in flight; concurrency lock released after error/completion.
  - `500` on CouchDB read failure and on fail-closed audit sink failure.
  - `503` on `DatabaseSessionError`.
- **`test/route_permissions.test.js`**, **`test/swagger-specs.test.js`**, **`test/cors.test.js`**, **`test/rate_limit.test.js`** (extend):
  - Permission matrix covers `POST /exports/full` → `exports:admin`.
  - OpenAPI spec documents `POST /exports/full`, `x-required-permission: exports:admin`, and all status codes.
  - CORS options expose `Content-Disposition` and `X-Export-Id`.
  - `readFullExportRateLimitConfig()` parses defaults and overrides properly.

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
- Regenerate API client schemas from `/openapi.json` after `#85` ships.

---

## 10. Decisions

Locked in with Steve on 2026-12-20:

1. **DECIDED. Main database only.** Export only `DB_NAME`. Other databases
   (`REVIEW_DB_NAME`, future settings DB, etc.) are ephemeral or
   application-specific and are excluded.
2. **DECIDED. Prefix CSV cells for spreadsheet safety.** Neutralize leading
   `=`, `+`, `-`, `@`, `\t`, and `\r` with a leading `'` in CSV files (matching
   `models/export_csv.js`). `json/*.json` serves as the strictly unmutated
   canonical source.
3. **DECIDED. Keep CSV columns strictly 1:1 with stored fields.** Do not add
   derived columns like `flight.bus_label`. Document the bus color legend
   (`1 Red`, `2 White`, `3 Blue`, `4 Green`, `5 Gold`) in `README.txt` and
   `manifest.json`.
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

---

## 11. Rollout Sequence

Following `AGENTS.md` Phased TDD:

1. Maintainer reviews this plan on `sshf-api #85` (and cross-linked
   `sshf-ui #144`).
2. Open a draft PR (`Refs #85`) with the Section 8 tests only; confirm they fail
   for the expected reasons.
3. Maintainer reviews tests and pinned decisions on the PR.
4. Add implementation on the same PR (without altering approved tests), keeping
   OpenAPI, `env.example`, `README.md`, and `docs/DEPLOYMENT.md` in sync.
5. Verify `npm test` and `node --check` on changed `.js` files (Linux and
   Windows compatible), dry-run against `dev`, and inspect a generated ZIP.
6. Confirm/retire any legacy unpublished CouchDB list functions if still present
   in dev/prod design docs.
7. Release to production and unblock `sshf-ui #144`.
