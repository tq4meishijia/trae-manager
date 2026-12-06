/**
 * HTTP 基础工具：JSON 响应、请求体读取、OpenAI 形态错误。
 * 对外错误统一为 { error: { message, type, code } }（实现文档 §4.2.1）。
 */

export class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   * @param {{ code?: string, type?: string, detail?: unknown }} [opts]
   */
  constructor(status, message, { code, type = "invalid_request_error", detail } = {}) {
    super(message)
    this.name = "HttpError"
    this.status = status
    this.code = code ?? "http_error"
    this.type = type
    this.detail = detail
  }
}

/**
 * @param {import("node:http").ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 * @param {Record<string, string>} [headers]
 */
export function sendJson(res, status, body, headers = {}) {
  if (res.writableEnded) return
  const text = JSON.stringify(body)
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    ...headers,
  })
  res.end(text)
}

/**
 * @param {string} message
 * @param {{ type?: string, code?: string }} [opts]
 */
export function openAIErrorBody(message, { type = "invalid_request_error", code = "invalid_request" } = {}) {
  return { error: { message, type, code } }
}

/**
 * 读取 JSON 请求体；超过上限或非法 JSON 返回 413/400。
 * @param {import("node:http").IncomingMessage} req
 * @param {{ limit?: number }} [opts]
 * @returns {Promise<any>}
 */
export async function readJsonBody(req, { limit = 1_048_576 } = {}) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new HttpError(413, "请求体过大", { code: "payload_too_large" })
    chunks.push(chunk)
  }
  if (!size) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"))
  } catch {
    throw new HttpError(400, "请求体不是合法 JSON", { code: "invalid_json" })
  }
}
