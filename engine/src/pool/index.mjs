/**
 * 池门面（E1 的组合层）：内存态 + 凭据存储。
 *
 * 只在这里组合 selector / health / store；对外视图绝不包含 access / refresh /
 * devicePrivateKey（实现文档 §4.1）。
 */
import { randomBytes } from "node:crypto"
import { clearCooldown, markExpired, markFailure, markPlanRefused, markSuccess } from "./health.mjs"

const REALMS = new Set(["trae-cn", "trae-global"])
const ID_SAFE = /[^A-Za-z0-9._-]/g

/**
 * @typedef {{
 *   id: string, realm: string, uid: string, name: string, plan: string | null,
 *   status: "active"|"cooling"|"expired"|"disabled"|"error",
 *   weight: number, enterprise: boolean, expiresAt: number, cooldownUntil: number | null,
 *   lastError: { code: string, message: string, at: number } | null,
 *   credits: { limit: number, used: number, unlimited: boolean, until: number } | null,
 *   models: number | null, modelsKnown: boolean,
 * }} AccountView
 */

export class PoolError extends Error {
  /**
   * @param {string} message
   * @param {string} code
   * @param {number} status
   */
  constructor(message, code, status) {
    super(message)
    this.name = "PoolError"
    this.code = code
    this.status = status
  }
}

/**
 * @param {any} auth
 * @param {string} label
 */
function assertAuth(auth, label = "auth") {
  if (!auth || typeof auth !== "object") throw new PoolError(`${label} 必须是对象`, "invalid_auth", 400)
  if (typeof auth.uid !== "string" || !auth.uid) throw new PoolError(`${label}.uid 必填且为字符串`, "invalid_auth", 400)
  for (const f of ["access", "refresh"]) {
    if (typeof auth[f] !== "string" || !auth[f]) throw new PoolError(`${label}.${f} 必填且为字符串`, "invalid_auth", 400)
  }
  if (typeof auth.expires !== "number" || !Number.isFinite(auth.expires)) {
    throw new PoolError(`${label}.expires 必须是毫秒时间戳`, "invalid_auth", 400)
  }
}

export class Pool {
  /**
   * @param {{
   *   store: import("../credentials/store.mjs").CredentialStore,
   *   logger?: any, defaultRealm?: string, cooldownBaseMs?: number, cooldownMaxMs?: number,
   *   now?: () => number, version?: string,
   * }} opts
   */
  constructor({ store, logger, defaultRealm = "trae-cn", cooldownBaseMs = 60_000, cooldownMaxMs = 900_000, now = () => Date.now(), version = "0.1.0" }) {
    this.store = store
    this.logger = logger
    this.defaultRealm = defaultRealm
    this.cooldownBaseMs = cooldownBaseMs
    this.cooldownMaxMs = cooldownMaxMs
    this.now = now
    this.version = version
    this.startedAt = new Date().toISOString()

    /** @type {Map<string, any>} 含明文的记录（仅内存） */
    this.records = new Map()
    /** @type {Map<string, any>} 运行态：status/failures/cooldown/refused/models */
    this.runtime = new Map()
    /** @type {Array<{ id: string, code: string, message: string }>} */
    this.storeFailures = []
    /** @type {number[]} 最近 1 小时失败时间戳 */
    this.failed = []
    this.requests = { inflight: 0, total: 0 }
    this.firstTokenSamples = []
  }

  /**
   * 重读凭据目录并重建内存态。
   * @returns {Promise<{ ok: boolean, accounts: number, failures: number, tookMs: number }>}
   */
  async reload() {
    const started = this.now()
    const { records, failures } = await this.store.list()
    this.records = new Map(records.map((r) => [r.id, r]))
    this.storeFailures = failures
    const nextRuntime = new Map()
    for (const rec of records) {
      const prev = this.runtime.get(rec.id)
      nextRuntime.set(rec.id, prev ?? this.freshRuntime())
    }
    for (const f of failures) {
      nextRuntime.set(f.id, {
        ...this.freshRuntime(),
        status: "error",
        lastError: { code: f.code, message: f.message, at: this.now() },
      })
    }
    this.runtime = nextRuntime
    const tookMs = this.now() - started
    this.logger?.info("池已重建", { accounts: records.length, failures: failures.length, tookMs })
    return { ok: true, accounts: records.length, failures: failures.length, tookMs }
  }

  freshRuntime() {
    return { status: "active", disabled: false, failures: 0, cooldownUntil: null, refused: {}, lastError: null, models: null, plan: null, credits: null }
  }

  /**
   * 新增/覆盖一个账号（凭据整体加密落盘）。
   * @param {any} input { auth, realm?, id?, name?, weight?, enterprise?, credits? }
   * @returns {Promise<AccountView>}
   */
  async add(input) {
    const auth = input?.auth ?? input
    assertAuth(auth)
    const realm = String(input?.realm ?? this.defaultRealm)
    if (!REALMS.has(realm)) throw new PoolError(`未知 realm：${realm}`, "invalid_realm", 400)
    const uid = String(auth.uid)
    const id = String(input?.id ?? `acc_${uid.replace(ID_SAFE, "_")}`)
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) throw new PoolError(`账号 id 非法：${id}`, "invalid_id", 400)

    const record = {
      id,
      realm,
      auth,
      name: String(input?.name ?? auth.accountId ?? uid),
      weight: Number(input?.weight ?? 1) || 1,
      enterprise: Boolean(input?.enterprise ?? false),
      credits: input?.credits ?? null,
      addedAt: new Date(this.now()).toISOString(),
    }
    await this.store.save(record)
    this.records.set(id, record)
    if (!this.runtime.has(id)) this.runtime.set(id, this.freshRuntime())
    this.logger?.info("账号已保存", { id, realm })
    return this.viewOf(record)
  }

  /** @param {string} id */
  async remove(id) {
    await this.store.remove(id)
    this.records.delete(id)
    this.runtime.delete(id)
  }

  /** @param {string} id @returns {any} */
  recordOf(id) {
    const rec = this.records.get(id)
    if (!rec) throw new PoolError(`账号不存在：${id}`, "not_found", 404)
    return rec
  }

  /** @param {string} id */
  runtimeOf(id) {
    let r = this.runtime.get(id)
    if (!r) {
      r = this.freshRuntime()
      this.runtime.set(id, r)
    }
    return r
  }

  /**
   * 对外视图：不含任何凭据字段。
   * @param {any} record
   * @returns {AccountView}
   */
  viewOf(record) {
    const rt = this.runtimeOf(record.id)
    const models = rt.models instanceof Set ? rt.models : rt.models ? new Set(rt.models) : null
    return {
      id: record.id,
      realm: record.realm,
      uid: String(record.auth.uid),
      name: String(record.name ?? record.auth.accountId ?? record.auth.uid),
      plan: rt.plan ?? record.plan ?? null,
      status: rt.status,
      weight: Number(record.weight ?? 1),
      enterprise: Boolean(record.enterprise),
      expiresAt: record.auth.expires,
      cooldownUntil: rt.cooldownUntil ?? null,
      lastError: rt.lastError ?? null,
      credits: rt.credits ?? record.credits ?? null,
      models: models ? models.size : null,
      modelsKnown: models !== null,
    }
  }

  /** @returns {AccountView[]} */
  list() {
    const views = [...this.records.values()].map((r) => this.viewOf(r))
    for (const f of this.storeFailures) {
      const rt = this.runtime.get(f.id)
      views.push({
        id: f.id,
        realm: this.defaultRealm,
        uid: "",
        name: f.id,
        plan: null,
        status: "error",
        weight: 0,
        enterprise: false,
        expiresAt: 0,
        cooldownUntil: null,
        lastError: rt?.lastError ?? { code: f.code, message: f.message, at: this.now() },
        credits: null,
        models: null,
        modelsKnown: false,
      })
    }
    return views
  }

  /** 选号用的合并视图（含运行态字段）。 */
  pickableViews() {
    return this.list().map((v) => {
      const rt = this.runtime.get(v.id)
      return {
        ...v,
        disabled: Boolean(rt?.disabled),
        refused: rt?.refused ?? {},
        models: rt?.models ?? null,
        failures: rt?.failures ?? 0,
      }
    })
  }

  /**
   * 记录一次成功。
   * @param {string} id
   * @param {{ firstTokenMs?: number }} [opts]
   */
  reportSuccess(id, { firstTokenMs } = {}) {
    const rt = this.runtimeOf(id)
    markSuccess(rt)
    if (typeof firstTokenMs === "number" && Number.isFinite(firstTokenMs)) {
      this.firstTokenSamples.push(firstTokenMs)
      if (this.firstTokenSamples.length > 200) this.firstTokenSamples.shift()
    }
  }

  /**
   * 记录一次可恢复失败（429/5xx），设置冷却。
   * @param {string} id
   * @param {{ code?: string, message?: string }} [opts]
   */
  reportFailure(id, { code = "upstream_error", message = "上游失败" } = {}) {
    const rt = this.runtimeOf(id)
    markFailure(rt, { now: this.now(), base: this.cooldownBaseMs, max: this.cooldownMaxMs })
    rt.lastError = { code, message, at: this.now() }
    this.failed.push(this.now())
    this.noteFailed()
  }

  noteFailed() {
    const cutoff = this.now() - 3_600_000
    this.failed = this.failed.filter((t) => t >= cutoff)
  }

  /** @param {string} id */
  reportExpired(id, { code = "expired", message = "登录已失效" } = {}) {
    markExpired(this.runtimeOf(id), { code, message, now: this.now() })
    this.failed.push(this.now())
    this.noteFailed()
  }

  /**
   * @param {string} id
   * @param {string} model
   */
  reportPlanRefused(id, model) {
    markPlanRefused(this.runtimeOf(id), model, { now: this.now() })
  }

  /** @param {string} id */
  resetCooldown(id) {
    clearCooldown(this.runtimeOf(id))
  }

  /**
   * @param {string} id
   * @param {Iterable<string>} models
   */
  setModels(id, models) {
    this.runtimeOf(id).models = new Set(models)
  }

  /**
   * 用量读取成功后更新账号视图（套餐名与 credits 窗口）。
   * 读取失败的 `usage.error` 不写入，保留上一次已知值。
   * @param {string} id
   * @param {any} usage
   */
  setUsage(id, usage) {
    if (!usage || usage.error) return
    const rt = this.runtimeOf(id)
    if (usage.plan) rt.plan = String(usage.plan)
    const credits = creditsOf(usage)
    if (credits) rt.credits = credits
  }

  noteRequestStart() {
    this.requests.inflight += 1
    this.requests.total += 1
  }

  noteRequestEnd() {
    this.requests.inflight = Math.max(0, this.requests.inflight - 1)
  }

  /**
   * @returns {{
   *   realm: string, startedAt: string,
   *   accounts: { total: number, active: number, cooling: number, expired: number, error: number },
   *   requests: { inflight: number, total: number, failed1h: number },
   *   latency: { firstTokenP95Ms: number | null },
   *   version: string,
   * }}
   */
  status() {
    const views = this.list()
    const count = (s) => views.filter((v) => v.status === s).length
    this.noteFailed()
    return {
      realm: this.defaultRealm,
      startedAt: this.startedAt,
      accounts: {
        total: views.length,
        active: count("active"),
        cooling: count("cooling"),
        expired: count("expired"),
        error: count("error"),
      },
      requests: { inflight: this.requests.inflight, total: this.requests.total, failed1h: this.failed.length },
      latency: { firstTokenP95Ms: percentile95(this.firstTokenSamples) },
      version: this.version,
    }
  }
}

/**
 * 从用量展示对象里取 credits 窗口；只有 credits 口径才有该字段。
 * @param {any} usage
 * @returns {{ limit: number, used: number, unlimited: boolean, until: number } | null}
 */
function creditsOf(usage) {
  const windows = Array.isArray(usage?.windows) ? usage.windows : []
  const w = windows.find((x) => String(x?.unit ?? "").toLowerCase() === "credits" || String(x?.name ?? "").toLowerCase() === "credits")
  if (!w) return null
  const limit = Number(w.limit)
  if (!Number.isFinite(limit) || limit <= 0) return null
  const used = Number(w.amount)
  return {
    limit,
    used: Number.isFinite(used) && used >= 0 ? used : 0,
    unlimited: false,
    until: Date.parse(w.resetsAt) || 0,
  }
}

/**
 * @param {number[]} values
 * @returns {number | null}
 */
function percentile95(values) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}
