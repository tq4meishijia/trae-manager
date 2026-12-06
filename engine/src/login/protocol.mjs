/**
 * 登录协议适配：把 `packages/trae` 插件的 `authorize()` 包装成 LoginManager 的依赖。
 *
 * `browserSignIn` 自己会在 127.0.0.1 起一个一次性回调服务器，返回
 * `{ url, instructions, callback }`；`callback()` 在浏览器回调后给出
 * `{ type: "success", access, refresh, uid, ... }` 或 `{ type: "failed", error }`。
 * 本文件只做选择与校验，不复制、不改写协议逻辑。
 */
import { TraeCNAuthPlugin, TraeGlobalAuthPlugin } from "../protocol/index.mjs"

const PLUGINS = {
  "trae-cn": TraeCNAuthPlugin,
  "trae-global": TraeGlobalAuthPlugin,
}

/**
 * @param {Record<string, any>} [plugins] 测试可注入假插件
 */
export function createProtocolLogin(plugins = PLUGINS) {
  return {
    /**
     * @param {{ realm: string, enterprise: boolean }} input
     * @returns {Promise<{ url: string, callback: () => Promise<any>, instructions?: string }>}
     */
    async authorize({ realm, enterprise }) {
      const plugin = plugins[realm]
      if (!plugin) throw new Error(`未注册的 realm：${realm}`)
      const hooks = await plugin({ client: {} })
      const methods = hooks?.auth?.methods ?? []
      const method = enterprise ? methods[1] : methods[0]
      if (!method?.authorize) throw new Error(`${realm} 不提供${enterprise ? "企业" : "个人"}登录`)
      const opening = await method.authorize()
      if (!opening?.url) throw new Error(`${realm} 未返回授权 URL`)
      return opening
    },
  }
}

/** 生产使用的适配器。 */
export const protocolLogin = createProtocolLogin()
