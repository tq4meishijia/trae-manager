import assert from "node:assert/strict"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { ConfigError, loadConfig, parseCredKey } from "../src/config.mjs"

const KEY_B64 = Buffer.alloc(32, 7).toString("base64")
const BASE = { TRAE_ENGINE_TOKEN: "token-0123456789", TRAE_CRED_KEY: KEY_B64 }

test("默认值：回环、8788、trae-cn、3 次尝试", () => {
  const cfg = loadConfig({ ...BASE })
  assert.equal(cfg.host, "127.0.0.1")
  assert.equal(cfg.port, 8788)
  assert.equal(cfg.defaultRealm, "trae-cn")
  assert.equal(cfg.maxAttempts, 3)
  assert.equal(cfg.cooldownBaseMs, 60_000)
  assert.equal(cfg.cooldownMaxMs, 900_000)
  assert.equal(cfg.credKey.length, 32)
})

test("主密钥：接受 64 位 hex", () => {
  const hex = Buffer.alloc(32, 9).toString("hex")
  assert.equal(parseCredKey(hex).length, 32)
})

test("主密钥：长度不对时失败并给出可操作的提示", () => {
  assert.throws(
    () => parseCredKey(Buffer.alloc(16).toString("base64")),
    (err) => err instanceof ConfigError && err.code === "bad_cred_key" && /32 字节/.test(err.message),
  )
})

test("必填项缺失：token / 主密钥", () => {
  assert.throws(
    () => loadConfig({ TRAE_CRED_KEY: KEY_B64 }),
    (err) => err.code === "missing_token" && err.field === "TRAE_ENGINE_TOKEN",
  )
  assert.throws(
    () => loadConfig({ TRAE_ENGINE_TOKEN: "token-0123456789" }),
    (err) => err.code === "missing_cred_key",
  )
})

test("主密钥文件优先于内联值", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tm-cfg-"))
  const file = join(dir, "cred.key")
  await writeFile(file, Buffer.alloc(32, 3).toString("base64"), "utf8")
  const cfg = loadConfig({ ...BASE, TRAE_CRED_KEY: Buffer.alloc(32, 4).toString("base64"), TRAE_CRED_KEY_FILE: file })
  assert.equal(cfg.keySource, file)
  assert.deepEqual(cfg.credKey, Buffer.alloc(32, 3))
})

test("非回环监听必须显式放行", () => {
  assert.throws(
    () => loadConfig({ ...BASE, TRAE_ENGINE_HOST: "0.0.0.0" }),
    (err) => err.code === "remote_not_allowed",
  )
  const cfg = loadConfig({ ...BASE, TRAE_ENGINE_HOST: "0.0.0.0", TRAE_ALLOW_REMOTE: "1" })
  assert.equal(cfg.host, "0.0.0.0")
})

test("非法数值与 realm 被拒绝", () => {
  assert.throws(() => loadConfig({ ...BASE, TRAE_ENGINE_PORT: "abc" }), (err) => err.field === "TRAE_ENGINE_PORT")
  assert.throws(() => loadConfig({ ...BASE, TRAE_DEFAULT_REALM: "trae-eu" }), (err) => err.field === "TRAE_DEFAULT_REALM")
  assert.throws(() => loadConfig({ ...BASE, TRAE_MAX_ATTEMPTS: "0" }), (err) => err.field === "TRAE_MAX_ATTEMPTS")
  assert.throws(
    () => loadConfig({ ...BASE, TRAE_COOLDOWN_BASE_MS: "10" }),
    (err) => err.field === "TRAE_COOLDOWN_BASE_MS",
  )
})
