/**
 * 冷却与恢复（E1 的写侧）：指数退避，上限由配置给定。
 * 只改传入的账号对象，不持有池状态，便于在 pool 门面里组合。
 */

/**
 * 第 failures 次失败后的冷却时长：base * 2^(failures-1)，封顶 max。
 * @param {number} failures 从 1 开始
 * @param {{ base?: number, max?: number }} [opts]
 * @returns {number}
 */
export function backoffMs(failures, { base = 60_000, max = 900_000 } = {}) {
  const n = Math.max(1, Math.floor(Number(failures) || 1))
  return Math.min(base * 2 ** (n - 1), max)
}

/**
 * 记一次失败并设置冷却。HTTP 429 与上游故障都走这里。
 * @param {any} account
 * @param {{ now?: number, base?: number, max?: number }} [opts]
 * @returns {number} cooldownUntil
 */
export function markFailure(account, { now = Date.now(), base = 60_000, max = 900_000 } = {}) {
  account.failures = (account.failures ?? 0) + 1
  account.cooldownUntil = now + backoffMs(account.failures, { base, max })
  account.status = "cooling"
  return account.cooldownUntil
}

/**
 * 成功一次：清零失败计数；冷却中的账号恢复为 active。
 * @param {any} account
 */
export function markSuccess(account) {
  account.failures = 0
  account.cooldownUntil = null
  if (account.status === "cooling") account.status = "active"
}

/**
 * 标记登录失效（401/1001）。
 * @param {any} account
 * @param {{ code?: string, message?: string, now?: number }} [opts]
 */
export function markExpired(account, { code = "expired", message = "登录已失效", now = Date.now() } = {}) {
  account.status = "expired"
  account.cooldownUntil = null
  account.lastError = { code, message, at: now }
}

/**
 * 标记该模型被套餐拒绝（4008/1005），在 PLAN_REFUSED_MS 内不再尝试该号该模型。
 * @param {any} account
 * @param {string} model
 * @param {{ now?: number, ttlMs?: number }} [opts]
 */
export function markPlanRefused(account, model, { now = Date.now(), ttlMs = 6 * 60 * 60 * 1000 } = {}) {
  account.refused ??= {}
  account.refused[model] = now + ttlMs
}

/**
 * 清除冷却（手动恢复用）。
 * @param {any} account
 */
export function clearCooldown(account) {
  account.failures = 0
  account.cooldownUntil = null
  if (account.status === "cooling") account.status = "active"
}
