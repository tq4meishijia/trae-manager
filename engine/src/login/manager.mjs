/**
 * 交互式登录会话（E2/登录）：生成授权 URL → 浏览器完成授权 → 轮询结果 → 加密落盘。
 *
 * 模型参考 workbuddy-manager 的 `auth/start` + `auth/poll`：
 * - 前台只拿 `sid` 与 `url`，授权在浏览器完成；
 * - 会话有明确终态（success / failed / expired），终态保留 15 min 供轮询；
 * - 超时（10 min）置 `expired`，迟到结果不再改写终态；
 * - 落盘失败不丢结果，状态为 `failed` 并给出原因（对应 wb issue #146 的教训）。
 *
 * 本模块不碰协议文件：授权动作由注入的 protocol 适配器完成。
 */
import { randomUUID } from "node:crypto"

const REALMS = new Set(["trae-cn", "trae-global"])

export class LoginError extends Error {
  /**
   * @param {string} message
   * @param {{ code?: string, status?: number }} [opts]
   */
  constructor(message, { code = "login_error", status = 502 } = {}) {
    super(message)
    this.name = "LoginError"
    this.code = code
    this.status = status
  }
}

/** 状态取值。 */
export const LOGIN_STATUS = Object.freeze(["pending", "success", "failed", "expired"])

export class LoginManager {
  /**
   * @param {{
   *   pool: import("../pool/index.mjs").Pool,
   *   protocol: { authorize(input: { realm: string, enterprise: boolean }): Promise<{ url: string, callback: () => Promise<any>, instructions?: string }> },
   *   logger?: any,
   *   timeoutMs?: number, resultTtlMs?: number, now?: () => number, maxSessions?: number,
   * }} opts
   */
  constructor({ pool, protocol, logger, timeoutMs = 10 * 60 * 1000, resultTtlMs = 15 * 60 * 1000, now = () => Date.now(), maxSessions = 50 }) {
    this.pool = pool
    this.protocol = protocol
    this.logger = logger
    this.timeoutMs = timeoutMs
    this.resultTtlMs = resultTtlMs
    this.now = now
    this.maxSessions = maxSessions
    /** @type {Map<string, any>} */
    this.sessions = new Map()
  }

  /**
   * 发起一次登录。
   * @param {{ realm?: string, enterprise?: boolean }} [input]
   * @returns {Promise<{ sid: string, realm: string, enterprise: boolean, url: string, instructions: string | null, expiresAt: number }>}
   */
  async start({ realm = "trae-cn", enterprise = false } = {}) {
    if (!REALMS.has(realm)) throw new LoginError(`未知 realm：${realm}`, { code: "invalid_realm", status: 400 })
    this.prune()
    if (this.sessions.size >= this.maxSessions) {
      throw new LoginError("登录会话过多，请稍后再试", { code: "too_many_sessions", status: 429 })
    }

    let opening
    try {
      opening = await this.protocol.authorize({ realm, enterprise })
    } catch (err) {
      throw new LoginError(`发起登录失败：${err?.message ?? err}`, { code: "authorize_failed" })
    }
    if (!opening?.url || typeof opening?.callback !== "function") {
      throw new LoginError("协议层未返回授权 URL 或回调", { code: "authorize_incomplete" })
    }

    const sid = `ls_${randomUUID().replace(/-/g, "").slice(0, 24)}`
    const createdAt = this.now()
    /** @type {any} */
    const session = {
      sid,
      realm,
      enterprise: Boolean(enterprise),
      status: "pending",
      url: String(opening.url),
      instructions: opening.instructions ? String(opening.instructions) : null,
      createdAt,
      expiresAt: createdAt + this.timeoutMs,
      finishedAt: null,
      account: null,
      error: null,
      timer: null,
      resolve: null,
    }
    session.done = new Promise((resolve) => {
      session.resolve = resolve
    })
    this.sessions.set(sid, session)

    session.timer = setTimeout(() => this.expire(sid), this.timeoutMs)

    Promise.resolve(opening.callback())
      .then((result) => this.finish(sid, result))
      .catch((err) => this.finish(sid, { type: "failed", error: err?.message ?? String(err) }))

    this.logger?.info("登录已发起", { sid, realm, enterprise: session.enterprise })
    return {
      sid,
      realm,
      enterprise: session.enterprise,
      url: session.url,
      instructions: session.instructions,
      expiresAt: session.expiresAt,
    }
  }

  /**
   * 查询一次登录状态；终态不会被迟到结果改写。
   * @param {string} sid
   * @returns {null | { sid: string, realm: string, enterprise: boolean, status: string, url: string, instructions: string | null, createdAt: number, expiresAt: number, account: any, error: string | null }}
   */
  get(sid) {
    this.prune()
    const s = this.sessions.get(sid)
    if (!s) return null
    if (s.status === "pending" && this.now() >= s.expiresAt) this.expire(sid)
    return {
      sid: s.sid,
      realm: s.realm,
      enterprise: s.enterprise,
      status: s.status,
      url: s.url,
      instructions: s.instructions,
      createdAt: s.createdAt,
      expiresAt: s.expiresAt,
      account: s.account,
      error: s.error,
    }
  }

  /**
   * @param {string} sid
   * @returns {Promise<any>} 会话终态（供测试与后台编排等待）
   */
  async wait(sid) {
    const s = this.sessions.get(sid)
    if (!s) throw new LoginError(`登录会话不存在：${sid}`, { code: "not_found", status: 404 })
    await s.done
    return this.get(sid)
  }

  /**
   * 结算一次登录：成功则加密落盘并入池。
   * @param {string} sid
   * @param {any} result
   */
  async finish(sid, result) {
    const s = this.sessions.get(sid)
    if (!s || s.status !== "pending") return // 迟到结果：终态已定，忽略
    // 授权已返回：停掉超时计时器，后续落盘延迟不再把会话改成 expired。
    if (s.timer) {
      clearTimeout(s.timer)
      s.timer = null
    }
    const ok = result?.type === "success" || (typeof result?.access === "string" && result.access.length > 0)
    try {
      if (!ok) {
        s.status = "failed"
        s.error = String(result?.error ?? "授权未完成")
      } else {
        // 协议层把授权结果标成 type:"success"，而凭据层要求 type:"oauth"；
        // 这里做一次显式归一，避免落盘后 fromAuth 认不出这份凭据。
        const auth = { ...result, type: "oauth" }
        const view = await this.pool.add({
          auth,
          realm: s.realm,
          name: String(result.accountId ?? result.name ?? result.uid ?? ""),
          enterprise: s.enterprise,
        })
        s.status = "success"
        s.account = { id: view.id, uid: view.uid, name: view.name }
        this.logger?.info("登录成功", { sid, account: view.id })
      }
    } catch (err) {
      // 授权成功但落盘失败：结果记在会话里，不让前端看到"成功"
      s.status = "failed"
      s.error = `账号落盘失败：${err?.message ?? err}`
      this.logger?.error("登录落盘失败", { sid, error: err?.message })
    } finally {
      s.finishedAt = this.now()
      if (s.timer) clearTimeout(s.timer)
      s.resolve?.()
    }
  }

  /** @param {string} sid */
  expire(sid) {
    const s = this.sessions.get(sid)
    if (!s || s.status !== "pending") return
    s.status = "expired"
    s.error = `登录超时（${Math.round(this.timeoutMs / 60_000)} 分钟），请重新发起`
    s.finishedAt = this.now()
    if (s.timer) clearTimeout(s.timer)
    s.resolve?.()
    this.logger?.warn("登录超时", { sid })
  }

  /** 清理：超时的 pending 置 expired；终态保留 resultTtlMs。 */
  prune() {
    const now = this.now()
    for (const s of this.sessions.values()) {
      if (s.status === "pending" && now >= s.expiresAt) this.expire(s.sid)
      else if (s.status !== "pending" && s.finishedAt && now - s.finishedAt > this.resultTtlMs) this.sessions.delete(s.sid)
    }
  }

  /** 进程停机：清掉所有计时器，不阻塞退出。 */
  close() {
    for (const s of this.sessions.values()) {
      if (s.timer) clearTimeout(s.timer)
      s.timer = null
    }
  }
}
