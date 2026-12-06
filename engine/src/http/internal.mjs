/**
 * 内部契约路由：/internal/*，仅回环 + Bearer 校验（实现文档 §4.1）。
 *
 * 已实现：status、accounts 列表/新增/删除/reload、登录、模型清单、用量、签到。
 * 尚未实现的端点返回 501，明确表示"尚未实现"，不以空数据伪装成功。
 */
import { timingSafeEqual } from "node:crypto"
import { HttpError, openAIErrorBody, readJsonBody, sendJson } from "./errors.mjs"

/**
 * @param {{
 *   config: ReturnType<typeof import("../config.mjs").loadConfig>,
 *   pool: import("../pool/index.mjs").Pool,
 *   logger: any,
 *   login?: import("../login/manager.mjs").LoginManager,
 *   upstream?: ReturnType<typeof import("../upstream/plugin.mjs").createUpstream>,
 * }} deps
 */
export function createInternalApi({ config, pool, logger, login, upstream }) {
  const token = Buffer.from(config.token, "utf8")

  /** @param {import("node:http").IncomingMessage} req */
  function authorized(req) {
    const header = String(req.headers.authorization ?? "")
    if (!header.startsWith("Bearer ")) return false
    const got = Buffer.from(header.slice("Bearer ".length), "utf8")
    if (got.length !== token.length) return false
    return timingSafeEqual(got, token)
  }

  /**
   * @param {import("node:http").IncomingMessage} req
   * @param {import("node:http").ServerResponse} res
   */
  return async function handle(req, res) {
    let url
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1")
    } catch {
      sendJson(res, 400, openAIErrorBody("非法 URL", { code: "bad_url" }))
      return
    }
    const path = url.pathname

    // 健康检查不鉴权：只暴露进程是否活着，不含任何业务数据。
    if (path === "/healthz") {
      sendJson(res, 200, { ok: true })
      return
    }

    if (!path.startsWith("/internal")) {
      sendJson(res, 404, openAIErrorBody("未知路径", { code: "not_found" }))
      return
    }

    if (!authorized(req)) {
      sendJson(res, 401, openAIErrorBody("内部凭据无效", { type: "unauthorized", code: "unauthorized" }), {
        "www-authenticate": "Bearer",
      })
      return
    }

    try {
      await route(req, res, path, url)
    } catch (err) {
      const status = Number(err?.status) || 500
      if (status >= 500) logger?.error("内部接口失败", { path, error: err?.message })
      sendJson(res, status, openAIErrorBody(err?.message ?? "内部错误", { code: err?.code ?? "internal_error", type: status >= 500 ? "internal_error" : "invalid_request_error" }))
    }
  }

  /**
   * 读一个账号的模型清单，并同步池里的模型数（视图不暴露凭据）。
   * @param {any} rec
   */
  async function readModels(rec) {
    const models = await upstream.models({ realm: rec.realm, auth: rec.auth })
    pool.setModels(rec.id, models.map((m) => m.id))
    return models
  }

  /**
   * @param {import("node:http").IncomingMessage} req
   * @param {import("node:http").ServerResponse} res
   * @param {string} path
   * @param {URL} url
   */
  async function route(req, res, path, url) {
    const method = req.method ?? "GET"

    if (path === "/internal/status") {
      if (method !== "GET") throw new HttpError(405, "仅支持 GET", { code: "method_not_allowed" })
      sendJson(res, 200, pool.status())
      return
    }

    if (path === "/internal/accounts") {
      if (method === "GET") {
        sendJson(res, 200, { accounts: pool.list() })
        return
      }
      if (method === "POST") {
        const body = await readJsonBody(req)
        const view = await pool.add(body)
        sendJson(res, 201, view)
        return
      }
      throw new HttpError(405, "仅支持 GET / POST", { code: "method_not_allowed" })
    }

    const accountMatch = path.match(/^\/internal\/accounts\/([^/]+)(?:\/(usage|checkin|models))?$/)
    if (accountMatch) {
      const id = decodeURIComponent(accountMatch[1])
      const action = accountMatch[2]
      if (action === "usage") {
        if (method !== "GET") throw new HttpError(405, "仅支持 GET", { code: "method_not_allowed" })
        if (!upstream) throw new HttpError(501, "用量读取未启用", { code: "not_implemented" })
        const rec = pool.recordOf(id)
        const out = await upstream.usage({ realm: rec.realm, auth: rec.auth })
        if (out?.error) {
          if (out.signIn === "expired") pool.reportExpired(id, { message: out.error })
          throw new HttpError(502, out.error, { code: "usage_failed" })
        }
        pool.setUsage(id, out)
        sendJson(res, 200, { account: id, ...out })
        return
      }
      if (action === "checkin") {
        if (method !== "POST") throw new HttpError(405, "仅支持 POST", { code: "method_not_allowed" })
        if (!upstream) throw new HttpError(501, "签到未启用", { code: "not_implemented" })
        const rec = pool.recordOf(id)
        const out = await upstream.checkin({ realm: rec.realm, auth: rec.auth })
        sendJson(res, 200, { account: id, ...out })
        return
      }
      if (action === "models") {
        if (method !== "GET") throw new HttpError(405, "仅支持 GET", { code: "method_not_allowed" })
        if (!upstream) throw new HttpError(501, "模型清单未启用", { code: "not_implemented" })
        const rec = pool.recordOf(id)
        const models = await readModels(rec)
        sendJson(res, 200, { account: id, data: models })
        return
      }
      if (method === "GET") {
        const rec = pool.recordOf(id)
        sendJson(res, 200, pool.viewOf(rec))
        return
      }
      if (method === "DELETE") {
        await pool.remove(id)
        sendJson(res, 200, { ok: true, id })
        return
      }
      throw new HttpError(405, "仅支持 GET / DELETE", { code: "method_not_allowed" })
    }

    if (path === "/internal/models") {
      if (method !== "GET") throw new HttpError(405, "仅支持 GET", { code: "method_not_allowed" })
      if (!upstream) throw new HttpError(501, "模型清单未启用", { code: "not_implemented" })
      /** @type {Map<string, any>} */
      const union = new Map()
      const accounts = []
      for (const rec of pool.records.values()) {
        try {
          const models = await readModels(rec)
          accounts.push({ id: rec.id, count: models.length })
          for (const m of models) if (!union.has(m.id)) union.set(m.id, m)
        } catch (err) {
          accounts.push({ id: rec.id, error: err?.message ?? String(err), code: err?.code ?? "models_failed" })
          logger?.warn("模型清单读取失败", { account: rec.id, error: err?.message })
        }
      }
      if (pool.records.size > 0 && accounts.every((a) => a.error)) {
        throw new HttpError(502, "所有账号的模型清单都读取失败", { code: "models_failed" })
      }
      sendJson(res, 200, { object: "list", data: [...union.values()], accounts })
      return
    }

    if (path === "/internal/reload") {
      if (method !== "POST") throw new HttpError(405, "仅支持 POST", { code: "method_not_allowed" })
      const result = await pool.reload()
      sendJson(res, 200, result)
      return
    }

    if (path === "/internal/login/start") {
      if (!login) throw new HttpError(501, "登录未启用", { code: "not_implemented" })
      if (method !== "POST") throw new HttpError(405, "仅支持 POST", { code: "method_not_allowed" })
      const body = await readJsonBody(req, { limit: 16_384 })
      const out = await login.start({ realm: body?.realm ?? config.defaultRealm, enterprise: Boolean(body?.enterprise) })
      sendJson(res, 200, out)
      return
    }

    const loginMatch = path.match(/^\/internal\/login\/([^/]+)$/)
    if (loginMatch) {
      if (!login) throw new HttpError(501, "登录未启用", { code: "not_implemented" })
      if (method !== "GET") throw new HttpError(405, "仅支持 GET", { code: "method_not_allowed" })
      const s = login.get(decodeURIComponent(loginMatch[1]))
      if (!s) throw new HttpError(404, "登录会话不存在或已过期", { code: "login_not_found" })
      sendJson(res, 200, s)
      return
    }

    throw new HttpError(501, `端点未实现：${method} ${path}`, { code: "not_implemented" })
  }
}
