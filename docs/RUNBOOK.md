# RUNBOOK — 运行手册

> 最后更新：2026-12-06T15:02:00+08:00
> 对应提交：5ba4547ba0a1fdb356ee1fd59808c89fee93d989（模型/用量接线）
> **注意**：当前为骨架阶段，第 3–6 节尚无命令可执行（标注【待 M1】）。

## 1. 环境要求

| 组件 | 要求 |
|---|---|
| Node | ≥ 20 LTS（需 `fetch`、`AbortSignal`、`node:crypto` P-256） |
| Python | ≥ 3.11（控制面） |
| SQLite | ≥ 3.35（`RETURNING` + JSON1） |
| 内存 | ≥ 1 GB；100 账号建议 2 GB |
| 网络 | 可访问 Trae 域名；企业部署需放行 `console.enterprise.*` |

当前开发机（Windows）：git 2.56.0、OpenSSH 9.5p2、gh 2.103.3。

## 2. 仓库操作（当前可用）

```powershell
git clone git@github.com:tq4meishijia/trae-manager.git
cd trae-manager
git status
git log --oneline -5
```

推送前自检：工作区干净；提交信息符合 `<scope>: <summary>`；文档已按《纪律》§4 同步。

**仓库可见性**（当前 `public`，见 D-005）

```powershell
gh repo view tq4meishijia/trae-manager --json visibility          # 查询
gh repo edit --visibility public  --accept-visibility-change-consequences   # 转公开
gh repo edit --visibility private --accept-visibility-change-consequences   # 回退私有
```

公开仓库的提交前审计：`git status` 与 `git diff --cached --stat` 复核，确认不含 `data/`、`creds/`、`.env`、`*.pem`、`*.key`；误提交凭据需立即轮换（历史不可撤销）。

## 3. 启动（引擎可用；控制面待 M1 之后）

| 组件 | 命令 | 前置 |
|---|---|---|
| 引擎 | `cd engine; npm install; npm start` | `TRAE_ENGINE_TOKEN`（≥8 字符）、`TRAE_CRED_KEY`（32 字节 base64 或 64 位 hex）、`TRAE_DATA_DIR` |
| 控制面 | `uvicorn server.main:app --host 127.0.0.1 --port 7864` | **未实现**：`TM_ENGINE_URL`、`TM_ENGINE_TOKEN` |
| 前端开发 | `npm run dev --prefix web`（:3000，rewrites → :7864） | **未实现** |

最小启动（PowerShell）：

```powershell
cd engine
$env:TRAE_ENGINE_TOKEN = "dev-token-0123456789"
$env:TRAE_CRED_KEY     = (node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")
$env:TRAE_DATA_DIR     = "$PWD\..\data"
$env:TRAE_ENGINE_PORT   = "8788"
npm start
```

自检：`Invoke-RestMethod http://127.0.0.1:8788/healthz` → `{ok:true}`；`/internal/status` 需 `Authorization: Bearer <token>`。

### 3.1 本地实例（2026-12-06 已拉起）

当前实例：`http://127.0.0.1:8788`，数据目录为仓库内 `data/`（已被 `.gitignore` 排除），日志 `data/engine.out.log` / `data/engine.err.log`，PID 记录在 `data/engine.pid`。

| 项 | 位置 / 值 |
|---|---|
| 引擎 token（调用 `/internal/*`） | `data/engine.token`（40 位 hex，仅本机使用，勿入库） |
| 主密钥（32 字节 base64） | `data/cred.key`（丢失则既有凭据不可解，禁止重新生成） |
| 账号凭据密文 | `data/creds/<accountId>.json` |
| 登录页 | `http://127.0.0.1:8788/login`（仅回环；`TRAE_DEV_LOGIN=0` 可关闭） |

启动 / 停止：

```powershell
$root = "C:\Users\Administrator\Desktop\myshit\Trae-manager"
$data = Join-Path $root "data"
$env:TRAE_ENGINE_TOKEN = (Get-Content (Join-Path $data "engine.token") -Raw).Trim()
$env:TRAE_CRED_KEY_FILE = Join-Path $data "cred.key"
$env:TRAE_DATA_DIR = $data
$env:TRAE_ENGINE_PORT = "8788"
cd (Join-Path $root "engine"); npm start

# 停止当前实例
Stop-Process -Id (Get-Content (Join-Path $data "engine.pid") -Raw).Trim()
```

**长期实例的 node**：用本机独立的 node 运行时启动（当前 `C:\Users\Administrator\.workbuddy\binaries\node\versions\22.23.4-6\node.exe`）。不要用工具沙箱会话里的 `node` 拉起长期进程——会话清理时该进程可能被一并回收（2026-12-06 实测：健康运行数分钟后无声退出，日志无报错）。

### 3.2 交互式登录（T-006 / D-009）

1. 浏览器打开 `http://127.0.0.1:8788/login`，选择站点（Trae CN / Trae Global），需要时勾选"企业席位"。
2. 点击「开始登录」：引擎生成授权 URL 并打开新窗口；授权回调由引擎进程内的临时 HTTP 服务接收（`127.0.0.1:<随机端口>/authorize`）。
3. 浏览器完成授权后，页面每 2 s 轮询，最长 10 min；成功后账号加密写入 `data/creds/` 并出现在"已纳管账号"。
4. 终态（成功/失败/超时）保留 15 min；超时后重新发起即可。

API 形态（与开发页同一契约）：

```powershell
$tok = (Get-Content "$data\engine.token" -Raw).Trim()
Invoke-RestMethod http://127.0.0.1:8788/internal/login/start -Method Post `
  -Headers @{ Authorization = "Bearer $tok" } -ContentType "application/json" `
  -Body '{"realm":"trae-cn","enterprise":false}'
Invoke-RestMethod http://127.0.0.1:8788/internal/login/<sid> -Headers @{ Authorization = "Bearer $tok" }
```

**注意**：登录页只监听本机、不校验引擎 token（M1 临时入口）；不要把 8788 端口暴露到非回环地址（`TRAE_ALLOW_REMOTE=1` 仅限显式授权场景）。

### 3.3 账号数据与用量（内部 API）

```powershell
$tok = (Get-Content "C:\Users\Administrator\Desktop\myshit\Trae-manager\data\engine.token" -Raw).Trim()
$h = @{ Authorization = "Bearer $tok" }

Invoke-RestMethod http://127.0.0.1:8788/internal/accounts -Headers $h                 # 账号视图（plan/credits/models）
Invoke-RestMethod http://127.0.0.1:8788/internal/models -Headers $h                   # 池级模型并集（真实账号 88 个）
Invoke-RestMethod http://127.0.0.1:8788/internal/accounts/<id>/models -Headers $h     # 单账号模型清单
Invoke-RestMethod http://127.0.0.1:8788/internal/accounts/<id>/usage -Headers $h      # 用量（CN credits）
Invoke-RestMethod http://127.0.0.1:8788/internal/accounts/<id>/checkin -Method Post -Headers $h  # 每日签到
```

语义：`usage` 返回协议层的展示对象（`plan/windows/signIn`），失败返回 502 且账号视图保留上一次已知值（不写 0）；`models` 失败时逐账号记录错误，全部失败才 502。

**凭据类型**：落盘记录必须是 `auth.type="oauth"`（D-010）。若端点报 `bad_auth` 或"账号凭据不是可用的 oauth 记录"，说明库里是旧格式：按 D-010 迁移或重新登录；不要直接改密文文件。

主密钥丢失时**禁止**重新生成（会让既有账号凭据全部不可解，B14）；先找备份，再考虑重新登录全部账号。

环境变量全表见 `Trae-Manager-实现文档.md` §8.3 与 `engine/src/config.mjs`；默认端口 7864 / 8788。

## 4. 构建

```powershell
cd engine
npm run check                        # node --check 入口与配置
```

前端静态导出（未实现）：

```powershell
npm run build --prefix web           # 静态导出到 web/out/
```

## 5. 测试

```powershell
cd engine
npm run test:unit                    # 引擎单测（node:test）；当前 61/61
npm run test:protocol                # 协议回归（bun test）；当前 405/405，31 文件
npm test                             # 两者串行
```

协议测试首行必须 `import "./nonet.mjs"`（断网守卫），否则测试可能触达真实 Trae。Bun 仅作为 `engine` 的 devDependency，交付物不含 Bun。

## 6. 部署【待 M5】

四形态：Docker Compose（推荐）/ systemd / Windows 安装包 / 绿色单文件，见实现文档 §8.4；升级与回滚顺序见 §8.5。

## 7. 回滚

**代码**

```powershell
git revert <sha>                     # 保留历史的回退（推荐）
git reset --hard <last-good-sha>     # 仅限本地未推送时
```

禁止强推 `main`。

**数据**

1. 停止控制面（引擎保活，避免中断在途请求）→ 2. 恢复 `data/` 备份（SQLite + `creds/`）→ 3. 回退代码 → 4. 启动（迁移版本高于代码时**拒绝启动并提示**）。

## 8. 常见故障

| 现象 | 原因 | 处置 |
|---|---|---|
| `Permission denied (publickey)` | SSH key 未加载或未被 GitHub 认领 | `ssh -T git@github.com` 验证；检查 `~/.ssh/config` 的 `IdentityFile` |
| 中文文件名显示为 `\uXXXX` | git 默认 `core.quotepath=true` | `git config --global core.quotepath false` |
| `push` 被拒（non-fast-forward） | 远端有新提交 | `git pull --rebase` 后重推；禁止 `push --force` |
| 首次握手校验失败（`schemaVersion` 不匹配） | 面板与引擎版本不一致 | 升级到同一版本；B21 |
| 启动即退出，提示主密钥缺失 | `TRAE_CRED_KEY` / `TRAE_CRED_KEY_FILE` 未配置 | 配置主密钥并备份；**禁止**静默重建（B14） |
| 连续 401 | refresh 被其他进程消费 | 引擎单飞 + `SETTLE_MS` 重读存储（B8）；确认无第三个进程共用凭据 |
| `/login` 返回 403 `loopback_only` | 通过非回环地址访问开发登录页 | 改用 `http://127.0.0.1:8788/login`；开发页不对外提供服务 |
| 登录一直 `pending` 到 `expired` | 浏览器未完成授权，或回调端口被防火墙拦截 | 重开授权链接；确认本机防火墙允许 node 监听回环随机端口 |
| 登录 `failed` 且含"账号落盘失败" | 主密钥与既有 `data/creds/` 不匹配或磁盘不可写 | 核对 `TRAE_CRED_KEY` / `cred.key` 来源；修好密钥再重试，**不要**删 `creds/` |
| `/internal/models` 全部账号 502 | 网络不可达、登录失效或模型清单接口变更 | 看 `data/engine.err.log`；先 `GET /internal/accounts/<id>` 确认 `status`；必要时重新登录 |
| `bad_auth` / "账号凭据不是可用的 oauth 记录" | 旧版登录把 `type:"success"` 落盘（D-010） | 迁移为 `oauth` 或重新登录；改前先备份 `data/creds/` |
