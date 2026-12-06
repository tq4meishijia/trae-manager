/**
 * 协议钩子门面：把 vendored `packages/trae` 插件的 models / usage / checkin
 * 钩子包装成引擎可直接调用的窄接口（D-008 的 facade；不改 `protocol/*`）。
 *
 * 插件实例按 realm 缓存：协议层在实例内缓存了模型清单、函数选择与续期状态，
 * 每次请求都新建实例会让这些缓存失效，也会重复读同一份清单。
 */
import { TraeCNAuthPlugin, TraeGlobalAuthPlugin, _internal } from "../protocol/index.mjs"

const DEFAULT_PLUGINS = {
  "trae-cn": TraeCNAuthPlugin,
  "trae-global": TraeGlobalAuthPlugin,
}
const DEFAULT_SITES = _internal.SITES

export class UpstreamError extends Error {
  /**
   * @param {string} message
   * @param {{ code?: string, status?: number }} [opts]
   */
  constructor(message, { code = "upstream_error", status = 502 } = {}) {
    super(message)
    this.name = "UpstreamError"
    this.code = code
    this.status = status
  }
}

/**
 * 协议钩子返回的模型表（id → OpenAI 风格条目）转成稳定数组。
 * @param {Record<string, any>} raw
 */
export function normalizeModels(raw) {
  const out = []
  for (const [key, m] of Object.entries(raw ?? {})) {
    if (!m || typeof m !== "object") continue
    const id = String(m.id ?? key)
    if (!id) continue
    out.push({
      id,
      name: String(m.name ?? id),
      contextWindow: finiteOrNull(m.limit?.context),
      maxOutput: finiteOrNull(m.limit?.output),
      input: Array.isArray(m.modalities?.input) ? [...m.modalities.input] : null,
    })
  }
  return out
}

/** @param {any} v */
function finiteOrNull(v) {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : null
}

/**
 * @param {{
 *   plugins?: Record<string, any>,
 *   sites?: Record<string, any>,
 *   logger?: any,
 * }} [opts]
 */
export function createUpstream({ plugins = DEFAULT_PLUGINS, sites = DEFAULT_SITES, logger } = {}) {
  /** @type {Map<string, Promise<any>>} */
  const hooks = new Map()

  /** @param {string} realm */
  function hooksOf(realm) {
    if (!plugins[realm]) return Promise.reject(new UpstreamError(`未注册的 realm：${realm}`, { code: "invalid_realm", status: 400 }))
    if (!hooks.has(realm)) {
      hooks.set(
        realm,
        Promise.resolve(plugins[realm]({ client: {} })).then((h) => {
          if (!h) throw new UpstreamError(`${realm} 插件未返回钩子`, { code: "plugin_failed" })
          return h
        }),
      )
    }
    return hooks.get(realm)
  }

  /**
   * @param {string} realm
   * @param {any} auth
   */
  async function ready(realm, auth) {
    if (!auth || typeof auth !== "object") throw new UpstreamError("账号缺少凭据", { code: "bad_auth" })
    if (auth.type !== "oauth" || !auth.access) {
      throw new UpstreamError("账号凭据不是可用的 oauth 记录（请重新登录）", { code: "bad_auth" })
    }
    return hooksOf(realm)
  }

  return {
    /**
     * @param {{ realm: string, auth: any }} input
     * @returns {Promise<Array<{ id: string, name: string, contextWindow: number|null, maxOutput: number|null, input: string[]|null }>>}
     */
    async models({ realm, auth }) {
      const h = await ready(realm, auth)
      if (typeof h.provider?.models !== "function") throw new UpstreamError(`${realm} 不提供模型清单`, { code: "models_unsupported" })
      const provider = { models: sites[realm]?.models ?? {} }
      return normalizeModels(await h.provider.models(provider, { auth }))
    },

    /**
     * 用量是展示对象（plan / windows / error / signIn），原样交给上层，
     * 由上层决定如何映射到账号视图；读取失败时协议层用 `error` 表示，不伪造 0。
     * @param {{ realm: string, auth: any }} input
     */
    async usage({ realm, auth }) {
      const h = await ready(realm, auth)
      if (typeof h.auth?.usage !== "function") throw new UpstreamError(`${realm} 不提供用量读取`, { code: "usage_unsupported" })
      return h.auth.usage(async () => auth)
    },

    /**
     * @param {{ realm: string, auth: any }} input
     */
    async checkin({ realm, auth }) {
      const h = await ready(realm, auth)
      if (typeof h.auth?.checkin !== "function") throw new UpstreamError(`${realm} 不提供每日签到`, { code: "checkin_unsupported" })
      const out = await h.auth.checkin(async () => auth)
      logger?.info("签到结果", { realm, outcome: out?.outcome ?? null })
      return out
    },
  }
}
