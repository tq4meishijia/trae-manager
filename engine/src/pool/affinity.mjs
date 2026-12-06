/**
 * 会话粘性（E1）：session_id → accountId 的 TTL 映射。
 *
 * 只保存最近 30 min 的映射，超过上限按插入顺序淘汰，避免长跑内存膨胀。
 */
export class AffinityMap {
  /**
   * @param {{ ttlMs?: number, max?: number, now?: () => number }} [opts]
   */
  constructor({ ttlMs = 30 * 60 * 1000, max = 10_000, now = () => Date.now() } = {}) {
    this.ttlMs = ttlMs
    this.max = max
    this.now = now
    /** @type {Map<string, { accountId: string, at: number }>} */
    this.map = new Map()
  }

  /**
   * @param {string} session
   * @returns {string | null}
   */
  get(session) {
    const rec = this.map.get(session)
    if (!rec) return null
    if (this.now() - rec.at > this.ttlMs) {
      this.map.delete(session)
      return null
    }
    return rec.accountId
  }

  /**
   * @param {string} session
   * @param {string} accountId
   */
  set(session, accountId) {
    if (!session || !accountId) return
    this.map.delete(session)
    this.map.set(session, { accountId, at: this.now() })
    if (this.map.size > this.max) {
      const oldest = this.map.keys().next().value
      if (oldest !== undefined) this.map.delete(oldest)
    }
  }

  /** @param {string} session */
  delete(session) {
    this.map.delete(session)
  }

  /** 清理过期项。 */
  prune() {
    const now = this.now()
    for (const [k, v] of this.map) {
      if (now - v.at > this.ttlMs) this.map.delete(k)
    }
  }

  get size() {
    return this.map.size
  }
}
