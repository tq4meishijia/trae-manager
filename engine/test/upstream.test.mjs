import assert from "node:assert/strict"
import { test } from "node:test"
import { UpstreamError, createUpstream, normalizeModels } from "../src/upstream/plugin.mjs"

const AUTH = { type: "oauth", uid: "u1", access: "jwt", refresh: "r", expires: Date.now() + 3_600_000 }

test("normalizeModels：保留 id/name/窗口/输入模态，缺字段为 null", () => {
  const out = normalizeModels({
    a: { id: "a", name: "A", limit: { context: 8192, output: 4096 }, modalities: { input: ["text", "image"] } },
    b: { name: "B" },
    c: null,
  })
  assert.deepEqual(out[0], { id: "a", name: "A", contextWindow: 8192, maxOutput: 4096, input: ["text", "image"] })
  assert.deepEqual(out[1], { id: "b", name: "B", contextWindow: null, maxOutput: null, input: null })
  assert.equal(out.length, 2)
})

test("models：调用插件 provider.models，按 realm 缓存插件实例", async () => {
  let made = 0
  const plugin = async () => {
    made += 1
    return {
      provider: {
        async models(provider, { auth }) {
          assert.equal(auth.uid, "u1")
          assert.deepEqual(Object.keys(provider.models), ["base"])
          return { m1: { id: "m1", name: "One", limit: { context: 1024, output: 512 } } }
        },
      },
    }
  }
  const up = createUpstream({ plugins: { "trae-cn": plugin }, sites: { "trae-cn": { models: { base: {} } } } })
  const first = await up.models({ realm: "trae-cn", auth: AUTH })
  const second = await up.models({ realm: "trae-cn", auth: AUTH })
  assert.equal(first.length, 1)
  assert.equal(first[0].id, "m1")
  assert.deepEqual(second, first)
  assert.equal(made, 1)
})

test("usage：原样返回展示对象", async () => {
  const plugin = async () => ({
    auth: {
      async usage(getAuth) {
        const a = await getAuth()
        return { plan: "Credits", user: a.uid, windows: [{ name: "Credits", limit: 100, amount: 1, unit: "credits" }] }
      },
    },
  })
  const up = createUpstream({ plugins: { "trae-cn": plugin }, sites: {} })
  const out = await up.usage({ realm: "trae-cn", auth: AUTH })
  assert.equal(out.plan, "Credits")
  assert.equal(out.windows[0].limit, 100)
})

test("checkin：调用插件签到钩子", async () => {
  const plugin = async () => ({ auth: { async checkin() { return { outcome: "done" } } } })
  const up = createUpstream({ plugins: { "trae-cn": plugin }, sites: {} })
  assert.equal((await up.checkin({ realm: "trae-cn", auth: AUTH })).outcome, "done")
})

test("bad auth：type 不是 oauth 或缺少 access 时明确拒绝", async () => {
  const up = createUpstream({ plugins: { "trae-cn": async () => ({}) }, sites: {} })
  await assert.rejects(up.usage({ realm: "trae-cn", auth: { type: "success", access: "jwt" } }), (e) => e instanceof UpstreamError && e.code === "bad_auth")
  await assert.rejects(up.models({ realm: "trae-cn", auth: { type: "oauth" } }), (e) => e.code === "bad_auth")
})
