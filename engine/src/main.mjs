#!/usr/bin/env node
/**
 * 引擎进程入口：加载配置 → 重建账号池 → 启动内部 HTTP → 优雅停机。
 *
 * 启动失败必须明确退出（ConfigError 退出码 2），不允许"带病启动"或静默重建密钥（B14）。
 */
import { mkdir } from "node:fs/promises"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { ConfigError, loadConfig } from "./config.mjs"
import { CredentialStore } from "./credentials/store.mjs"
import { createDevLogin } from "./http/dev-login.mjs"
import { createInternalApi } from "./http/internal.mjs"
import { LoginManager } from "./login/manager.mjs"
import { protocolLogin } from "./login/protocol.mjs"
import { createLogger } from "./obs/logger.mjs"
import { Pool } from "./pool/index.mjs"
import { createUpstream } from "./upstream/plugin.mjs"

/** 版本号取自 package.json，保证状态接口与包版本一致。 */
function packageVersion() {
  try {
    return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version ?? "0.1.0"
  } catch {
    return "0.1.0"
  }
}

/**
 * 启动引擎；返回句柄供测试或上层进程管理使用。
 * @param {{ env?: NodeJS.ProcessEnv, logger?: any, login?: import("./login/manager.mjs").LoginManager, upstream?: ReturnType<typeof createUpstream> }} [opts]
 */
export async function startEngine({ env = process.env, logger, login, upstream } = {}) {
  const config = loadConfig({ ...env, TRAE_ENGINE_VERSION: packageVersion() })
  const log = logger ?? createLogger({ level: config.debug ? "debug" : "info" })

  // 会话盐必须固定：协议层通过该环境变量派生 session_id。
  if (!process.env.MAGPIE_TRAE_SESSION_SALT) process.env.MAGPIE_TRAE_SESSION_SALT = config.sessionSalt

  const credsDir = join(config.dataDir, "creds")
  await mkdir(credsDir, { recursive: true })
  const store = new CredentialStore({ dir: credsDir, key: config.credKey, logger: log })
  const pool = new Pool({
    store,
    logger: log,
    defaultRealm: config.defaultRealm,
    cooldownBaseMs: config.cooldownBaseMs,
    cooldownMaxMs: config.cooldownMaxMs,
    version: config.version,
  })
  const reload = await pool.reload()

  // 交互式登录：协议层负责浏览器回调，会话与落盘由 LoginManager 负责。
  const loginManager = login ?? new LoginManager({ pool, protocol: protocolLogin, logger: log })

  const internal = createInternalApi({ config, pool, logger: log, login: loginManager, upstream: upstream ?? createUpstream({ logger: log }) })
  const dev = createDevLogin({ login: loginManager, pool, logger: log, enabled: config.devLogin })
  const handler = async (req, res) => {
    if (await dev(req, res)) return
    await internal(req, res)
  }
  const server = createServer((req, res) => {
    handler(req, res).catch((err) => {
      log.error("未捕获的请求错误", { error: err?.message })
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json; charset=utf-8" })
        res.end(JSON.stringify({ error: { message: "internal error", type: "internal_error", code: "internal_error" } }))
      } else {
        res.end()
      }
    })
  })
  server.keepAliveTimeout = 65_000

  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen)
    server.listen(config.port, config.host, resolveListen)
  })
  const bound = server.address()
  const port = typeof bound === "object" && bound ? bound.port : config.port
  log.info("引擎已启动", {
    host: config.host,
    port,
    accounts: reload.accounts,
    failures: reload.failures,
    version: config.version,
  })

  let stopping = null
  /**
   * 优雅停机：先停新连接，最多等 forceAfterMs，然后强制断开。
   * @param {{ forceAfterMs?: number }} [opts]
   */
  async function stop({ forceAfterMs = 10_000 } = {}) {
    if (stopping) return stopping
    loginManager.close?.()
    stopping = new Promise((resolveStop) => {
      const timer = setTimeout(() => {
        log.warn("停机超时，强制断开连接", { forceAfterMs })
        server.closeAllConnections?.()
        resolveStop()
      }, forceAfterMs)
      timer.unref?.()
      server.close(() => {
        clearTimeout(timer)
        log.info("引擎已停止")
        resolveStop()
      })
    })
    return stopping
  }

  return { server, config, pool, store, logger: log, port, stop }
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))

if (invokedDirectly) {
  startEngine()
    .then((engine) => {
      const shutdown = (signal) => {
        engine.logger.info("收到停机信号", { signal })
        engine.stop().then(() => process.exit(0))
      }
      process.once("SIGINT", () => shutdown("SIGINT"))
      process.once("SIGTERM", () => shutdown("SIGTERM"))
    })
    .catch((err) => {
      if (err instanceof ConfigError) {
        process.stderr.write(`配置错误：${err.message}${err.field ? `（字段：${err.field}）` : ""}\n`)
        process.exit(2)
      }
      process.stderr.write(`引擎启动失败：${err?.stack ?? err}\n`)
      process.exit(1)
    })
}
