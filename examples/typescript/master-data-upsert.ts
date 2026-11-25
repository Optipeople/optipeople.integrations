/**
 * master-data-upsert.ts
 *
 * Dependency-free examples for the OptiCloud list module (MasterData).
 * See docs/data/master-data-lists.md for the rules behind every step.
 *
 *   (a) ensureList        - find or create a list and its columns (main API, Bearer)
 *   (b) insertIdempotent  - CreateRow with a client key; on refusal, look the key up (main API)
 *       upsertByKey       - lookup, then UpdateRow or CreateRow (main API, for changing master data)
 *   (c) externalUpsert    - ExternalCreateOrUpdateRow, the server-side upsert (External API, Opti code)
 *   (d) attachFile        - row first, upload second, UpdateRow third (main API)
 *
 * Needs Node 18+ (global fetch, FormData, Blob) or a browser-like runtime.
 * It does not log in: pass a function that returns a valid Bearer token
 * (see examples/typescript/opticloud-client.ts and docs/guides/service-account.md).
 *
 * Run the demo (writes to the account! use a test list):
 *   OPTI_API_URL=https://api.optipeople.dk OPTI_TOKEN=<access_token> \
 *   OPTI_ACCOUNT_ID=<ACCOUNT_ID> [OPTI_ACCESS_CODE=<OPTI_ACCESS_CODE>] \
 *   npx tsx examples/typescript/master-data-upsert.ts
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** MasterDataColumnType. Send the number; reads may return the number or the name. */
export enum ColumnType {
  String = 0,
  Decimal = 1,
  Int = 2,
  DateTime = 3,
  Bool = 4,
  Long = 5,
  Lookup = 6,
  Link = 7,
  Blob = 8,
}

export interface ColumnSpec {
  name: string;
  friendlyName: string;
  dataType: ColumnType;
  isRequired?: boolean;
  isUnique?: boolean;
  isKey?: boolean;
  lookupTableId?: string | null;
  sqlTableName?: string | null;
  displayColumn?: string | null;
  /** Blob only: JSON array of allowed extensions as a string, e.g. '[".pdf"]'. */
  configuration?: string | null;
}

export interface ListSpec {
  name: string;
  friendlyName: string;
  description: string;
  columns: ColumnSpec[];
}

export interface LinkValue {
  url: string;
  name: string;
}

export interface BlobValue {
  name: string | null;
  contentType: string | null;
  reference: string | null;
}

export type CellValue = string | number | boolean | null | LinkValue | BlobValue;
export type RowValues = Record<string, CellValue>;

export interface Row {
  id: string;
  createdDate?: string;
  /** Keys as the server returned them (often camelCased). Use getValue() to read. */
  values: Record<string, unknown>;
}

export interface RowsPage {
  rows: Row[];
  page: number;
  totalPages: number | null;
  count: number | null;
}

/** auth: 401/403. rejected: other 4xx or 200-with-errors. notFound: 404. transient: network, 408, 429, 5xx. */
export type ErrorKind = "auth" | "rejected" | "notFound" | "transient";

export class OptiCloudError extends Error {
  constructor(message: string, readonly kind: ErrorKind, readonly status: number | null) {
    super(message);
    this.name = "OptiCloudError";
  }
}

export interface MainApi {
  /** e.g. https://api.optipeople.dk */
  baseUrl: string;
  /** Returns a valid Bearer access token (renewed by the caller's auth client). */
  token: () => Promise<string>;
  timeoutMs?: number;
}

export interface ExternalApi {
  /** e.g. https://dataexport.optipeople.dk/api */
  baseUrl: string;
  /** <OPTI_ACCESS_CODE>; never log it. */
  accessCode: string;
  timeoutMs?: number;
}

// ---------------------------------------------------------------------------
// Tiny fetch wrapper: always checks the {data, errors, meta} envelope.
// ---------------------------------------------------------------------------

function classify(status: number): ErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 404) return "notFound";
  if (status === 408 || status === 429 || status >= 500) return "transient";
  return "rejected";
}

function firstError(body: unknown): string | null {
  const errors = (body as { errors?: unknown } | null)?.errors;
  if (!Array.isArray(errors) || errors.length === 0) return null;
  const e = errors[0] as unknown;
  if (typeof e === "string") return e || "unknown error";
  const o = e as { message?: string; title?: string };
  return o?.message || o?.title || "unknown error";
}

async function send(
  url: string,
  init: { method: string; authorization: string; json?: unknown; form?: FormData; timeoutMs?: number },
): Promise<unknown> {
  const headers: Record<string, string> = { Authorization: init.authorization, Accept: "application/json" };
  let body: string | FormData | undefined;
  if (init.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(init.json);
  } else if (init.form) {
    body = init.form; // fetch sets the multipart boundary itself
  }

  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method,
      headers,
      body,
      signal: AbortSignal.timeout(init.timeoutMs ?? 15_000),
    });
  } catch (err) {
    throw new OptiCloudError(`Unreachable: ${(err as Error).message}`, "transient", null);
  }

  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text.trim() ? JSON.parse(text) : null;
  } catch {
    // Not JSON (some endpoints answer errors as plain text).
    if (!res.ok) throw new OptiCloudError(`HTTP ${res.status}: ${text.slice(0, 200)}`, classify(res.status), res.status);
    throw new OptiCloudError("Unexpected non-JSON answer", "transient", res.status);
  }

  if (res.status === 401 || res.status === 403) {
    throw new OptiCloudError(`Access refused (${res.status})`, "auth", res.status);
  }
  const error = firstError(parsed);
  if (error) {
    // Errors on a 2xx are a refusal of this request.
    throw new OptiCloudError(error, res.ok ? "rejected" : classify(res.status), res.status);
  }
  if (!res.ok) throw new OptiCloudError(`HTTP ${res.status}`, classify(res.status), res.status);
  return (parsed as { data?: unknown } | null)?.data ?? null;
}

// No 401 refresh or retry here: token refresh is left to the api.token() callback. A 401/403 throws
// OptiCloudError kind "auth"; keep the record and retry later. token() must return a valid, renewed
// token on every call (renew before expiry; opticloud-client.ts shows login, refresh and single-flight
// renewal). If you want a refresh-and-retry on 401, wrap the call in your own code.
async function main(api: MainApi, method: string, path: string, json?: unknown, form?: FormData, timeoutMs?: number) {
  return send(`${api.baseUrl.replace(/\/$/, "")}${path}`, {
    method,
    authorization: `Bearer ${await api.token()}`,
    json,
    form,
    timeoutMs: timeoutMs ?? api.timeoutMs,
  });
}

async function external(api: ExternalApi, method: string, path: string, json?: unknown) {
  return send(`${api.baseUrl.replace(/\/$/, "")}${path}`, {
    method,
    authorization: `Opti ${api.accessCode}`,
    json,
    timeoutMs: api.timeoutMs,
  });
}

// ---------------------------------------------------------------------------
// Read helpers: tolerate the shapes OptiCloud actually returns.
// ---------------------------------------------------------------------------

const same = (a: string | undefined | null, b: string) => (a ?? "").toLowerCase() === b.toLowerCase();

function asArray(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) return data as Record<string, unknown>[];
  const o = data as Record<string, unknown> | null;
  for (const k of ["rows", "items", "data", "tables", "columns"]) {
    if (o && Array.isArray(o[k])) return o[k] as Record<string, unknown>[];
  }
  return [];
}

function toRow(r: Record<string, unknown>): Row {
  let values = r.values as unknown;
  if (typeof values === "string") {
    // Some endpoints hand values over as a JSON string.
    try {
      values = JSON.parse(values);
    } catch {
      values = {};
    }
  }
  return {
    id: String(r.id ?? ""),
    createdDate: typeof r.createdDate === "string" ? r.createdDate : undefined,
    values: (values && typeof values === "object" ? values : {}) as Record<string, unknown>,
  };
}

/** Reads a value by column name, case-insensitively (keys may come back camelCased). */
export function getValue(row: Row, column: string): unknown {
  for (const [k, v] of Object.entries(row.values)) if (same(k, column)) return v;
  return undefined;
}

function typeOf(raw: unknown): ColumnType | null {
  if (typeof raw === "number") return raw in ColumnType ? (raw as ColumnType) : null;
  if (typeof raw === "string") {
    if (/^\d+$/.test(raw)) return typeOf(Number(raw));
    if (same(raw, "Document")) return ColumnType.Blob;
    const hit = Object.entries(ColumnType).find(([k]) => same(k, raw));
    return hit ? (hit[1] as ColumnType) : null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// (a) Ensure a list with its columns (main API)
// ---------------------------------------------------------------------------

const ensuring = new Map<string, Promise<string>>();

/**
 * Finds the list by name (visible, then hidden), creates it if missing, adds missing columns.
 * Single-flight per account + list name. Throws if an existing column has the wrong type.
 * Returns the table id. Cache it; call again after a 404 on a row call.
 */
export function ensureList(api: MainApi, accountId: string, spec: ListSpec): Promise<string> {
  const key = `${accountId}|${spec.name.toLowerCase()}`;
  const running = ensuring.get(key);
  if (running) return running;
  const p = doEnsure(api, accountId, spec).finally(() => ensuring.delete(key));
  ensuring.set(key, p);
  return p;
}

async function findTables(api: MainApi, accountId: string, name: string) {
  for (const hidden of [false, true]) {
    const data = await main(api, "GET", `/api/MasterData/GetTables/${encodeURIComponent(accountId)}?includeHidden=${hidden}`);
    const matches = asArray(data).filter((t) => same(t.name as string, name));
    if (matches.length > 0) return { matches, hidden };
  }
  return { matches: [], hidden: false };
}

async function doEnsure(api: MainApi, accountId: string, spec: ListSpec): Promise<string> {
  const found = await findTables(api, accountId, spec.name);
  if (found.matches.length > 1) {
    throw new OptiCloudError(`More than one list named ${spec.name}: a human must merge them`, "rejected", null);
  }

  let tableId: string;
  if (found.matches.length === 1) {
    tableId = String(found.matches[0].id);
    if (found.hidden) console.warn(`List ${spec.name} exists but is hidden; using it.`);
  } else {
    const created = (await main(api, "POST", `/api/MasterData/CreateTable/${encodeURIComponent(accountId)}`, {
      name: spec.name,
      friendlyName: spec.friendlyName,
      description: spec.description,
    })) as Record<string, unknown> | null;
    if (!created?.id) throw new OptiCloudError("CreateTable returned no id", "transient", null);
    tableId = String(created.id);
  }

  const existing = asArray(await main(api, "GET", `/api/MasterData/GetColumns/${tableId}`));
  for (const col of spec.columns) {
    const have = existing.find((c) => same(c.name as string, col.name));
    if (have) {
      const t = typeOf(have.dataType);
      if (t !== null && t !== col.dataType) {
        throw new OptiCloudError(
          `Column ${spec.name}.${col.name} is ${ColumnType[t]}, expected ${ColumnType[col.dataType]}; fix the list by hand`,
          "rejected",
          null,
        );
      }
      continue;
    }
    await main(api, "POST", `/api/MasterData/AddColumn/${tableId}`, {
      name: col.name,
      friendlyName: col.friendlyName,
      dataType: col.dataType,
      isRequired: col.isRequired ?? false,
      isUnique: col.isUnique ?? false,
      isKey: col.isKey ?? false,
      lookupTableId: col.lookupTableId ?? null,
      sqlTableName: col.sqlTableName ?? null,
      displayColumn: col.displayColumn ?? null,
      configuration: col.configuration ?? null,
    });
  }
  return tableId;
}

// ---------------------------------------------------------------------------
// (b) Idempotent insert and upsert on the main API
// ---------------------------------------------------------------------------

export async function getRowsPaged(
  api: MainApi,
  tableId: string,
  opts: { page: number; pageSize: number; orderBy?: string; ascending?: boolean; keyword?: string },
): Promise<RowsPage> {
  const q = new URLSearchParams({ page: String(opts.page), pageSize: String(opts.pageSize) });
  if (opts.orderBy) {
    q.set("Orderby", opts.orderBy);
    q.set("IsAscending", String(opts.ascending ?? false));
  }
  if (opts.keyword) q.set("keyword", opts.keyword);
  const data = (await main(api, "GET", `/api/MasterData/GetRowsPaged/${tableId}?${q}`)) as Record<string, unknown> | null;
  const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : null);
  return {
    rows: asArray(data).map(toRow),
    page: num(data?.page) ?? opts.page,
    totalPages: num(data?.totalPage) ?? num(data?.totalPages),
    count: num(data?.count),
  };
}

/**
 * Finds the row whose keyColumn equals keyValue exactly.
 * keyword search first (fuzzy, so the match is checked), then a bounded read of the newest pages.
 */
export async function findByKey(
  api: MainApi,
  tableId: string,
  keyColumn: string,
  keyValue: string,
  fallback: { orderBy?: string; maxPages?: number } = {},
): Promise<Row | null> {
  const exact = (r: Row) => String(getValue(r, keyColumn) ?? "") === keyValue;

  const hit = (await getRowsPaged(api, tableId, { page: 1, pageSize: 20, keyword: keyValue })).rows.find(exact);
  if (hit) return hit;

  const maxPages = fallback.maxPages ?? 10;
  for (let page = 1; page <= maxPages; page++) {
    const result = await getRowsPaged(api, tableId, { page, pageSize: 500, orderBy: fallback.orderBy, ascending: false });
    const found = result.rows.find(exact);
    if (found) return found;
    const last = result.rows.length === 0 || (result.totalPages !== null ? page >= result.totalPages : result.rows.length < 500);
    if (last) break;
  }
  return null;
}

/**
 * Inserts a row once. values must contain keyColumn (a unique key column).
 * Returns "created" or "existed". Throws OptiCloudError for auth/transient errors and real refusals.
 * Call ensureList again and retry once if this throws kind "notFound" (the list was deleted).
 */
export async function insertIdempotent(
  api: MainApi,
  tableId: string,
  keyColumn: string,
  values: RowValues,
  fallback?: { orderBy?: string; maxPages?: number },
): Promise<{ outcome: "created" | "existed"; rowId: string | null }> {
  const keyValue = values[keyColumn];
  if (typeof keyValue !== "string" || keyValue === "") throw new Error(`values.${keyColumn} must be a non-empty string`);
  try {
    const data = (await main(api, "POST", `/api/MasterData/CreateRow/${tableId}`, { values })) as Record<string, unknown> | null;
    return { outcome: "created", rowId: data && typeof data === "object" && data.id ? String(data.id) : null };
  } catch (err) {
    if (!(err instanceof OptiCloudError) || err.kind !== "rejected") throw err;
    // A refusal may be a re-send of a row that got in. Look it up before calling it a failure.
    const row = await findByKey(api, tableId, keyColumn, keyValue, fallback);
    if (row) return { outcome: "existed", rowId: row.id };
    throw err; // a real refusal: count it; dead-letter after 3 identical refusals in a row
  }
}

/**
 * Main-API upsert for master data that changes: lookup by key, then UpdateRow (partial) or CreateRow.
 * Pass a cache (key -> row id) to skip lookups; entries are dropped on 404.
 */
export async function upsertByKey(
  api: MainApi,
  tableId: string,
  keyColumn: string,
  values: RowValues,
  cache: Map<string, string> = new Map(),
): Promise<{ outcome: "created" | "updated"; rowId: string | null }> {
  const keyValue = String(values[keyColumn] ?? "");
  let rowId = cache.get(keyValue) ?? (await findByKey(api, tableId, keyColumn, keyValue))?.id ?? null;

  if (rowId) {
    try {
      await main(api, "PUT", `/api/MasterData/UpdateRow/${rowId}`, { values });
      cache.set(keyValue, rowId);
      return { outcome: "updated", rowId };
    } catch (err) {
      if (!(err instanceof OptiCloudError) || err.kind !== "notFound") throw err;
      cache.delete(keyValue); // row gone: create it again below
    }
  }
  const r = await insertIdempotent(api, tableId, keyColumn, values);
  if (r.outcome === "existed" && r.rowId) {
    // Created by someone else in the meantime: apply our values.
    await main(api, "PUT", `/api/MasterData/UpdateRow/${r.rowId}`, { values });
  }
  if (r.rowId) cache.set(keyValue, r.rowId);
  return { outcome: r.outcome === "created" ? "created" : "updated", rowId: r.rowId };
}

// ---------------------------------------------------------------------------
// (c) External API: the server-side upsert
// ---------------------------------------------------------------------------

/** Finds a list id by name with the External API (no hidden-list option there). */
export async function externalFindTableId(api: ExternalApi, name: string): Promise<string | null> {
  const tables = asArray(await external(api, "GET", "/MasterData/ExternalGetTables"));
  const hit = tables.find((t) => same(t.name as string, name));
  return hit ? String(hit.id) : null;
}

/**
 * ExternalCreateOrUpdateRow: creates or updates the row matching the table's key columns.
 * values must contain every key column. Send the full row (partial-update semantics are unconfirmed).
 */
export async function externalUpsert(api: ExternalApi, tableId: string, values: RowValues): Promise<Row> {
  const data = (await external(api, "POST", `/MasterData/ExternalCreateOrUpdateRow/${tableId}`, { values })) as Record<
    string,
    unknown
  > | null;
  return toRow(data ?? {});
}

/** ExternalSearchRows: AND match on the given values. Check the result yourself; exactness is unconfirmed. */
export async function externalSearch(api: ExternalApi, tableId: string, values: RowValues): Promise<Row[]> {
  return asArray(await external(api, "POST", `/MasterData/ExternalSearchRows/${tableId}`, { values })).map(toRow);
}

// ---------------------------------------------------------------------------
// (d) Files: row first, upload second, UpdateRow third
// ---------------------------------------------------------------------------

export interface PendingUploads {
  /** Persist durably (file/DB) BEFORE the UpdateRow, so a crash never uploads twice. */
  save(rowId: string, file: BlobValue): Promise<void>;
  load(rowId: string): Promise<BlobValue | null>;
  remove(rowId: string): Promise<void>;
}

/** In-memory stand-in. Replace with something durable in a real connector. */
export class MemoryPendingUploads implements PendingUploads {
  private map = new Map<string, BlobValue>();
  async save(rowId: string, file: BlobValue) {
    this.map.set(rowId, file);
  }
  async load(rowId: string) {
    return this.map.get(rowId) ?? null;
  }
  async remove(rowId: string) {
    this.map.delete(rowId);
  }
}

/**
 * Attaches a file to an existing row. Create the row (with insertIdempotent) BEFORE calling this:
 * a file uploaded but never put in a row can never be deleted.
 */
export async function attachFile(
  api: MainApi,
  tableId: string,
  rowId: string,
  blobColumn: string,
  file: { bytes: Uint8Array; fileName: string; contentType: string },
  pending: PendingUploads,
  extraValues: RowValues = {},
): Promise<BlobValue> {
  // A reference stored by an earlier run that died before UpdateRow: attach that one, do not upload again.
  let stored = await pending.load(rowId);
  if (!stored) {
    const form = new FormData();
    // Copy into a plain ArrayBuffer-backed view (keeps newer TypeScript DOM typings happy).
    form.append("file", new Blob([new Uint8Array(file.bytes)], { type: file.contentType }), file.fileName);
    const data = (await main(api, "POST", `/api/MasterDataBlob/Upload/${tableId}`, undefined, form, 60_000)) as Record<
      string,
      unknown
    > | null;
    const reference = typeof data?.reference === "string" ? data.reference : "";
    if (!reference) throw new OptiCloudError("Upload returned no reference", "transient", null);
    stored = {
      name: typeof data?.name === "string" && data.name ? data.name : file.fileName,
      contentType: typeof data?.contentType === "string" && data.contentType ? data.contentType : file.contentType,
      reference,
    };
    await pending.save(rowId, stored);
  }
  await main(api, "PUT", `/api/MasterData/UpdateRow/${rowId}`, { values: { ...extraValues, [blobColumn]: stored } });
  await pending.remove(rowId);
  return stored;
}

// ---------------------------------------------------------------------------
// Demo
// ---------------------------------------------------------------------------

/** A demo list. Use a name that is clearly a test; never run the demo against real lists. */
export const demoList: ListSpec = {
  name: "ConnectorDemoItems",
  friendlyName: "Connector demo items (test)",
  description: "Test list written by examples/typescript/master-data-upsert.ts. Safe to delete if it holds no files.",
  columns: [
    { name: "ItemNo", friendlyName: "Item no.", dataType: ColumnType.String, isRequired: true, isUnique: true, isKey: true },
    { name: "Description", friendlyName: "Description", dataType: ColumnType.String },
    { name: "StdCycleSec", friendlyName: "Std. cycle (s)", dataType: ColumnType.Decimal },
    { name: "Active", friendlyName: "Active", dataType: ColumnType.Bool },
    { name: "SourceUpdatedAt", friendlyName: "Source updated", dataType: ColumnType.DateTime },
    { name: "ErpLink", friendlyName: "ERP link", dataType: ColumnType.Link },
    { name: "Drawing", friendlyName: "Drawing", dataType: ColumnType.Blob, configuration: '[".pdf"]' },
  ],
};

async function demo(): Promise<void> {
  const env: Record<string, string | undefined> = (globalThis as any).process?.env ?? {};
  const token = env.OPTI_TOKEN;
  const accountId = env.OPTI_ACCOUNT_ID;
  if (!token || !accountId) {
    console.log("Set OPTI_TOKEN and OPTI_ACCOUNT_ID (and optionally OPTI_API_URL, OPTI_ACCESS_CODE).");
    return;
  }
  const api: MainApi = { baseUrl: env.OPTI_API_URL ?? "https://api.optipeople.dk", token: async () => token };

  // (a)
  const tableId = await ensureList(api, accountId, demoList);
  console.log("list id", tableId);

  // (b)
  const item: RowValues = {
    ItemNo: "DEMO-4711",
    Description: "Demo side panel",
    StdCycleSec: 42.5,
    Active: true,
    SourceUpdatedAt: new Date().toISOString(),
    ErpLink: { url: "https://erp.example/items/DEMO-4711", name: "DEMO-4711 in ERP" },
  };
  const first = await insertIdempotent(api, tableId, "ItemNo", item);
  const again = await insertIdempotent(api, tableId, "ItemNo", item); // a retry: must not duplicate
  console.log("insert", first.outcome, "retry", again.outcome);
  const up = await upsertByKey(api, tableId, "ItemNo", { ...item, Description: "Demo side panel, oak" });
  console.log("upsert", up.outcome);

  // (c)
  if (env.OPTI_ACCESS_CODE) {
    const ext: ExternalApi = { baseUrl: env.OPTI_EXTERNAL_URL ?? "https://dataexport.optipeople.dk/api", accessCode: env.OPTI_ACCESS_CODE };
    const extTableId = (await externalFindTableId(ext, demoList.name)) ?? tableId;
    const row = await externalUpsert(ext, extTableId, { ...item, Description: "Demo side panel (external upsert)" });
    console.log("external upsert row", row.id);
  }

  // (d) row exists (from b); now the file. A minimal valid-looking PDF for the demo.
  const rowId = first.rowId ?? again.rowId ?? (await findByKey(api, tableId, "ItemNo", "DEMO-4711"))?.id;
  if (rowId) {
    const pdf = new TextEncoder().encode("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
    const file = await attachFile(
      api,
      tableId,
      rowId,
      "Drawing",
      { bytes: pdf, fileName: "DEMO-4711.pdf", contentType: "application/pdf" },
      new MemoryPendingUploads(),
    );
    console.log("attached", file.name);
  }
}

// Run the demo only when executed directly (Node), not when imported.
const argv: string[] = (globalThis as any).process?.argv ?? [];
if (argv[1] && /master-data-upsert\.(ts|js|mjs)$/.test(argv[1])) {
  demo().catch((err) => {
    console.error(err instanceof OptiCloudError ? `${err.kind} (${err.status ?? "-"}): ${err.message}` : err);
    (globalThis as any).process.exitCode = 1;
  });
}
