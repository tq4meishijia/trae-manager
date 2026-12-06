/**
 * 引擎配置：环境变量与默认值（实现文档 §8.3）。
 *
 * 硬性约束（B14）：主密钥缺失或非法时启动必须失败并给出明确指引，
 * 禁止静默生成新密钥——那会让既有账号凭据全部无法解密。
 */
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

/** 主密钥长度：AES-256-GCM 要求 32 字节。 */
export const CRED_KEY_BYTES = 32

/** 仅允许的两个 realm。 */
export const REALMS = Object.freeze(["trae-cn", "trae-global"])

/** 配置错误：携带字段名，便于启动失败时直接指出要改哪个变量。 */
export class ConfigError extends Error {
  /**
   * @param {string} message 面向运维的中文说明
   * @param {{ field?: string, code?: string }} [detail]
   */
  constructor(message, { field, code = "invalid_config" } = {}) {
    super(message)
    this.name = "ConfigError"
    this.code = code
    this.field = field ?? null
  }
}

/**
 * 解析主密钥：接受 32 字节的 base64（44 字符）或 64 位 hex。
 * @param {string} text 密钥文本
 * @param {string} [source] 来源（环境变量名或文件路径），用于报错
 * @returns {Buffer} 32 字节密钥
 */
export function parseCredKey(text, source = "TRAE_CRED_KEY") {
  const t = String(text ?? "").trim()
  if (!t) {
    throw new ConfigError(`未配置主密钥（来源：${source}）`, { field: source, code: "missing_cred_key" })
  }
  if (/^[0-9a-f]{64}$/i.test(t)) return Buffer.from(t, "hex")
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(t)) {
    throw new ConfigError(`主密钥必须是 base64 或 hex（来源：${source}）`, { field: source, code: "bad_cred_key" })
  }
  const buf = Buffer.from(t, "base64")
  if (buf.length !== CRED_KEY_BYTES) {
    throw new ConfigError(
      `主密钥必须解码为 ${CRED_KEY_BYTES} 字节，实际 ${buf.length} 字节（来源：${source}）。` +
        `生成方式：node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`,
      { field: source, code: "bad_cred_key" },
    )
  }
  return buf
}

/**
 * @param {string | undefined} raw
 * @param {number} fallback
 * @param {{ field: string, min?: number, max?: number }} opts
 * @returns {number}
 */
function intOf(raw, fallback, { field, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER }) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ConfigError(`${field} 必须是 ${min}..${max} 的整数，实际 "${raw}"`, { field })
  }
  return n
}

/**
 * 读取并校验引擎配置。任何非法值都以 ConfigError 失败，不做"带病启动"。
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Readonly<{
 *   host: string, port: number, token: string, dataDir: string, credKey: Buffer,
 *   defaultRealm: string, maxAttempts: number, cooldownBaseMs: number, cooldownMaxMs: number,
 *   sessionSalt: string, debug: boolean, version: string,
 * }>}
 */
export function loadConfig(env = process.env) {
  const token = String(env.TRAE_ENGINE_TOKEN ?? "").trim()
  if (!token) {
    throw new ConfigError("未配置 TRAE_ENGINE_TOKEN（控制面调用引擎的内部凭据）", {
      field: "TRAE_ENGINE_TOKEN",
      code: "missing_token",
    })
  }
  if (token.length < 8) {
    throw new ConfigError("TRAE_ENGINE_TOKEN 至少 8 个字符", { field: "TRAE_ENGINE_TOKEN", code: "bad_token" })
  }

  const keyFile = String(env.TRAE_CRED_KEY_FILE ?? "").trim()
  let credKey
  let keySource = "TRAE_CRED_KEY"
  if (keyFile) {
    keySource = keyFile
    let text
    try {
      text = readFileSync(keyFile, "utf8")
    } catch (err) {
      throw new ConfigError(`无法读取 TRAE_CRED_KEY_FILE：${keyFile}（${err.code ?? err.message}）`, {
        field: "TRAE_CRED_KEY_FILE",
        code: "unreadable_cred_key_file",
      })
    }
    credKey = parseCredKey(text, keyFile)
  } else {
    credKey = parseCredKey(env.TRAE_CRED_KEY, "TRAE_CRED_KEY")
  }

  const port = intOf(env.TRAE_ENGINE_PORT, 8788, { field: "TRAE_ENGINE_PORT", min: 0, max: 65535 })

  const host = String(env.TRAE_ENGINE_HOST ?? "127.0.0.1").trim() || "127.0.0.1"
  const loopbackHosts = new Set(["127.0.0.1", "localhost", "::1"])
  if (!loopbackHosts.has(host) && env.TRAE_ALLOW_REMOTE !== "1") {
    throw new ConfigError(
      `TRAE_ENGINE_HOST=${host} 不是回环地址。对外开放需显式配置 TRAE_ALLOW_REMOTE=1（实现文档 §4.1）`,
      { field: "TRAE_ENGINE_HOST", code: "remote_not_allowed" },
    )
  }

  const dataDir = String(env.TRAE_DATA_DIR ?? join(homedir(), ".trae-manager", "data")).trim()
  if (!dataDir) {
    throw new ConfigError("TRAE_DATA_DIR 不能为空", { field: "TRAE_DATA_DIR" })
  }

  const defaultRealm = String(env.TRAE_DEFAULT_REALM ?? "trae-cn").trim()
  if (!REALMS.includes(defaultRealm)) {
    throw new ConfigError(`TRAE_DEFAULT_REALM 只能是 ${REALMS.join(" / ")}，实际 "${defaultRealm}"`, {
      field: "TRAE_DEFAULT_REALM",
    })
  }

  const maxAttempts = intOf(env.TRAE_MAX_ATTEMPTS, 3, { field: "TRAE_MAX_ATTEMPTS", min: 1, max: 10 })
  const cooldownBaseMs = intOf(env.TRAE_COOLDOWN_BASE_MS, 60_000, {
    field: "TRAE_COOLDOWN_BASE_MS",
    min: 1_000,
    max: 3_600_000,
  })
  const cooldownMaxMs = intOf(env.TRAE_COOLDOWN_MAX_MS, 900_000, {
    field: "TRAE_COOLDOWN_MAX_MS",
    min: cooldownBaseMs,
    max: 24 * 3_600_000,
  })

  // 会话盐必须固定（index.mjs 的 SESSION 派生），否则 session_id 漂移、计费归属混乱。
  const sessionSalt = String(env.MAGPIE_TRAE_SESSION_SALT ?? join(dataDir, "trae-session-salt")).trim()

  return Object.freeze({
    host,
    port,
    token,
    dataDir,
    credKey,
    keySource,
    defaultRealm,
    maxAttempts,
    cooldownBaseMs,
    cooldownMaxMs,
    sessionSalt,
    debug: env.MAGPIE_TRAE_DEBUG === "1",
    // 本地交互登录页（/login）：默认开启；引擎默认只监听回环，页面另做回环校验。
    devLogin: String(env.TRAE_DEV_LOGIN ?? "1") !== "0",
    version: String(env.TRAE_ENGINE_VERSION ?? "0.1.0"),
  })
}
