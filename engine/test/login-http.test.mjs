import assert from "node:assert/strict"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { startEngine } from "../src/main.mjs"
import { createLogger } from "../src/obs/logger.mjs"

const TOKEN = "test-token-0123456789"
const KEY = Buffer.alloc(32, 12).toString("base64")

const fakeLogin = {
  async start({ realm, enterprise }) {
    return {
      sid: "ls_fake",
      realm: realm ?? "trae-cn",
      enterprise: Boolean(enterprise),
      url: "https://example.test/authorization?x=1",
      instructions: "在浏览器完成授权",
      expiresAt: Date.now() + 600_000,
    }
  },
  get(sid) {
    if (sid !== "ls_fake") return null
    return { sid, realm: "trae-cn", enterprise: false, status: "pending", url: "https://example.test/authorization?x=1", createdAt: 1, expiresAt: Date.now() + 600_000, account: null, error: null }
  },
}

let engine
let base
const quiet = createLogger({ level: "error", sink: () => {} })

before(async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "tm-login-http-"))
  engine = await startEngine({
    env: {
      TRAE_ENGINE_TOKEN: TOKEN,
      TRAE_CRED_KEY: KEY,
      TRAE_DATA_DIR: dataDir,
      TRAE_ENGINE_PORT: "0",
    },
    logger: quiet,
    login: fakeLogin,
  })
  base = `http://127.0.0.1:${engine.port}`
})

after(async () => {
  await engine?.stop({ forceAfterMs: 200 })
})

/** @param {string} path @param {RequestInit} [init] */
async function call(path, init = {}) {
  const res = await fetch(base + path, init)
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {}
  return { status: res.status, json, text, headers: res.headers }
}

test("GET /login 返回本地登录页", async () => {
  const r = await call("/login")
  assert.equal(r.status, 200)
  assert.match(r.headers.get("content-type") ?? "", /text\/html/)
  assert.equal(r.text.includes("开始登录"), true)
  assert.equal(r.text.includes("登录页仅限本机访问"), false)
})

test("POST /login/start 返回授权 URL", async () => {
  const r = await call("/login/start", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ realm: "trae-cn", enterprise: false }),
  })
  assert.equal(r.status, 200)
  assert.equal(r.json.sid, "ls_fake")
  assert.equal(r.json.url.includes("example.test"), true)
})

test("GET /login/{sid} 轮询", async () => {
  const r = await call("/login/ls_fake")
  assert.equal(r.status, 200)
  assert.equal(r.json.status, "pending")
  const none = await call("/login/ls_other")
  assert.equal(none.status, 404)
  assert.equal(none.json.error.code, "login_not_found")
})

test("GET /login/accounts 返回池视图（无凭据字段）", async () => {
  const r = await call("/login/accounts")
  assert.equal(r.status, 200)
  assert.deepEqual(r.json.accounts, [])
  assert.match(r.json.version, /^v0\.1\.0/)
})

test("内部登录端点：Bearer 保护，契约与开发页一致", async () => {
  const noAuth = await call("/internal/login/ls_fake")
  assert.equal(noAuth.status, 401)
  const ok = await call("/internal/login/ls_fake", { headers: { authorization: `Bearer ${TOKEN}` } })
  assert.equal(ok.status, 200)
  assert.equal(ok.json.status, "pending")
  const start = await call("/internal/login/start", {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ realm: "trae-global" }),
  })
  assert.equal(start.status, 200)
  assert.equal(start.json.sid, "ls_fake")
})
