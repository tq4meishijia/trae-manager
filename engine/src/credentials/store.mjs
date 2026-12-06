/**
 * 凭据存储：每账号一个加密文件，文件锁 + 原子替换（B13）。
 *
 * 目录布局：<dataDir>/creds/<accountId>.json（内容为密文信封，无明文）。
 * 写入顺序：临时文件（同目录，wx 独占）→ fsync → rename 覆盖。
 * 并发：写操作按文件加锁；锁文件 <accountId>.json.lock，超时或陈旧锁有明确处理。
 */
import { readFile, open, readdir, rename, stat, unlink } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { decryptRecord, encryptRecord } from "./crypto.mjs"

/** 账号 id 只允许安全字符，避免路径穿越（B13）。 */
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/** 存储错误：code ∈ bad_id | not_found | corrupt | lock_timeout | io_error */
export class StoreError extends Error {
  /**
   * @param {string} message
   * @param {string} code
   * @param {Record<string, unknown>} [detail]
   */
  constructor(message, code, detail = {}) {
    super(message)
    this.name = "StoreError"
    this.code = code
    Object.assign(this, detail)
  }
}

/** @param {string} id */
export function assertAccountId(id) {
  if (typeof id !== "string" || !ID_PATTERN.test(id)) {
    throw new StoreError(`非法账号 id：${JSON.stringify(id)}（仅允许字母数字 . _ -，1..64 字符）`, "bad_id")
  }
  return id
}

export class CredentialStore {
  /**
   * @param {{
   *   dir: string, key: Buffer,
   *   lockTimeoutMs?: number, lockStaleMs?: number,
   *   now?: () => number, logger?: { warn: Function, error: Function },
   * }} opts
   */
  constructor({ dir, key, lockTimeoutMs = 5_000, lockStaleMs = 30_000, now = () => Date.now(), logger }) {
    this.dir = dir
    this.key = key
    this.lockTimeoutMs = lockTimeoutMs
    this.lockStaleMs = lockStaleMs
    this.now = now
    this.logger = logger
  }

  /** @param {string} id */
  fileOf(id) {
    return join(this.dir, `${assertAccountId(id)}.json`)
  }

  /**
   * 保存一条记录（整体加密）。
   * @param {{ id: string } & Record<string, unknown>} record 必须含 id
   * @returns {Promise<void>}
   */
  async save(record) {
    const id = assertAccountId(record?.id)
    const file = this.fileOf(id)
    const envelope = encryptRecord(this.key, record, { accountId: id })
    await this.withLock(file, async () => {
      await this.writeAtomic(file, JSON.stringify(envelope))
    })
  }

  /**
   * 读取并解密一条记录。
   * @param {string} id
   * @returns {Promise<any>}
   */
  async load(id) {
    const file = this.fileOf(id)
    let text
    try {
      text = await readFile(file, "utf8")
    } catch (err) {
      if (err.code === "ENOENT") throw new StoreError(`账号凭据不存在：${id}`, "not_found", { id })
      throw new StoreError(`读取凭据失败：${id}（${err.code ?? err.message}）`, "io_error", { id })
    }
    let envelope
    try {
      envelope = JSON.parse(text)
    } catch {
      throw new StoreError(`凭据文件损坏（非 JSON）：${file}`, "corrupt", { id })
    }
    try {
      return decryptRecord(this.key, envelope, { accountId: id })
    } catch (err) {
      throw new StoreError(`凭据解密失败：${id}（${err.code ?? err.message}）`, err.code === "bad_key" ? "bad_key" : "corrupt", {
        id,
      })
    }
  }

  /**
   * 列出全部凭据；单条损坏不影响其余（状态诚实：失败项单独返回）。
   * @returns {Promise<{ records: any[], failures: Array<{ id: string, code: string, message: string }> }>}
   */
  async list() {
    let names
    try {
      names = await readdir(this.dir)
    } catch (err) {
      if (err.code === "ENOENT") return { records: [], failures: [] }
      throw new StoreError(`读取凭据目录失败：${this.dir}（${err.code ?? err.message}）`, "io_error")
    }
    const records = []
    const failures = []
    for (const name of names) {
      if (!name.endsWith(".json")) continue
      const id = name.slice(0, -".json".length)
      try {
        records.push(await this.load(id))
      } catch (err) {
        failures.push({ id, code: err.code ?? "corrupt", message: err.message })
      }
    }
    records.sort((a, b) => String(a.id).localeCompare(String(b.id)))
    failures.sort((a, b) => a.id.localeCompare(b.id))
    return { records, failures }
  }

  /**
   * 删除一条记录（不存在视为成功，便于幂等）。
   * @param {string} id
   */
  async remove(id) {
    const file = this.fileOf(id)
    await this.withLock(file, async () => {
      try {
        await unlink(file)
      } catch (err) {
        if (err.code !== "ENOENT") throw new StoreError(`删除凭据失败：${id}（${err.code ?? err.message}）`, "io_error", { id })
      }
    })
  }

  /**
   * 临时文件 + rename 原子替换；失败清理临时文件。
   * @param {string} file
   * @param {string} text
   */
  async writeAtomic(file, text) {
    const tmp = `${file}.${process.pid}.${Math.random().toString(16).slice(2, 10)}.tmp`
    let fh
    try {
      fh = await open(tmp, "wx", 0o600)
      await fh.writeFile(text, "utf8")
      await fh.sync()
    } catch (err) {
      if (fh) await fh.close().catch(() => {})
      await unlink(tmp).catch(() => {})
      throw new StoreError(`写入凭据失败：${file}（${err.code ?? err.message}）`, "io_error", { file })
    }
    await fh.close()
    try {
      await rename(tmp, file)
    } catch (err) {
      await unlink(tmp).catch(() => {})
      throw new StoreError(`替换凭据文件失败：${file}（${err.code ?? err.message}）`, "io_error", { file })
    }
  }

  /**
   * 文件锁：wx 独占创建；陈旧锁（mtime 超过 staleMs）视为进程崩溃残留。
   * @template T
   * @param {string} file
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  async withLock(file, fn) {
    const lockPath = `${file}.lock`
    const started = this.now()
    while (true) {
      try {
        const fh = await open(lockPath, "wx", 0o600)
        await fh.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString() }))
        await fh.close()
        break
      } catch (err) {
        if (err.code !== "EEXIST") {
          throw new StoreError(`获取凭据锁失败：${lockPath}（${err.code ?? err.message}）`, "io_error", { file })
        }
        let age = Infinity
        try {
          const st = await stat(lockPath)
          age = this.now() - st.mtimeMs
        } catch {
          continue
        }
        if (age > this.lockStaleMs) {
          this.logger?.warn("清理陈旧凭据锁", { lockPath, ageMs: Math.round(age) })
          await unlink(lockPath).catch(() => {})
          continue
        }
        if (this.now() - started > this.lockTimeoutMs) {
          throw new StoreError(`等待凭据锁超时（${this.lockTimeoutMs} ms）：${lockPath}`, "lock_timeout", { file })
        }
        await sleep(10 + Math.floor(Math.random() * 20))
      }
    }
    try {
      return await fn()
    } finally {
      await unlink(lockPath).catch(() => {})
    }
  }
}
