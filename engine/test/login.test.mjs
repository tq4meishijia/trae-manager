import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { LoginError, LoginManager } from "../src/login/manager.mjs"

const AUTH = { type: "success", access: "jwt-1", refresh: "refresh-1", expires: 1_765_000_000_000, uid: "u1", accountId: "Ann" }

/** 测试中的 manager 统一登记，结束后清计时器，避免事件循环被挂起。 */
const active = []
/** @param {any} opts */
function manager(opts) {
  const m = new LoginManager(opts)
  active.push(m)
  return m
}
afterEach(() => {
  for (const m of active.splice(0)) m.close()
})

/** 可控的假协议：authorize 返回 URL，callback 由 resolve() 触发。 */
function fakeProtocol() {
  /** @type {any} */
  let settle
  let calls = 0
  return {
    calls: () => calls,
    async authorize({ realm, enterprise }) {
      calls += 1
      return {
        url: `https://${realm}.example/authorization?enterprise=${enterprise}`,
        instructions: "在浏览器完成授权",
        callback: () =>
          new Promise((resolve) => {
            settle = resolve
          }),
      }
    },
    resolve(result) {
      settle?.(result)
    },
  }
}

function fakePool() {
  const added = []
  return {
    added,
    async add(input) {
      added.push(input)
      return { id: `acc_${input.auth.uid}`, uid: input.auth.uid, name: input.name, status: "active" }
    },
  }
}

test("发起登录：返回 sid / url / expiresAt，状态 pending", async () => {
  const protocol = fakeProtocol()
  const pool = fakePool()
  const login = manager({ pool, protocol, timeoutMs: 60_000, now: () => 1_000 })
  const out = await login.start({ realm: "trae-cn" })
  assert.match(out.sid, /^ls_[0-9a-f]{24}$/)
  assert.equal(out.realm, "trae-cn")
  assert.equal(out.url.includes("trae-cn.example"), true)
  assert.equal(out.expiresAt, 61_000)
  const s = login.get(out.sid)
  assert.equal(s.status, "pending")
  assert.equal(s.account, null)
})

test("浏览器授权成功：状态 success，自动加密落盘并入池", async () => {
  const protocol = fakeProtocol()
  const pool = fakePool()
  const login = manager({ pool, protocol })
  const out = await login.start({ realm: "trae-cn" })
  protocol.resolve(AUTH)
  const done = await login.wait(out.sid)
  assert.equal(done.status, "success")
  assert.deepEqual(done.account, { id: "acc_u1", uid: "u1", name: "Ann" })
  assert.equal(pool.added.length, 1)
  assert.equal(pool.added[0].auth.type, "oauth")
  assert.equal(pool.added[0].realm, "trae-cn")
  assert.equal(pool.added[0].auth.access, "jwt-1")
})

test("授权失败：状态 failed 并保留原因，不落盘", async () => {
  const protocol = fakeProtocol()
  const pool = fakePool()
  const login = manager({ pool, protocol })
  const out = await login.start({ realm: "trae-cn" })
  protocol.resolve({ type: "failed", error: "用户拒绝授权" })
  const done = await login.wait(out.sid)
  assert.equal(done.status, "failed")
  assert.equal(done.error, "用户拒绝授权")
  assert.equal(pool.added.length, 0)
})

test("落盘失败：不报成功，错误可读", async () => {
  const protocol = fakeProtocol()
  const pool = { add: async () => { throw new Error("磁盘只读") } }
  const login = manager({ pool, protocol })
  const out = await login.start({ realm: "trae-cn" })
  protocol.resolve(AUTH)
  const done = await login.wait(out.sid)
  assert.equal(done.status, "failed")
  assert.match(done.error, /账号落盘失败：磁盘只读/)
})

test("超时：置 expired；迟到结果不改写终态", async () => {
  const protocol = fakeProtocol()
  const pool = fakePool()
  const login = manager({ pool, protocol, timeoutMs: 20 })
  const out = await login.start({ realm: "trae-cn" })
  const done = await login.wait(out.sid)
  assert.equal(done.status, "expired")
  assert.match(done.error, /登录超时/)
  protocol.resolve(AUTH)
  await new Promise((r) => setTimeout(r, 10))
  const after = login.get(out.sid)
  assert.equal(after.status, "expired")
  assert.equal(pool.added.length, 0)
})

test("未知 realm / 会话不存在", async () => {
  const login = manager({ pool: fakePool(), protocol: fakeProtocol() })
  await assert.rejects(login.start({ realm: "trae-eu" }), (err) => err instanceof LoginError && err.code === "invalid_realm")
  assert.equal(login.get("ls_none"), null)
  await assert.rejects(login.wait("ls_none"), (err) => err.code === "not_found")
})

test("企业登录选择企业授权入口", async () => {
  const protocol = fakeProtocol()
  const login = manager({ pool: fakePool(), protocol })
  const out = await login.start({ realm: "trae-cn", enterprise: true })
  assert.equal(out.enterprise, true)
  assert.equal(out.url.includes("enterprise=true"), true)
})

test("prune：终态按 TTL 清理", async () => {
  let now = 1_000
  const protocol = fakeProtocol()
  const login = manager({ pool: fakePool(), protocol, timeoutMs: 50, resultTtlMs: 100, now: () => now })
  const out = await login.start({ realm: "trae-cn" })
  protocol.resolve(AUTH)
  await login.wait(out.sid)
  now += 50
  assert.equal(login.get(out.sid).status, "success")
  now += 120
  assert.equal(login.get(out.sid), null)
})
