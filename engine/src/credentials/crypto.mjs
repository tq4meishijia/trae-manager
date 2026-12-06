/**
 * 凭据加密：AES-256-GCM + 账号绑定 AAD。
 *
 * 设计要点：
 * - 静态文件只含密文信封，明文仅存在于引擎内存（PROJECT.md §4.2）；
 * - AAD 绑定 accountId，把 A 账号的凭据文件换到 B 账号名下会解密失败；
 * - kid 为密钥指纹（8 hex），只用于诊断"密钥是否换过"，不泄漏密钥本身。
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto"

/** 信封版本；格式变化必须递增。 */
export const ENVELOPE_VERSION = 1
const ALG = "aes-256-gcm"
const IV_BYTES = 12
const TAG_BYTES = 16
const AAD_PREFIX = "trae-manager/cred/v1"

/** 加解密错误：code ∈ bad_key | bad_envelope | decrypt_failed */
export class CryptoError extends Error {
  /**
   * @param {string} message
   * @param {string} code
   */
  constructor(message, code) {
    super(message)
    this.name = "CryptoError"
    this.code = code
  }
}

/**
 * @param {Buffer} key
 * @returns {string} 8 位十六进制指纹
 */
export function keyFingerprint(key) {
  assertKey(key)
  return createHash("sha256").update(key).digest("hex").slice(0, 8)
}

/** @param {Buffer} key */
function assertKey(key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new CryptoError("主密钥必须是 32 字节 Buffer", "bad_key")
  }
}

/** @param {string} accountId */
function aadOf(accountId) {
  if (typeof accountId !== "string" || !accountId) {
    throw new CryptoError("加密必须绑定非空 accountId", "bad_envelope")
  }
  return Buffer.from(`${AAD_PREFIX}|${accountId}`, "utf8")
}

/**
 * 加密一条记录。
 * @param {Buffer} key 32 字节主密钥
 * @param {unknown} record 可 JSON 序列化的记录
 * @param {{ accountId: string, now?: () => Date }} opts
 * @returns {{ v: number, alg: string, kid: string, iv: string, tag: string, data: string, at: string }}
 */
export function encryptRecord(key, record, { accountId, now = () => new Date() }) {
  assertKey(key)
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(ALG, key, iv, { authTagLength: TAG_BYTES })
  cipher.setAAD(aadOf(accountId))
  const plain = Buffer.from(JSON.stringify(record), "utf8")
  const data = Buffer.concat([cipher.update(plain), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    v: ENVELOPE_VERSION,
    alg: ALG,
    kid: keyFingerprint(key),
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    data: data.toString("base64"),
    at: now().toISOString(),
  }
}

/**
 * 解密一条记录；任何不匹配（密钥、AAD、密文被改）都失败，绝不返回部分数据。
 * @param {Buffer} key
 * @param {ReturnType<typeof encryptRecord>} envelope
 * @param {{ accountId: string }} opts
 * @returns {unknown}
 */
export function decryptRecord(key, envelope, { accountId }) {
  assertKey(key)
  if (!envelope || typeof envelope !== "object" || envelope.v !== ENVELOPE_VERSION || envelope.alg !== ALG) {
    throw new CryptoError("凭据信封格式不支持", "bad_envelope")
  }
  if (typeof envelope.iv !== "string" || typeof envelope.tag !== "string" || typeof envelope.data !== "string") {
    throw new CryptoError("凭据信封字段缺失", "bad_envelope")
  }
  const iv = Buffer.from(envelope.iv, "base64")
  const tag = Buffer.from(envelope.tag, "base64")
  const data = Buffer.from(envelope.data, "base64")
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new CryptoError("凭据信封 IV/Tag 长度非法", "bad_envelope")
  }
  if (envelope.kid !== keyFingerprint(key)) {
    throw new CryptoError(
      `主密钥指纹不匹配（信封 ${envelope.kid}，当前 ${keyFingerprint(key)}）。` +
        "通常说明 TRAE_CRED_KEY 换过；请恢复原密钥，不要删除凭据文件",
      "bad_key",
    )
  }
  const decipher = createDecipheriv(ALG, key, iv, { authTagLength: TAG_BYTES })
  decipher.setAAD(aadOf(accountId))
  decipher.setAuthTag(tag)
  let plain
  try {
    plain = Buffer.concat([decipher.update(data), decipher.final()])
  } catch {
    throw new CryptoError("凭据解密失败：密钥、账号或密文被改动", "decrypt_failed")
  }
  try {
    return JSON.parse(plain.toString("utf8"))
  } catch {
    throw new CryptoError("凭据明文不是合法 JSON", "decrypt_failed")
  }
}
