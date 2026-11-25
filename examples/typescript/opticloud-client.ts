/**
 * opticloud-client.ts — a small, dependency-free client for OptiCloud.
 *
 * Main API (https://api.optipeople.dk, Bearer token from a password grant):
 *   - login with username + password (JSON body)
 *   - refresh with refresh_token + username (username is required)
 *   - renew 60 s before expiry; single-flight refresh on 401, then one retry
 *   - 15-minute backoff after a wrong password (repeated wrong tries can lock the user out)
 *   - unwraps { data, errors, meta } and throws on errors[] even with HTTP 200
 *   - helpers: getCurrentUser, listMachines, getMachine, getCurrentOrder,
 *     setOrderIfDifferent, setOrderCustomFields, createBasicTask
 *
 * External API (https://dataexport.optipeople.dk/api, Authorization: Opti <code>):
 *   - ExternalApiClient.setMachinePartInformation (time-stamped order start)
 *
 * Config (environment variables, read only when you call fromEnv()):
 *   OPTI_API_URL        default https://api.optipeople.dk
 *   OPTI_USERNAME       service-account e-mail
 *   OPTI_PASSWORD       service-account password
 *   OPTI_ACCOUNT_ID     optional; the customer's account id, used when GetCurrentUser is refused
 *                       and checked against it when it answers
 *   OPTI_EXTERNAL_URL   default https://dataexport.optipeople.dk/api
 *   OPTI_ACCESS_CODE    External API access code
 *
 * Runs on Node 18+, Deno, Bun and modern browsers (uses global fetch).
 * Docs: docs/channels/rest-api.md, docs/channels/external-api.md, docs/data/orders-and-batches.md
 * Never commit credentials. Never log the password, tokens or access code.
 */

// ---------------------------------------------------------------------------
// Shared types and errors
// ---------------------------------------------------------------------------

export interface ApiErrorItem {
  title?: string | null;
  message?: string | null;
}

export interface Envelope<T> {
  data: T;
  errors?: ApiErrorItem[] | null;
  meta?: unknown;
}

/** The API answered, but refused (HTTP error, or HTTP 200 with errors[]). */
export class OptiCloudApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly errors: ApiErrorItem[] = [],
  ) {
    super(message);
    this.name = "OptiCloudApiError";
  }
  /** 401/403: the user's access, not a bad record. Keep the record and retry later. */
  get isAccess(): boolean {
    return this.status === 401 || this.status === 403;
  }
  /** Worth retrying with backoff (timeouts, throttling, server errors). */
  get isTransient(): boolean {
    return this.status === 408 || this.status === 429 || this.status >= 500;
  }
}

/** Login refused. `backoffUntil` is set when a password was rejected. */
export class OptiCloudAuthError extends Error {
  constructor(
    message: string,
    readonly kind: "bad-credentials" | "backoff" | "unexpected",
    readonly backoffUntil: number | null = null,
  ) {
    super(message);
    this.name = "OptiCloudAuthError";
  }
}

function readEnv(name: string): string | undefined {
  const g = globalThis as { process?: { env?: Record<string, string | undefined> } };
  return g.process?.env?.[name];
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function errorText(errors: ApiErrorItem[]): string {
  return errors.map((e) => [e.title, e.message].filter(Boolean).join(": ")).join("; ") || "unknown error";
}

const ZERO_GUID = "00000000-0000-0000-0000-000000000000";

/** OptiCloud GUIDs are not strict RFC 4122: validate loosely. */
export const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text.trim() === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return text; // some endpoints answer a plain string on error
  }
}

/** Turns a response into its `data`, throwing on HTTP errors and on errors[] (even with HTTP 200). */
function unwrap<T>(res: Response, body: unknown, what: string): T {
  const env = body && typeof body === "object" ? (body as Envelope<T>) : null;
  const errors = env && Array.isArray(env.errors) ? env.errors : [];
  if (!res.ok) {
    const detail = errors.length ? errorText(errors) : typeof body === "string" ? body : res.statusText;
    throw new OptiCloudApiError(`${what}: HTTP ${res.status} ${detail}`, res.status, errors);
  }
  if (errors.length > 0) {
    throw new OptiCloudApiError(`${what}: ${errorText(errors)}`, res.status, errors);
  }
  return (env ? env.data : (body as T)) as T;
}

// ---------------------------------------------------------------------------
// Main API client
// ---------------------------------------------------------------------------

/** Where to remember the wrong-password backoff so every process respects it (optional). */
export interface BackoffStore {
  get(): Promise<number | null>;
  set(untilEpochMs: number): Promise<void>;
}

export interface OptiCloudClientOptions {
  baseUrl?: string;
  username: string;
  password: string;
  /** Per-request timeout in ms (default 20 000). */
  timeoutMs?: number;
  /** Share the 15-minute wrong-password backoff across processes. Defaults to memory only. */
  backoffStore?: BackoffStore;
  /**
   * Optional configured account id. getAccountId() prefers GET /api/User/GetCurrentUser, falls back to
   * this value when that call is refused, and throws if both exist and disagree.
   */
  accountId?: string;
}

interface TokenState {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number; // epoch ms
}

interface LoginResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  user_name?: string;
}

export interface CurrentUser {
  id: string;
  email?: string | null;
  name?: string | null;
  accountId: string;
  accountName?: string | null;
  permissionName?: string | null;
  roleName?: string | null;
  associatedAccounts?: unknown[];
}

export interface MachineLight {
  id: string;
  name: string;
  factoryId: string;
}

export interface CreateBasicTaskInput {
  accountId?: string; // defaults to the current user's account
  name: string;
  description?: string; // must not be null: "" is sent when missing
  priorityId: string;
  assignedTo?: string | null;
  machineId?: string | null;
  isPlaceholder?: boolean;
}

const RENEW_BEFORE_MS = 60_000;
const WRONG_PASSWORD_BACKOFF_MS = 15 * 60_000;

export class OptiCloudClient {
  readonly baseUrl: string;
  private readonly username: string;
  private readonly password: string;
  private readonly timeoutMs: number;
  private readonly backoffStore?: BackoffStore;

  private token: TokenState | null = null;
  private pending: Promise<TokenState> | null = null; // single-flight token work
  private backoffUntil = 0;
  private accountId: string | null = null;
  private readonly configuredAccountId: string | null;

  constructor(options: OptiCloudClientOptions) {
    if (!options.username || !options.password) throw new Error("OptiCloudClient: username and password are required");
    const baseUrl = trimSlash(options.baseUrl ?? "https://api.optipeople.dk");
    if (!/^https:\/\//i.test(baseUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(baseUrl)) {
      throw new Error("OptiCloudClient: use https:// (plain http only for localhost)");
    }
    this.baseUrl = baseUrl;
    this.username = options.username;
    this.password = options.password;
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.backoffStore = options.backoffStore;
    this.configuredAccountId = options.accountId?.trim() || null;
  }

  /** Builds a client from OPTI_API_URL, OPTI_USERNAME, OPTI_PASSWORD and the optional OPTI_ACCOUNT_ID. */
  static fromEnv(extra: Partial<OptiCloudClientOptions> = {}): OptiCloudClient {
    return new OptiCloudClient({
      baseUrl: readEnv("OPTI_API_URL") ?? "https://api.optipeople.dk",
      username: readEnv("OPTI_USERNAME") ?? "",
      password: readEnv("OPTI_PASSWORD") ?? "",
      accountId: readEnv("OPTI_ACCOUNT_ID") || undefined,
      ...extra,
    });
  }

  // ---- tokens -------------------------------------------------------------

  private async postLogin(body: Record<string, string>): Promise<{ res: Response; json: unknown }> {
    const res = await fetch(`${this.baseUrl}/api/Authentication/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    return { res, json: await readJson(res) };
  }

  /** Reads a login answer. Returns null when refused; throws "unexpected" for answers that are neither. */
  private parseLogin(res: Response, json: unknown, previousRefresh: string | null): TokenState | null {
    const obj = (json && typeof json === "object" ? json : {}) as LoginResponse & Envelope<LoginResponse | null>;
    // The token is at the top level; accept it inside `data` defensively.
    const tok: LoginResponse = obj.access_token ? obj : obj.data && typeof obj.data === "object" ? obj.data : {};
    if (res.ok && tok.access_token) {
      const seconds = typeof tok.expires_in === "number" && tok.expires_in > 0 ? tok.expires_in : 3600;
      return {
        accessToken: tok.access_token,
        refreshToken: tok.refresh_token ?? previousRefresh, // a refresh answer may omit it
        expiresAt: Date.now() + seconds * 1000,
      };
    }
    const hasErrors = Array.isArray(obj.errors) && obj.errors.length > 0;
    if (res.status === 400 || res.status === 401 || (res.ok && hasErrors)) return null; // refused
    // 200 with neither token nor errors (proxy, captive portal), or 5xx: not a wrong password.
    throw new OptiCloudAuthError(`login: unexpected answer (HTTP ${res.status})`, "unexpected");
  }

  private async currentBackoff(): Promise<number> {
    if (this.backoffStore) {
      const stored = await this.backoffStore.get();
      if (stored && stored > this.backoffUntil) this.backoffUntil = stored;
    }
    return this.backoffUntil;
  }

  private async passwordLogin(): Promise<TokenState> {
    const until = await this.currentBackoff();
    if (Date.now() < until) {
      throw new OptiCloudAuthError(
        `login: waiting after a wrong password until ${new Date(until).toISOString()}`,
        "backoff",
        until,
      );
    }
    const { res, json } = await this.postLogin({
      grant_type: "password",
      username: this.username,
      password: this.password,
    });
    const token = this.parseLogin(res, json, null);
    if (!token) {
      this.backoffUntil = Date.now() + WRONG_PASSWORD_BACKOFF_MS;
      if (this.backoffStore) await this.backoffStore.set(this.backoffUntil);
      throw new OptiCloudAuthError("login: username or password refused", "bad-credentials", this.backoffUntil);
    }
    return token;
  }

  private async refreshOrLogin(current: TokenState | null): Promise<TokenState> {
    if (current?.refreshToken) {
      try {
        const { res, json } = await this.postLogin({
          grant_type: "refresh_token",
          username: this.username, // required on refresh
          refresh_token: current.refreshToken,
        });
        const token = this.parseLogin(res, json, current.refreshToken);
        if (token) return token;
      } catch (e) {
        if (!(e instanceof OptiCloudAuthError)) throw e; // network errors: let the caller retry later
      }
      // Refresh refused or failed: fall back to the password.
    }
    return this.passwordLogin();
  }

  /** Runs token work once for all concurrent callers. */
  private renew(stale: TokenState | null): Promise<TokenState> {
    if (this.token && this.token !== stale && this.token.expiresAt - RENEW_BEFORE_MS > Date.now()) {
      return Promise.resolve(this.token); // someone already renewed it
    }
    if (!this.pending) {
      this.pending = this.refreshOrLogin(this.token)
        .then((t) => (this.token = t))
        .finally(() => (this.pending = null));
    }
    return this.pending;
  }

  private async validToken(): Promise<TokenState> {
    const t = this.token;
    if (t && t.expiresAt - RENEW_BEFORE_MS > Date.now()) return t;
    return this.renew(t);
  }

  // ---- requests -----------------------------------------------------------

  /** Calls the main API and returns `data`. Throws OptiCloudApiError on HTTP errors and on errors[]. */
  async request<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const url = `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
    const send = async (token: TokenState) =>
      fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${token.accessToken}`,
          Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });

    let token = await this.validToken();
    let res = await send(token);
    if (res.status === 401) {
      token = await this.renew(token); // single-flight refresh
      res = await send(token); // retry once
    }
    return unwrap<T>(res, await readJson(res), `${method} ${path}`);
  }

  get<T = unknown>(path: string): Promise<T> {
    return this.request<T>("GET", path);
  }

  post<T = unknown>(path: string, body: unknown): Promise<T> {
    return this.request<T>("POST", path, body);
  }

  put<T = unknown>(path: string, body: unknown): Promise<T> {
    return this.request<T>("PUT", path, body);
  }

  // ---- helpers ------------------------------------------------------------

  /**
   * Who the service user is, and its account (there is no account header).
   * Throws a plain Error if a configured accountId exists and differs from the user's account.
   */
  async getCurrentUser(): Promise<CurrentUser> {
    const user = await this.get<CurrentUser>("/api/User/GetCurrentUser");
    if (!user || !user.accountId) throw new OptiCloudApiError("GetCurrentUser: no accountId", 200);
    if (this.configuredAccountId && user.accountId.toLowerCase() !== this.configuredAccountId.toLowerCase()) {
      // Wrong user or wrong config: never write into an account you did not mean.
      throw new Error(
        `account mismatch: GetCurrentUser says ${user.accountId}, configured accountId is ${this.configuredAccountId}`,
      );
    }
    this.accountId = user.accountId;
    return user;
  }

  /**
   * The account id (cached). Asks GET /api/User/GetCurrentUser first. If that call is refused
   * (401/403, or an answer with errors[]) and an accountId was configured, uses the configured one.
   * Timeouts and 5xx are rethrown so the caller retries. Throws if both exist and disagree.
   */
  async getAccountId(): Promise<string> {
    if (this.accountId) return this.accountId;
    try {
      return (await this.getCurrentUser()).accountId;
    } catch (err) {
      if (err instanceof OptiCloudApiError && !err.isTransient && this.configuredAccountId) {
        this.accountId = this.configuredAccountId;
        return this.accountId;
      }
      throw err;
    }
  }

  /** Machines in the account: [{ id, name, factoryId }]. */
  async listMachines(accountId?: string): Promise<MachineLight[]> {
    const id = accountId ?? (await this.getAccountId());
    const data = await this.get<MachineLight[] | null>(
      `/api/Machine/GetMachinesForAccountLight?accountId=${encodeURIComponent(id)}`,
    );
    return Array.isArray(data) ? data : [];
  }

  /** One machine (includes factoryId). */
  async getMachine(machineId: string): Promise<Record<string, unknown> & { id: string; factoryId: string }> {
    return this.get(`/api/Machine/Get/${encodeURIComponent(machineId)}`);
  }

  /**
   * The machine's current order number.
   *   "<number>"  an order is running
   *   ""          no order (never set, or cleared to the hidden default order)
   *   null        unknown (empty answer): do NOT set an order on this basis
   */
  async getCurrentOrder(machineId: string): Promise<string | null> {
    const d = await this.get<Record<string, unknown> | null>(
      `/api/RealtimeDashboard/GetCurrentOrderActiveByMachineId?machineId=${encodeURIComponent(machineId)}`,
    );
    if (!d || typeof d !== "object") return null;
    if (d.isDefaultPartInfo === true) return "";
    const pon = d.partOrderNumberId;
    if (pon === null || pon === undefined || pon === ZERO_GUID) return "";
    return typeof d.number === "string" ? d.number.trim() : "";
  }

  /**
   * Makes `number` the machine's current order, only if it is not already.
   * SetOrderToMachine uses server time and is NOT idempotent (the same number again
   * starts a new run), so the current order is read first. "" clears (no order).
   * Unknown numbers are created in the machine's factory as identifierType 0.
   * After a failure, call this again: it re-reads before setting.
   */
  async setOrderIfDifferent(
    machineId: string,
    number: string,
    options: { expectedSpeed?: number; totalAmountToProduce?: number | null } = {},
  ): Promise<{ changed: boolean; previous: string }> {
    const wanted = number.trim();
    const current = await this.getCurrentOrder(machineId);
    if (current === null) throw new OptiCloudApiError("current order unknown; not setting", 200);
    if (current === wanted) return { changed: false, previous: current };
    await this.post("/api/RealtimeDashboard/SetOrderToMachine", {
      machineId,
      number: wanted,
      expectedSpeed: options.expectedSpeed ?? 0,
      totalAmountToProduce: options.totalAmountToProduce ?? null,
    });
    return { changed: true, previous: current };
  }

  /**
   * Upserts an order's custom fields by label (ExternalSetPartOrder). Idempotent;
   * does not touch the machine's run. Fields are { label: text }.
   * Pass factoryId, or a machineId to look it up.
   */
  async setOrderCustomFields(
    target: { factoryId: string } | { machineId: string },
    partOrderNumber: string,
    fields: Record<string, string>,
  ): Promise<void> {
    const factoryId = "factoryId" in target ? target.factoryId : (await this.getMachine(target.machineId)).factoryId;
    await this.post("/api/PartOrderNumber/ExternalSetPartOrder", {
      factoryId,
      partOrderNumber,
      customFields: Object.entries(fields).map(([label, text]) => ({ label, text })),
    });
  }

  /** Creates a basic task. Not idempotent: keep your own "already created" record. */
  async createBasicTask(input: CreateBasicTaskInput): Promise<unknown> {
    return this.post("/api/TaskConfiguration/CreateBasicTask", {
      accountId: input.accountId ?? (await this.getAccountId()),
      name: input.name,
      description: input.description ?? "", // null gives HTTP 500
      priorityId: input.priorityId,
      assignedTo: input.assignedTo ?? null,
      machineId: input.machineId ?? null,
      isPlaceholder: input.isPlaceholder ?? false,
    });
  }
}

// ---------------------------------------------------------------------------
// External API client (dataexport.optipeople.dk, Authorization: Opti <code>)
// ---------------------------------------------------------------------------

export interface SetMachinePartInformationInput {
  partInformationName: string;
  machineId: string;
  expectedSpeed?: number | null;
  totalAmountToProduce?: number | null;
  /** When the order takes effect. A Date or ISO 8601 string; sent as UTC. */
  timeOfOccurence?: Date | string | null;
  /** { name: value } pairs. */
  customFields?: Record<string, string>;
}

export class ExternalApiClient {
  readonly baseUrl: string;

  constructor(
    private readonly accessCode: string,
    baseUrl = "https://dataexport.optipeople.dk/api",
    private readonly timeoutMs = 20_000,
  ) {
    if (!accessCode) throw new Error("ExternalApiClient: access code is required");
    this.baseUrl = trimSlash(baseUrl);
  }

  /** Builds a client from OPTI_ACCESS_CODE and OPTI_EXTERNAL_URL. */
  static fromEnv(): ExternalApiClient {
    return new ExternalApiClient(
      readEnv("OPTI_ACCESS_CODE") ?? "",
      readEnv("OPTI_EXTERNAL_URL") ?? "https://dataexport.optipeople.dk/api",
    );
  }

  /** `path` is relative to the base URL, e.g. "/Machine/GetAll". */
  async request<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const url = `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Opti ${this.accessCode}`,
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    return unwrap<T>(res, await readJson(res), `${method} ${path}`);
  }

  /** Starts an order on a machine at a given time (External API #11). */
  async setMachinePartInformation(input: SetMachinePartInformationInput): Promise<void> {
    const t = input.timeOfOccurence;
    await this.request("POST", "/Machine/SetMachinePartInformation", {
      partInformationName: input.partInformationName,
      machineId: input.machineId,
      expectedSpeed: input.expectedSpeed ?? null,
      totalAmountToProduce: input.totalAmountToProduce ?? null,
      timeOfOccurence: t == null ? null : (t instanceof Date ? t : new Date(t)).toISOString(),
      customFields: Object.entries(input.customFields ?? {}).map(([name, value]) => ({ name, value })),
    });
  }
}

// ---------------------------------------------------------------------------
// Usage (not run on import)
// ---------------------------------------------------------------------------
//
// const opti = OptiCloudClient.fromEnv();
// const me = await opti.getCurrentUser();
// const machines = await opti.listMachines(me.accountId);
// const saw = machines.find((m) => m.name === "Saw 2");
// if (saw) {
//   await opti.setOrderIfDifferent(saw.id, "58556");
//   await opti.setOrderCustomFields({ factoryId: saw.factoryId }, "58556", { Customer: "ACME" });
// }
//
// const ext = ExternalApiClient.fromEnv();
// await ext.setMachinePartInformation({
//   partInformationName: "58556",
//   machineId: "11111111-2222-3333-4444-555555555555",
//   timeOfOccurence: "2026-11-25T06:00:00Z",
//   customFields: { Customer: "ACME" },
// });
