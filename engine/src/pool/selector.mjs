/**
 * 选号算法（E1）：纯函数、不发起 IO。
 *
 * 过滤维度和顺序与实现文档 §3.1 一致：
 * active → 未禁用 → 未排除 → 冷却结束 → 模型可用 → 套餐拒绝未命中。
 * 空结果时区分四种原因（B1/B2/B3/B4），交给上层映射为 503/429/404。
 */

/** 套餐不含某模型的记忆时长（PLAN_REFUSED_MS）。 */
export const PLAN_REFUSED_MS = 6 * 60 * 60 * 1000

export class NoAccountError extends Error {
  /**
   * @param {"empty"|"expired"|"cooling"|"model_not_found"|"plan_refused"} reason
   * @param {{ model: string, retryAfterMs?: number | null }} opts
   */
  constructor(reason, { model, retryAfterMs = null }) {
    super(`没有可用账号：${reason}（model=${model}）`)
    this.name = "NoAccountError"
    this.code = "pool_exhausted"
    this.reason = reason
    this.model = model
    this.retryAfterMs = retryAfterMs
  }
}

/**
 * @param {any} account
 * @returns {Set<string>}
 */
export function modelSetOf(account) {
  const m = account?.models
  if (!m) return new Set()
  if (m instanceof Set) return m
  if (Array.isArray(m)) return new Set(m)
  if (typeof m === "object") return new Set(Object.keys(m).filter((k) => m[k]))
  return new Set()
}

/**
 * @param {any} account
 * @param {string} model
 * @returns {boolean}
 */
export function hasModel(account, model) {
  return modelSetOf(account).has(model)
}

/**
 * 套餐拒绝记忆是否仍在有效期内。
 * @param {any} account
 * @param {string} model
 * @param {number} now
 */
export function refusedOnPlan(account, model, now = Date.now()) {
  const until = account?.refused?.[model]
  return typeof until === "number" && until > now
}

/**
 * 额度因子：无额度数据视为中性 1；无限额度略加权；按剩余比例线性放大，下限 0.2。
 * @param {any} account
 * @returns {number}
 */
export function quotaFactor(account) {
  const c = account?.credits
  if (!c) return 1
  if (c.unlimited) return 1.5
  const limit = Number(c.limit)
  const used = Number(c.used ?? 0)
  if (!(limit > 0) || !Number.isFinite(used)) return 1
  const ratio = Math.max(0, limit - used) / limit
  return Math.min(1, Math.max(0.2, ratio))
}

/**
 * 候选诊断：不返回账号，只返回原因与候选集，便于单测与错误映射。
 * @param {any[]} accounts
 * @param {{ model: string, now?: number, exclude?: Set<string> }} opts
 */
export function diagnose(accounts, { model, now = Date.now(), exclude = new Set() } = {}) {
  const pool = (accounts ?? []).filter((a) => a && !exclude.has(a.id))
  if (!pool.length) return { reason: "empty", candidates: [], retryAfterMs: null }

  const live = pool.filter((a) => (a.status === "active" || a.status === "cooling") && !a.disabled)
  if (!live.length) return { reason: "expired", candidates: [], retryAfterMs: null }

  const withModel = live.filter((a) => hasModel(a, model))
  if (!withModel.length) return { reason: "model_not_found", candidates: [], retryAfterMs: null }

  const notRefused = withModel.filter((a) => !refusedOnPlan(a, model, now))
  if (!notRefused.length) {
    const until = Math.min(...withModel.map((a) => a.refused?.[model] ?? Infinity))
    return {
      reason: "plan_refused",
      candidates: [],
      retryAfterMs: Number.isFinite(until) ? Math.max(0, until - now) : null,
    }
  }

  const ready = notRefused.filter((a) => (a.cooldownUntil ?? 0) <= now)
  if (!ready.length) {
    const earliest = Math.min(...notRefused.map((a) => a.cooldownUntil ?? Infinity))
    return {
      reason: "cooling",
      candidates: [],
      retryAfterMs: Number.isFinite(earliest) ? Math.max(0, earliest - now) : null,
    }
  }

  return { reason: null, candidates: ready, retryAfterMs: null }
}

/**
 * 选出一个账号。
 * @param {any[]} accounts
 * @param {{
 *   model: string, session?: string | null, exclude?: Set<string>,
 *   now?: number, affinity?: { get(session: string): string | null },
 *   random?: () => number,
 * }} opts
 * @returns {any}
 * @throws {NoAccountError}
 */
export function pickAccount(accounts, { model, session = null, exclude = new Set(), now = Date.now(), affinity, random = Math.random } = {}) {
  const d = diagnose(accounts, { model, now, exclude })
  if (d.reason) throw new NoAccountError(d.reason, { model, retryAfterMs: d.retryAfterMs })

  // 会话粘性：同一 session 尽量落在同一账号（Trae 按 session 计会话与结算）
  if (session && affinity) {
    const stickyId = affinity.get(session)
    if (stickyId) {
      const hit = d.candidates.find((a) => a.id === stickyId)
      if (hit) return hit
    }
  }

  const weights = d.candidates.map((a) => Math.max(0, Number(a.weight ?? 1)) * quotaFactor(a))
  const total = weights.reduce((s, w) => s + w, 0)
  if (!(total > 0)) {
    const idx = Math.min(d.candidates.length - 1, Math.floor(random() * d.candidates.length))
    return d.candidates[idx]
  }
  let r = random() * total
  for (let i = 0; i < d.candidates.length; i += 1) {
    r -= weights[i]
    if (r < 0) return d.candidates[i]
  }
  return d.candidates[d.candidates.length - 1]
}
