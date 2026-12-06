/**
 * 内部契约路由：/internal/*，仅回环 + Bearer 校验（实现文档 §4.1）。
 *
 * 已实现：status、accounts 列表/新增/删除、reload。
 * 协议相关端点（usage / checkin / login / models）在协议接线前返回 501，
 * 明确表示"尚未实现"，不以空数据伪装成功。
 */
import { timingSafeEqual } from "node:crypto"
import { HttpError, openAIErrorBody, readJsonBody, sendJson } from "./errors.mjs"

/**
 * @param {{
 *   config: ReturnType<typeof import("../config.mjs").loadConfig>,
 *   pool: import("../pool/index.mjs").Pool,
 *   logger: any,
 *   login?: import("../login/manager.mjs").LoginManager,
 * }} deps
 */
export function createInternalApi({ config, pool, logger, login }) {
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

    const accountMatch = path.match(/^\/internal\/accounts\/([^/]+)(?:\/(usage|checkin))?$/)
    if (accountMatch) {
      const id = decodeURIComponent(accountMatch[1])
      const action = accountMatch[2]
      if (action === "usage" || action === "checkin") {
        throw new HttpError(501, `${action} 尚未接线协议层（M1 后续任务）`, { code: "not_implemented" })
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
