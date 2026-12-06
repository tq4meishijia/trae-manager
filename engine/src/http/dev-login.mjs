/**
 * 本地开发用登录页：仅回环可访问，不注入引擎 token。
 *
 * 这是 M1 阶段的临时交互入口（正式面板在 M3 由 web/ 接管）。页面只做三件事：
 * 发起登录 → 打开授权页 → 轮询结果；账号数据始终由引擎内存/加密文件提供。
 */
import { readJsonBody, sendJson } from "./errors.mjs"

/** @param {string | undefined} addr */
function isLoopback(addr) {
  if (!addr) return false
  const a = addr.toLowerCase()
  return a === "::1" || a === "::ffff:127.0.0.1" || a.startsWith("127.")
}

const PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Trae Manager · 本地实例</title>
<style>
  :root { color-scheme: light dark; --bg:#0f1115; --card:#171a21; --line:#2a2f3a; --text:#e8eaf0; --muted:#9aa3b2; --accent:#4c8dff; --ok:#37c98f; --bad:#ff6b6b; --warn:#f0b429; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif; }
  .wrap { max-width: 860px; margin: 0 auto; padding: 40px 20px 64px; }
  h1 { font-size: 22px; margin: 0 0 6px; }
  .sub { color: var(--muted); margin: 0 0 28px; font-size: 14px; }
  .card { background: var(--card); border:1px solid var(--line); border-radius: 14px; padding: 22px; margin-bottom: 22px; }
  .card h2 { font-size: 16px; margin: 0 0 16px; }
  label { display:block; color: var(--muted); font-size: 13px; margin-bottom: 6px; }
  select, input[type=checkbox] { font: inherit; }
  select { width: 100%; padding: 10px 12px; border-radius: 10px; border:1px solid var(--line); background:#0f131a; color:var(--text); }
  .row { display:grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 16px; }
  .check { display:flex; align-items:center; gap:8px; color: var(--text); font-size: 14px; margin-top: 28px; }
  button { font: inherit; cursor: pointer; border:0; border-radius: 10px; padding: 11px 18px; background: var(--accent); color: #fff; font-weight: 600; }
  button:disabled { opacity:.55; cursor: default; }
  .ghost { background: transparent; border:1px solid var(--line); color: var(--text); font-weight: 500; }
  .status { margin-top: 16px; padding: 12px 14px; border-radius: 10px; border:1px dashed var(--line); color: var(--muted); font-size: 14px; word-break: break-all; }
  .status.ok { border-color: color-mix(in srgb, var(--ok) 60%, transparent); color: var(--ok); }
  .status.bad { border-color: color-mix(in srgb, var(--bad) 60%, transparent); color: var(--bad); }
  .status.warn { border-color: color-mix(in srgb, var(--warn) 60%, transparent); color: var(--warn); }
  a { color: var(--accent); }
  table { width:100%; border-collapse: collapse; font-size: 13.5px; }
  th, td { text-align:left; padding: 9px 8px; border-bottom:1px solid var(--line); }
  th { color: var(--muted); font-weight: 500; }
  .pill { display:inline-block; padding: 2px 8px; border-radius: 999px; border:1px solid var(--line); font-size: 12px; }
  .muted { color: var(--muted); }
  @media (max-width: 640px) { .row { grid-template-columns: 1fr; } .check { margin-top: 0; } }
</style>
</head>
<body>
<div class="wrap">
  <h1>Trae Manager · 本地实例</h1>
  <p class="sub">引擎 <span id="version">—</span> · 仅监听 127.0.0.1 · 授权在本机浏览器完成</p>

  <div class="card">
    <h2>添加账号（交互式登录）</h2>
    <div class="row">
      <div>
        <label for="realm">站点</label>
        <select id="realm">
          <option value="trae-cn">Trae CN（trae.cn）</option>
          <option value="trae-global">Trae Global（trae.ai）</option>
        </select>
      </div>
      <div class="check">
        <input type="checkbox" id="enterprise">
        <label for="enterprise" style="margin:0;color:var(--text);font-size:14px">企业席位（console 授权页）</label>
      </div>
    </div>
    <button id="start">开始登录</button>
    <div id="status" class="status">选择站点后点击「开始登录」，浏览器会打开授权页；完成后本页自动刷新结果。</div>
    <p id="fallback" class="muted" style="display:none;margin:12px 0 0;font-size:13px"></p>
  </div>

  <div class="card">
    <h2>已纳管账号 <button id="refresh" class="ghost" style="float:right;padding:6px 12px;font-size:13px">刷新</button></h2>
    <table>
      <thead><tr><th>ID</th><th>名称</th><th>状态</th><th>套餐</th><th>模型数</th></tr></thead>
      <tbody id="accounts"><tr><td colspan="5" class="muted">加载中…</td></tr></tbody>
    </table>
  </div>
</div>
<script>
const $ = (s) => document.querySelector(s)
let sid = null
let timer = null
let pollTick = 0

async function api(path, opts) {
  const r = await fetch(path, { ...(opts || {}), headers: { "content-type": "application/json" } })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error((j && j.error && j.error.message) || ("HTTP " + r.status))
  return j
}

function setStatus(text, kind) {
  const el = $(".status")
  el.textContent = text
  el.className = "status" + (kind ? " " + kind : "")
}

function renderAccounts(list) {
  const body = $("#accounts")
  if (!list.length) { body.innerHTML = '<tr><td colspan="5" class="muted">还没有账号，先完成一次登录。</td></tr>'; return }
  body.innerHTML = ""
  for (const a of list) {
    const tr = document.createElement("tr")
    const cells = [a.id, a.name, a.status, a.plan || "—", a.models == null ? "未知" : String(a.models)]
    for (const v of cells) { const td = document.createElement("td"); td.textContent = v; tr.appendChild(td) }
    body.appendChild(tr)
  }
}

async function loadAccounts() {
  try {
    const out = await api("/login/accounts")
    renderAccounts(out.accounts || [])
    if (out.version) $("#version").textContent = out.version
  } catch (e) { $("#accounts").innerHTML = '<tr><td colspan="5" class="muted">读取失败：' + String(e.message) + '</td></tr>' }
}

function stopPolling() { if (timer) { clearInterval(timer); timer = null } }

async function poll() {
  if (!sid) return
  pollTick += 1
  try {
    const s = await api("/login/" + encodeURIComponent(sid))
    if (s.status === "pending") {
      setStatus("等待浏览器授权…（" + Math.round((s.expiresAt - Date.now()) / 1000) + " 秒后超时）")
      return
    }
    stopPolling()
    if (s.status === "success") {
      setStatus("已登录：" + (s.account?.name || s.account?.uid || "账号") + "（" + (s.account?.id || "") + "）", "ok")
      loadAccounts()
    } else if (s.status === "expired") {
      setStatus(s.error || "登录超时，请重新发起", "warn")
    } else {
      setStatus("登录失败：" + (s.error || "未知原因"), "bad")
    }
    sid = null
  } catch (e) {
    if (pollTick > 450) { stopPolling(); setStatus("轮询已停止：" + String(e.message), "bad") }
  }
}

async function start() {
  const realm = $("#realm").value
  const enterprise = $("#enterprise").checked
  $("#start").disabled = true
  setStatus("正在生成授权 URL…")
  let win = null
  try { win = window.open("about:blank", "_blank") } catch {}
  try {
    const out = await api("/login/start", { method: "POST", body: JSON.stringify({ realm, enterprise }) })
    sid = out.sid
    if (win) win.location = out.url; else window.open(out.url, "_blank", "noopener")
    const fb = $("#fallback")
    fb.style.display = "block"
    fb.innerHTML = '浏览器未打开？手动访问：<a id="authurl" target="_blank" rel="noopener"></a>'
    const link = $("#authurl"); link.href = out.url; link.textContent = out.url
    setStatus("等待浏览器授权… 完成后本页会自动更新。")
    pollTick = 0
    stopPolling(); timer = setInterval(poll, 2000)
  } catch (e) {
    if (win) { try { win.close() } catch {} }
    setStatus("发起失败：" + String(e.message), "bad")
    $("#start").disabled = false
  }
  setTimeout(() => { $("#start").disabled = false }, 1000)
}

$("#start").addEventListener("click", start)
$("#refresh").addEventListener("click", loadAccounts)
loadAccounts()
</script>
</body>
</html>`

/**
 * @param {{
 *   login: import("../login/manager.mjs").LoginManager,
 *   pool: import("../pool/index.mjs").Pool,
 *   logger?: any,
 *   enabled?: boolean,
 * }} deps
 * @returns {(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => Promise<boolean>}
 */
export function createDevLogin({ login, pool, logger, enabled = true }) {
  return async function handle(req, res) {
    let url
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1")
    } catch {
      return false
    }
    const path = url.pathname
    if (!path.startsWith("/login")) return false
    if (!enabled) return false
    if (!isLoopback(req.socket.remoteAddress)) {
      sendJson(res, 403, { error: { message: "登录页仅限本机访问", code: "loopback_only" } })
      return true
    }

    const method = req.method ?? "GET"
    const html = (body) => {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-length": Buffer.byteLength(body),
        "cache-control": "no-store",
        "x-frame-options": "DENY",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
      })
      res.end(body)
    }

    if (path === "/login" || path === "/login/") {
      if (method !== "GET") {
        sendJson(res, 405, { error: { message: "仅支持 GET", code: "method_not_allowed" } })
        return true
      }
      html(PAGE)
      return true
    }

    if (path === "/login/accounts" && method === "GET") {
      sendJson(res, 200, { version: `v${(pool?.status?.().version ?? "0.1.0")}`, accounts: pool.list() })
      return true
    }

    if (path === "/login/start") {
      if (method !== "POST") {
        sendJson(res, 405, { error: { message: "仅支持 POST", code: "method_not_allowed" } })
        return true
      }
      try {
        const body = await readJsonBody(req, { limit: 16_384 })
        const out = await login.start({ realm: body?.realm, enterprise: Boolean(body?.enterprise) })
        sendJson(res, 200, out)
      } catch (err) {
        const status = Number(err?.status) || 502
        if (status >= 500) logger?.error("登录发起失败", { error: err?.message })
        sendJson(res, status, { error: { message: err?.message ?? "登录发起失败", code: err?.code ?? "login_error" } })
      }
      return true
    }

    const m = path.match(/^\/login\/([^/]+)$/)
    if (m) {
      if (method !== "GET") {
        sendJson(res, 405, { error: { message: "仅支持 GET", code: "method_not_allowed" } })
        return true
      }
      const s = login.get(decodeURIComponent(m[1]))
      if (!s) {
        sendJson(res, 404, { error: { message: "登录会话不存在或已过期", code: "login_not_found" } })
        return true
      }
      sendJson(res, 200, s)
      return true
    }

    sendJson(res, 404, { error: { message: `未知登录路径：${method} ${path}`, code: "not_found" } })
    return true
  }
}
