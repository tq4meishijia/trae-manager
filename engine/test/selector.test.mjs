import assert from "node:assert/strict"
import { test } from "node:test"
import { NoAccountError, diagnose, pickAccount, quotaFactor } from "../src/pool/selector.mjs"
import { AffinityMap } from "../src/pool/affinity.mjs"
import { backoffMs, markExpired, markFailure, markSuccess } from "../src/pool/health.mjs"

const NOW = 1_765_000_000_000
/** @param {Partial<any>} over */
const acc = (over = {}) => ({
  id: "a1",
  status: "active",
  disabled: false,
  weight: 1,
  cooldownUntil: null,
  models: ["m1"],
  credits: null,
  refused: {},
  ...over,
})

test("B1 空池：empty + 503 语义", () => {
  assert.throws(
    () => pickAccount([], { model: "m1", now: NOW }),
    (err) => err instanceof NoAccountError && err.reason === "empty",
  )
  assert.equal(diagnose([], { model: "m1", now: NOW }).reason, "empty")
})

test("B2 全部冷却：cooling，带最早恢复时间", () => {
  const accounts = [acc({ id: "a1", status: "cooling", cooldownUntil: NOW + 30_000 }), acc({ id: "a2", status: "cooling", cooldownUntil: NOW + 5_000 })]
  const d = diagnose(accounts, { model: "m1", now: NOW })
  assert.equal(d.reason, "cooling")
  assert.equal(d.retryAfterMs, 5_000)
  assert.throws(() => pickAccount(accounts, { model: "m1", now: NOW }), (err) => err.reason === "cooling")
})

test("B3 模型不在任何账号：model_not_found", () => {
  const d = diagnose([acc({ models: ["other"] })], { model: "m1", now: NOW })
  assert.equal(d.reason, "model_not_found")
})

test("B4 按模型可用性过滤并自动转移", () => {
  const accounts = [acc({ id: "a1", models: ["other"] }), acc({ id: "a2" })]
  assert.equal(pickAccount(accounts, { model: "m1", now: NOW }).id, "a2")
})

test("冷却到期即恢复；排除集生效", () => {
  const accounts = [acc({ id: "a1", cooldownUntil: NOW - 1 }), acc({ id: "a2" })]
  assert.equal(pickAccount(accounts, { model: "m1", now: NOW, exclude: new Set(["a1"]) }).id, "a2")
  assert.equal(diagnose(accounts, { model: "m1", now: NOW, exclude: new Set(["a1", "a2"]) }).reason, "empty")
})

test("套餐拒绝记忆在 6h 内不选该号", () => {
  const accounts = [acc({ id: "a1", refused: { m1: NOW + 60_000 } }), acc({ id: "a2" })]
  assert.equal(pickAccount(accounts, { model: "m1", now: NOW }).id, "a2")
  const only = [acc({ id: "a1", refused: { m1: NOW + 60_000 } })]
  const d = diagnose(only, { model: "m1", now: NOW })
  assert.equal(d.reason, "plan_refused")
  assert.equal(d.retryAfterMs, 60_000)
})

test("会话粘性：同 session 命中已有账号", () => {
  const affinity = new AffinityMap({ now: () => NOW })
  affinity.set("s1", "a2")
  const accounts = [acc({ id: "a1" }), acc({ id: "a2" })]
  assert.equal(pickAccount(accounts, { model: "m1", now: NOW, session: "s1", affinity }).id, "a2")
})

test("粘性目标不可用时回落到其他账号", () => {
  const affinity = new AffinityMap({ now: () => NOW })
  affinity.set("s1", "a1")
  const accounts = [acc({ id: "a1", status: "cooling", cooldownUntil: NOW + 10_000 }), acc({ id: "a2" })]
  assert.equal(pickAccount(accounts, { model: "m1", now: NOW, session: "s1", affinity }).id, "a2")
})

test("加权：random 边界可预测", () => {
  const accounts = [acc({ id: "a1" }), acc({ id: "a2" })]
  assert.equal(pickAccount(accounts, { model: "m1", now: NOW, random: () => 0 }).id, "a1")
  assert.equal(pickAccount(accounts, { model: "m1", now: NOW, random: () => 0.999 }).id, "a2")
})

test("quotaFactor：无数据中性、无限加权、剩余比例与下限", () => {
  assert.equal(quotaFactor(acc()), 1)
  assert.equal(quotaFactor(acc({ credits: { unlimited: true } })), 1.5)
  assert.equal(quotaFactor(acc({ credits: { limit: 100, used: 0 } })), 1)
  assert.equal(quotaFactor(acc({ credits: { limit: 100, used: 50 } })), 0.5)
  assert.equal(quotaFactor(acc({ credits: { limit: 100, used: 99 } })), 0.2)
})

test("冷却退避：指数增长并封顶", () => {
  assert.equal(backoffMs(1), 60_000)
  assert.equal(backoffMs(2), 120_000)
  assert.equal(backoffMs(5), 900_000)
  const a = acc()
  markFailure(a, { now: NOW, base: 10_000, max: 60_000 })
  assert.equal(a.status, "cooling")
  assert.equal(a.cooldownUntil, NOW + 10_000)
  markSuccess(a)
  assert.equal(a.status, "active")
  assert.equal(a.cooldownUntil, null)
})

test("markExpired：状态与 lastError", () => {
  const a = acc()
  markExpired(a, { now: NOW, code: "401" })
  assert.equal(a.status, "expired")
  assert.equal(a.lastError.code, "401")
})

test("AffinityMap：TTL 过期与容量淘汰", () => {
  let now = NOW
  const m = new AffinityMap({ ttlMs: 1_000, max: 2, now: () => now })
  m.set("s1", "a1")
  assert.equal(m.get("s1"), "a1")
  now += 1_500
  assert.equal(m.get("s1"), null)
  m.set("s2", "a2")
  m.set("s3", "a3")
  m.set("s4", "a4")
  assert.equal(m.size, 2)
  assert.equal(m.get("s2"), null)
})
