import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { CredentialStore, StoreError, assertAccountId } from "../src/credentials/store.mjs"

const KEY = Buffer.alloc(32, 5)
const RECORD = {
  id: "acc_u1",
  realm: "trae-cn",
  name: "Ann",
  auth: { uid: "u1", access: "jwt-plain-secret", refresh: "refresh-plain-secret", expires: 1_765_000_000_000 },
}

async function freshStore(opts = {}) {
  const dir = await mkdtemp(join(tmpdir(), "tm-store-"))
  return { dir, store: new CredentialStore({ dir, key: KEY, ...opts }) }
}

test("保存后可读回，文件是密文信封且不含明文", async () => {
  const { dir, store } = await freshStore()
  await store.save(RECORD)
  const loaded = await store.load("acc_u1")
  assert.deepEqual(loaded, RECORD)
  const text = await readFile(join(dir, "acc_u1.json"), "utf8")
  assert.equal(text.includes("jwt-plain-secret"), false)
  assert.equal(text.includes("refresh-plain-secret"), false)
  const envelope = JSON.parse(text)
  assert.equal(envelope.alg, "aes-256-gcm")
})

test("list 返回记录；损坏文件进入 failures 而不是整体失败", async () => {
  const { dir, store } = await freshStore()
  await store.save(RECORD)
  await store.save({ ...RECORD, id: "acc_u2", auth: { ...RECORD.auth, uid: "u2" } })
  let out = await store.list()
  assert.equal(out.records.length, 2)
  assert.equal(out.failures.length, 0)

  await writeFile(join(dir, "acc_bad.json"), "{not json", "utf8")
  out = await store.list()
  assert.equal(out.records.length, 2)
  assert.equal(out.failures.length, 1)
  assert.equal(out.failures[0].id, "acc_bad")
  assert.equal(out.failures[0].code, "corrupt")
})

test("不存在的账号：not_found；删除幂等", async () => {
  const { store } = await freshStore()
  await assert.rejects(store.load("acc_none"), (err) => err instanceof StoreError && err.code === "not_found")
  await store.remove("acc_none")
  await store.save(RECORD)
  await store.remove("acc_u1")
  await assert.rejects(store.load("acc_u1"), (err) => err.code === "not_found")
})

test("并发写同一账号：串行化且最终文件可解密，无残留 tmp/lock", async () => {
  const { dir, store } = await freshStore()
  const records = Array.from({ length: 5 }, (_, i) => ({
    ...RECORD,
    auth: { ...RECORD.auth, access: `jwt-${i}`, refresh: `refresh-${i}` },
  }))
  await Promise.all(records.map((r) => store.save(r)))
  const loaded = await store.load("acc_u1")
  assert.ok(loaded.auth.access.startsWith("jwt-"))

  const names = await readdir(dir)
  assert.equal(names.some((n) => n.endsWith(".tmp")), false)
  assert.equal(names.some((n) => n.endsWith(".lock")), false)
})

test("锁被占用且不陈旧时：按超时失败", async () => {
  const { dir, store } = await freshStore({ lockTimeoutMs: 60, lockStaleMs: 60_000 })
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, "acc_u1.json.lock"), JSON.stringify({ pid: 1 }), "utf8")
  await assert.rejects(store.save(RECORD), (err) => err instanceof StoreError && err.code === "lock_timeout")
})

test("账号 id 不允许路径穿越", () => {
  for (const bad of ["../x", "a/b", "", "x".repeat(65), ".hidden"]) {
    assert.throws(() => assertAccountId(bad), (err) => err instanceof StoreError && err.code === "bad_id")
  }
  assert.equal(assertAccountId("acc_01HX-1.2"), "acc_01HX-1.2")
})

test("错误的主密钥：解密失败被标记为 bad_key/corrupt", async () => {
  const { dir, store } = await freshStore()
  await store.save(RECORD)
  const other = new CredentialStore({ dir, key: Buffer.alloc(32, 6) })
  await assert.rejects(other.load("acc_u1"), (err) => err.code === "bad_key")
  const out = await other.list()
  assert.equal(out.records.length, 0)
  assert.equal(out.failures.length, 1)
})
