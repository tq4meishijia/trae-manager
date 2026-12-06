import assert from "node:assert/strict"
import { test } from "node:test"
import { CryptoError, decryptRecord, encryptRecord, keyFingerprint } from "../src/credentials/crypto.mjs"

const KEY = Buffer.alloc(32, 1)
const OTHER = Buffer.alloc(32, 2)
const RECORD = { id: "acc_1", realm: "trae-cn", auth: { uid: "u1", access: "jwt-secret-1", refresh: "refresh-secret-1" } }

test("加解密往返：记录原样恢复", () => {
  const env = encryptRecord(KEY, RECORD, { accountId: "acc_1" })
  assert.deepEqual(decryptRecord(KEY, env, { accountId: "acc_1" }), RECORD)
})

test("信封不含明文", () => {
  const env = encryptRecord(KEY, RECORD, { accountId: "acc_1" })
  const text = JSON.stringify(env)
  assert.equal(text.includes("jwt-secret-1"), false)
  assert.equal(text.includes("refresh-secret-1"), false)
  assert.equal(text.includes("acc_1"), false, "accountId 只作为 AAD，不入信封")
})

test("AAD 绑定：账号换名无法解密", () => {
  const env = encryptRecord(KEY, RECORD, { accountId: "acc_1" })
  assert.throws(
    () => decryptRecord(KEY, env, { accountId: "acc_2" }),
    (err) => err instanceof CryptoError && err.code === "decrypt_failed",
  )
})

test("密钥不符：kid 指纹先拦下", () => {
  const env = encryptRecord(KEY, RECORD, { accountId: "acc_1" })
  assert.throws(
    () => decryptRecord(OTHER, env, { accountId: "acc_1" }),
    (err) => err instanceof CryptoError && err.code === "bad_key" && /指纹不匹配/.test(err.message),
  )
})

test("密文被改动：解密失败", () => {
  const env = encryptRecord(KEY, RECORD, { accountId: "acc_1" })
  const raw = Buffer.from(env.data, "base64")
  raw[0] ^= 0xff
  const tampered = { ...env, data: raw.toString("base64") }
  assert.throws(
    () => decryptRecord(KEY, tampered, { accountId: "acc_1" }),
    (err) => err instanceof CryptoError && err.code === "decrypt_failed",
  )
})

test("信封版本不支持时明确失败", () => {
  const env = encryptRecord(KEY, RECORD, { accountId: "acc_1" })
  assert.throws(
    () => decryptRecord(KEY, { ...env, v: 99 }, { accountId: "acc_1" }),
    (err) => err.code === "bad_envelope",
  )
})

test("密钥指纹稳定且为 8 hex", () => {
  assert.match(keyFingerprint(KEY), /^[0-9a-f]{8}$/)
  assert.equal(keyFingerprint(KEY), keyFingerprint(Buffer.from(KEY)))
})
