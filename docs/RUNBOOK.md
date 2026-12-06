# RUNBOOK — 运行手册

> 最后更新：2026-12-06T11:46:00+08:00
> 对应提交：b9af44ce50ec22cc1472b372e2f62db33bc037e2（初始基线）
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

## 3. 启动【待 M1】

| 组件 | 命令 | 前置 |
|---|---|---|
| 引擎 | `node engine/src/main.mjs` | `TRAE_ENGINE_TOKEN`、`TRAE_CRED_KEY`、`TRAE_DATA_DIR` |
| 控制面 | `uvicorn server.main:app --host 127.0.0.1 --port 7864` | `TM_ENGINE_URL`、`TM_ENGINE_TOKEN` |
| 前端开发 | `npm run dev --prefix web`（:3000，rewrites → :7864） | Node 依赖已安装 |

环境变量全表见 `Trae-Manager-实现文档.md` §8.3；默认端口 7864 / 8788。

## 4. 构建【待 M1】

```powershell
npm run build --prefix web          # 静态导出到 web/out/
node --check engine/src/main.mjs     # 语法自检（代码落地后）
```

## 5. 测试【待 M1】

```powershell
node --test engine/test/             # 引擎单测（目标覆盖率 ≥ 70%）
pytest server/                       # 控制面（契约 + 单测）
bun test packages/trae               # 协议回归（运行器待 D2 决策，见 TASKS T-013）
```

协议测试首行必须 `import "./nonet.mjs"`（断网守卫），否则测试可能触达真实 Trae。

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
</content>
