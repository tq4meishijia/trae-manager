# VERIFICATION — 验证记录

> 最后更新：2026-12-06T15:00:00+08:00
> 对应提交：5ba4547ba0a1fdb356ee1fd59808c89fee93d989（模型/用量接线）
> 约定：只记录**实际执行**过的命令；未执行写「未执行」并注明风险。

| 时间（+08:00） | 验证项 | 命令 / 操作 | 预期 | 实际 | 结论 | 环境 |
|---|---|---|---|---|---|---|
| 2026-12-06T11:30 | GitHub SSH 认证 | `ssh -T git@github.com` | 返回 `Hi <account>!` | `Hi tq4meishijia! You've successfully authenticated, but GitHub does not provide shell access.` | 通过 | Windows 本机 |
| 2026-12-06T11:30 | gh 登录态与权限 | `gh auth status` | 已登录且含 `repo` scope | account `tq4meishijia`；scopes `gist, read:org, repo, user, workflow` | 通过 | Windows 本机 |
| 2026-12-06T11:31 | 目标仓库是否已存在 | `GET https://api.github.com/repos/tq4meishijia/trae-manager` | 404 | 404 | 通过（可新建） | Windows 本机 |
| 2026-12-06T11:34 | 项目目录基线 | `Get-ChildItem -Force` | 仅两份文档、无 `.git` | 2 个文件，`Test-Path .git = False` | 通过 | Windows 本机 |
| 2026-12-06T11:37 | 提交签名可用性诊断 | `git config --get commit.gpgsign`；`gpg --list-secret-keys` | 判定 GPG 是否可用 | 全局 `true`、`user.signingkey 368B74B2F58F73B1`、`gpg.program gpg`；`gpg` 命令不存在（未安装） | 通过（定位阻塞原因） | Windows 本机 |
| 2026-12-06T11:37 | 仓库初始化 | `git init -b main` | 退出码 0，分支 `main` | `Initialized empty Git repository in .../Trae-manager/.git/`；退出码 0 | 通过 | Windows 本机 |
| 2026-12-06T11:39 | 创建 GitHub 私有仓库 | `gh repo create tq4meishijia/trae-manager --private --description ...` | 返回仓库 URL，`visibility=PRIVATE` | `https://github.com/tq4meishijia/trae-manager`；`{"name":"trae-manager","visibility":"PRIVATE"}` | 通过 | Windows 本机 |
| 2026-12-06T11:40 | 首次提交 | `git config --local commit.gpgsign false`；`git commit -m "docs: 初始化仓库文档基线与目录骨架"` | 生成根提交，且不被 GPG 阻塞 | root-commit `b9af44c`，16 files changed，1789 insertions(+) | 通过 | Windows 本机 |
| 2026-12-06T11:40 | 远端推送 | `git remote add origin`（SSH）+ `git push -u origin main` | 远端 `main` = 本地 HEAD | `* [new branch] main -> main`；`git ls-remote origin` 返回 `b9af44ce50ec22cc1472b372e2f62db33bc037e2 refs/heads/main` | 通过 | Windows 本机 |
| 2026-12-06T11:42 | 文档同步提交与推送 | `git commit -m "docs: 回填提交哈希与 handoff 记录"`；`git push` | 远端 `main` 前进，工作区干净 | `8c864e3`（9 files changed，+168/−15）；推送 `b9af44c..8c864e3 main -> main`；`git status -sb` 显示 `## main...origin/main` 无待提交项 | 通过 | Windows 本机 |
| 2026-12-06T11:45 | 仓库可见性改为 public | `gh repo edit tq4meishijia/trae-manager --visibility public --accept-visibility-change-consequences` | `visibility=PUBLIC` | 命令退出码 0；`gh repo view --json name,visibility,url,defaultBranchRef` 返回 `{"name":"trae-manager","url":"https://github.com/tq4meishijia/trae-manager","visibility":"PUBLIC","defaultBranchRef":{"name":"main"}}` | 通过 | Windows 本机 |
| 2026-12-06T13:55 | vendor 正文完整性（去头比对） | PowerShell：读原始字节 → 去本地文件头 → SHA-256，与上游原件比较（`index.mjs` `fake.mjs` `nonet.mjs` `scripts/loopback.mjs`） | 4 个文件正文哈希与上游一致 | 4 个文件均 `match=True`（`index.mjs` 原始 285,723 字节） | 通过 | Windows 本机 |
| 2026-12-06T14:00 | 安装测试依赖 | `cd engine; npm install` | 安装 Bun devDependency，运行时无新增依赖 | `added 2 packages in 15s`；`node_modules/bun/bin/bun.exe` 存在；Bun 1.4.5 | 通过 | Windows 本机 |
| 2026-12-06T14:10 | 引擎单测 | `cd engine; node --test "test/*.test.mjs"` | 0 fail | `tests 43 / pass 43 / fail 0`（config / crypto / store / selector / internal 五组） | 通过 | Windows 本机 |
| 2026-12-06T14:15 | 协议回归（上游 31 文件） | `cd engine; npx bun test src/protocol` | 0 fail | `405 pass / 0 fail / 2792 expect() calls`，31 files，12.62 s | 通过 | Windows 本机 |
| 2026-12-06T14:16 | 源码语法检查 | `node --check` 遍历 `engine/src`（排除 vendor） | 全部通过 | 无输出，全部退出码 0 | 通过 | Windows 本机 |
| 2026-12-06T14:17 | 引擎冒烟：启动 + 鉴权 | `node src/main.mjs`（端口 18788）→ `GET /healthz`、`GET /internal/status`（带/不带 Bearer） | healthz 200；status 200 且形状正确；无凭据 401 | `healthz=True`；`status realm=trae-cn accounts=0 version=0.1.0 firstTokenP95Ms=null`；`unauth=401` | 通过 | Windows 本机 |
| 2026-12-06T14:18 | 启动失败路径（B14） | 缺 `TRAE_CRED_KEY` / token 过短时 `node src/main.mjs` | 明确报错，退出码 2，不静默启动 | `配置错误：未配置主密钥（来源：TRAE_CRED_KEY）（字段：TRAE_CRED_KEY）`→ exit 2；`配置错误：TRAE_ENGINE_TOKEN 至少 8 个字符`→ exit 2 | 通过 | Windows 本机 |
| 2026-12-06T14:19 | vendor 正文与上游 git blob 比对 | `git show HEAD:packages/trae/index.mjs` 等 4 文件 → 与本仓库提交后 blob 去头逐字节比较 | 4 文件正文一致 | `index/fake/nonet/loopback` 均 `match=True`（头部字节 543/543/543/185） | 通过 | Windows 本机 |
| 2026-12-06T14:40 | 登录单测（会话/TTL/落盘） | `cd engine; node --test "test/login.test.mjs"` | 8/8 通过，且进程自然退出 | `tests 8 / pass 8 / fail 0`，141 ms；修复了计时器 `unref` 导致的 4 个 `cancelledByParent` | 通过 | Windows 本机 |
| 2026-12-06T14:41 | 登录 HTTP 用例 | `node --test "test/login-http.test.mjs"` | 6/6 通过；`engine.stop()` 正常返回 | 6/6；发现并修复 `stop()` 对注入的假 login 调用 `close()` 抛 TypeError 导致测试挂起（改为 `close?.()`） | 通过 | Windows 本机 |
| 2026-12-06T14:44 | 引擎全量测试 | `cd engine; npm test` | 单测 56/56 + 协议 405/405 | `tests 56 / pass 56 / fail 0 / cancelled 0`；`405 pass / 0 fail / 2792 expect() calls / 31 files / 9.28 s` | 通过 | Windows 本机 |
| 2026-12-06T14:43 | 本地实例启动（8788） | `Start-Process node src/main.mjs`（`data/` 为新数据目录，`TRAE_ENGINE_PORT=8788`） | 进程存活；healthz 200；status/accounts 带 Bearer 可读；登录页 200 | `pid=1988 alive=True`；`healthz={"ok":true}`；`status realm=trae-cn accounts=0 version=0.1.0`；`accounts={"accounts":[]}`；`/login` 200 且含「开始登录」；无 Bearer `/internal/*` 401 | 通过 | Windows 本机 |
| 2026-12-06T14:43 | 真实协议生成授权 URL（未完成授权） | `POST http://127.0.0.1:8788/login/start`，body `{"realm":"trae-cn","enterprise":false}` | 返回 sid、`trae.cn/authorization?...` URL、`auth_callback_url=http://127.0.0.1:<port>/authorize`；状态 `pending` | `sid=ls_ac71e460e0564490883febbd`；URL 含 `client_id=ono9krqynydwx5` 与本地回调端口 `50072`；`expiresAt` 为发起后 10 min；`GET /login/<sid>` → `pending` | 通过（URL/回调链路） | Windows 本机 |
| 2026-12-06T14:45 | 登录计时器竞态修正 | 在 `finish()` 接受结果时立即清超时计时器，再落盘 | 落盘耗时不会把已完成授权改写成 `expired` | 单测 56/56 复跑通过 | 通过 | Windows 本机 |
| 2026-12-06T14:49 | **真实账号交互式登录（T-002 第 1 步）** | 浏览器打开 `/login`，选 Trae CN，完成授权；`GET /internal/accounts` | 账号入池且凭据加密落盘，页面显示账号 | `acc_3678285702365226`（uid `3678285702365226`，trae-cn，active，expires 1797749341414）；`data/creds/acc_3678285702365226.json` 2,871 B；日志 `账号已保存` + `登录成功` | 通过 | Windows 本机 |
| 2026-12-06T14:51 | 凭据类型缺陷与迁移 | 读库发现 `auth.type="success"`；改为 `oauth` 后重新加密保存（原文件备份 `data/backups/acc_3678285702365226.json.bak`） | 协议层 `fromAuth` 可识别；端点不再 `bad_auth` | 迁移前 `type=success`；迁移后 `type=oauth`；`hasAccess/hasRefresh/hasDeviceKey=true` | 通过（缺陷已修，D-010） | Windows 本机 |
| 2026-12-06T14:52 | **模型清单（T-002 第 2 步）** | `GET /internal/models`（Bearer） | 返回池级并集，账号模型数同步 | `data.count=88`，`accounts=[{id:acc_3678285702365226,count:88}]`；首 `Doubao-Seed-2.1-Turbo`，末 `qwen-3.6-plus` | 通过 | Windows 本机 |
| 2026-12-06T14:53 | **用量读取（T-002 第 4 步）** | `GET /internal/accounts/acc_3678285702365226/usage` | 返回 credits 窗口；视图同步 plan/credits | `plan=Credits`，`limit=2100`，`amount=40.23`，`unit=credits`，`resetsAt=2026-12-31T15:59:59Z`；账号视图 `credits.limit=2100`、`models=88` | 通过 | Windows 本机 |
| 2026-12-06T14:54 | **含工具调用对话·流式（T-002 第 3 步）** | 协议 `hooks.auth.loader` 发起 `/v1/chat/completions`，`stream=true`，一个 `get_weather` 工具 | 200 `text/event-stream`，分片含 `tool_calls` | `STATUS 200 text/event-stream`；`LEN=6313`；`HAS_TOOL_CALLS=true` | 通过 | Windows 本机 |
| 2026-12-06T14:54 | **含工具调用对话·非流式（T-002 第 3 步）** | 同上，`stream=false` | `finish_reason=tool_calls`，参数为合法 JSON，usage 有计数 | `FINISH=tool_calls`；`tool_calls=[{id:call_ebdtup…, type:function, function:{name:get_weather, arguments:{"city":"北京"}}}]`；`usage={prompt_tokens:389, completion_tokens:61, total_tokens:450, credit:0.0428}` | 通过 | Windows 本机 |
| 2026-12-06T14:55 | 引擎全量单测（新增 upstream/端点用例后） | `cd engine; node --test "test/*.test.mjs"` | 0 fail | `tests 61 / pass 61 / fail 0 / cancelled 0` | 通过 | Windows 本机 |

## 未执行项与风险

| 项 | 原因 | 风险 |
|---|---|---|
| 网关 `/v1` 与流式中止 | 尚未实现（T-008） | 中：官方 SDK 直连、`stream=false` 聚合、客户端断开释放均未经过引擎验证；协议层分片已验证 |
| Global / 企业用量与签到 | 当前只有 CN 个人账号（BLK-02 已解除但无其他账号） | 中：美元/席位池/9095/9074 分支未在真实账号上跑过 |
| 控制面 / 前端任何构建与测试 | 尚未实现（M3 起） | 无（未开始） |
| 网关 `/v1` 与流式中止 | 依赖 T-007 接线与 T-008（未实现） | 中：首字延迟与中止释放尚未实测 |
| 签名提交（GPG） | 本机未安装 GPG，仓库级 `commit.gpgsign=false` | 低：提交未签名；安装 GPG 后可按 T-018 恢复 |
