import assert from "node:assert/strict"
import { mkdtemp, readdir, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { startEngine } from "../src/main.mjs"
import { createLogger } from "../src/obs/logger.mjs"

const TOKEN = "test-token-0123456789"
const KEY = Buffer.alloc(32, 11).toString("base64")
const AUTH = {
  uid: "u1",
  access: "jwt-plain-secret",
  refresh: "refresh-plain-secret",
  expires: Date.now() + 7_200_000,
  accountId: "Ann",
}

let engine
let base
let dataDir
const quiet = createLogger({ level: "error", sink: () => {} })
const fakeUpstream = {
  async models() {
    return [{ id: "m1", name: "Model One", contextWindow: 8192, maxOutput: 4096, input: ["text"] }]
  },
  async usage() {
    return { plan: "Credits", windows: [{ name: "Credits", limit: 100, amount: 1, unit: "credits", resetsAt: "2026-12-31T15:59:59Z" }] }
  },
  async checkin() {
    return { outcome: "done" }
  },
}

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tm-engine-"))
  engine = await startEngine({
    env: {
      TRAE_ENGINE_TOKEN: TOKEN,
      TRAE_CRED_KEY: KEY,
      TRAE_DATA_DIR: dataDir,
      TRAE_ENGINE_PORT: "0",
    },
    logger: quiet,
    upstream: fakeUpstream,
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
  let json
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: res.status, json, text }
}

const authHeader = { authorization: `Bearer ${TOKEN}` }

test("healthz 不需要凭据", async () => {
  const r = await call("/healthz")
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
})

test("内部接口缺 Bearer：401", async () => {
  const r = await call("/internal/status")
  assert.equal(r.status, 401)
  assert.equal(r.json.error.code, "unauthorized")
})

test("status：形状符合内部契约", async () => {
  const r = await call("/internal/status", { headers: authHeader })
  assert.equal(r.status, 200)
  assert.equal(r.json.realm, "trae-cn")
  assert.deepEqual(Object.keys(r.json.accounts).sort(), ["active", "cooling", "error", "expired", "total"])
  assert.equal(r.json.accounts.total, 0)
  assert.equal(r.json.latency.firstTokenP95Ms, null, "无样本时必须是 null，不能是 0")
  assert.equal(r.json.version, "0.1.0")
})

test("新增账号：201，返回视图不含凭据字段", async () => {
  const r = await call("/internal/accounts", {
    method: "POST",
    headers: { ...authHeader, "content-type": "application/json" },
    body: JSON.stringify({ auth: AUTH }),
  })
  assert.equal(r.status, 201)
  assert.equal(r.json.id, "acc_u1")
  assert.equal(r.json.uid, "u1")
  assert.equal(r.json.models, null)
  assert.equal(r.json.modelsKnown, false)
  assert.equal(r.text.includes("jwt-plain-secret"), false)
  assert.equal(r.text.includes("refresh-plain-secret"), false)
  assert.equal("auth" in r.json, false)
})

test("列表与落盘：明文不出现在响应或凭据文件中", async () => {
  const r = await call("/internal/accounts", { headers: authHeader })
  assert.equal(r.status, 200)
  assert.equal(r.json.accounts.length, 1)
  assert.equal(r.text.includes("jwt-plain-secret"), false)

  const dir = join(dataDir, "creds")
  const names = await readdir(dir)
  assert.deepEqual(names.filter((n) => n.endsWith(".json")), ["acc_u1.json"])
  const file = await readFile(join(dir, "acc_u1.json"), "utf8")
  assert.equal(file.includes("jwt-plain-secret"), false)
  assert.equal(file.includes("refresh-plain-secret"), false)
})

test("用量与模型清单：已接线，视图同步套餐与模型数", async () => {
  const usage = await call("/internal/accounts/acc_u1/usage", { headers: authHeader })
  assert.equal(usage.status, 200)
  assert.equal(usage.json.account, "acc_u1")
  assert.equal(usage.json.plan, "Credits")
  const models = await call("/internal/models", { headers: authHeader })
  assert.equal(models.status, 200)
  assert.equal(models.json.object, "list")
  assert.equal(models.json.data[0].id, "m1")
  const view = await call("/internal/accounts/acc_u1", { headers: authHeader })
  assert.equal(view.json.plan, "Credits")
  assert.equal(view.json.credits.limit, 100)
  assert.equal(view.json.credits.used, 1)
  assert.equal(view.json.models, 1)
  assert.equal(view.json.modelsKnown, true)
  const unknown = await call("/internal/whatever", { headers: authHeader })
  assert.equal(unknown.status, 501)
  assert.equal(unknown.json.error.code, "not_implemented")
})

test("删除账号：200，列表归零", async () => {
  const r = await call("/internal/accounts/acc_u1", { method: "DELETE", headers: authHeader })
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  const list = await call("/internal/accounts", { headers: authHeader })
  assert.equal(list.json.accounts.length, 0)
})

test("reload：返回账号数与耗时", async () => {
  const r = await call("/internal/reload", { method: "POST", headers: authHeader })
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.equal(typeof r.json.tookMs, "number")
})

test("未知路径：404（非 /internal 前缀）", async () => {
  const r = await call("/nope")
  assert.equal(r.status, 404)
})
