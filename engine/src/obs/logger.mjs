/**
 * 结构化日志：JSON lines + 敏感字段脱敏。
 *
 * 约束（R3）：任何 token / jwt / access / refresh / 密钥都不得出现在日志里，
 * 由本模块统一兜底，调用方无需逐个记得。
 */

const SENSITIVE = /(^|_)(access|refresh|token|jwt|key|secret|password|passwd|authorization|credential|creds?)(_|$)/i

/**
 * 递归脱敏：命中敏感键的值替换为 [REDACTED:key]。
 * @param {unknown} value
 * @param {number} [depth]
 * @returns {unknown}
 */
export function redact(value, depth = 0) {
  if (depth > 6) return "[depth-limit]"
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1))
  if (value && typeof value === "object") {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE.test(k) ? `[REDACTED:${k}]` : redact(v, depth + 1)
    }
    return out
  }
  return value
}

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 }

/**
 * @param {{ level?: "debug"|"info"|"warn"|"error", sink?: (line: string) => void, now?: () => Date }} [opts]
 */
export function createLogger({ level = "info", sink = (line) => process.stdout.write(line + "\n"), now = () => new Date() } = {}) {
  const min = LEVELS[level] ?? LEVELS.info

  /**
   * @param {"debug"|"info"|"warn"|"error"} lvl
   * @param {string} msg
   * @param {Record<string, unknown>} [fields]
   */
  function emit(lvl, msg, fields) {
    if (LEVELS[lvl] < min) return
    const line = JSON.stringify({ ts: now().toISOString(), level: lvl, msg, ...(fields ? redact(fields) : {}) })
    sink(line)
  }

  return {
    level,
    debug: (msg, fields) => emit("debug", msg, fields),
    info: (msg, fields) => emit("info", msg, fields),
    warn: (msg, fields) => emit("warn", msg, fields),
    error: (msg, fields) => emit("error", msg, fields),
  }
}
