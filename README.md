# Trae Manager

**本地/内网部署的 Trae 账号管理与 OpenAI 兼容网关**：把若干经过明确授权的 Trae 账号组织成池，向内网客户端提供统一的 `/v1/chat/completions`，并提供账号、额度、密钥与审计的可视化管理。

> 当前状态：**M1 引擎骨架（进行中）**——引擎可启动、凭据加密存储、协议层 vendor 回归全绿；控制面与前端待实现。详见 [`docs/STATUS.md`](docs/STATUS.md)。

## 定位

| 维度 | 内容 |
|---|---|
| 形态 | 双运行时：Next.js（静态导出）+ FastAPI 控制面 + Node 引擎 |
| 部署 | 本地 / 内网；默认仅监听 `127.0.0.1` |
| 接口 | OpenAI 兼容 `/v1`（chat completions、models） |
| 上游 | `magpie-community/plugins@packages/trae` v0.2.65（协议层基线） |
| 控制面范式 | `ithtelab/workbuddy-manager` v2.12.3 |

架构与模块边界见 [`Trae-Manager-实现文档.md`](Trae-Manager-实现文档.md) §2。

## 使用边界（硬约束）

- 仅管理**本人或已获得明确书面授权**的账号；
- 默认仅监听 `127.0.0.1`，对外开放需显式配置并二次确认；
- **不提供**批量注册、接码、账号交易、对外转售，**不实现**任何绕过平台风控的能力；
- 不修改官方客户端文件（本机凭据读取默认关闭）；
- 本项目不隶属于 Trae / 字节跳动，使用风险由部署者承担。

## 目录结构

```
.
├── engine/        【E】Node 20+ 引擎：协议 vendor、凭据、选号、内部契约（M1 骨架可用）
│   ├── src/protocol/   vendor 自 packages/trae v0.2.65（只读，31 测试文件）
│   └── test/           引擎自有 node:test 用例
├── server/        【C】Python 3.11+ 控制面：面板 API、鉴权、审计、任务（待实现）
├── web/           【W】Next.js 15 展示层，静态导出（待实现）
├── deploy/        部署形态：docker / systemd / windows（待实现）
├── docs/          项目文档基线（PROJECT/STATUS/DECISIONS/RUNBOOK/VERIFICATION/TASKS/handoff/upstream-sync）
├── Trae-Manager-实现文档.md        目标实现与验收方案
└── GLOBAL-DEVELOPMENT-DISCIPLINE.md 开发纪律（硬性条款）
```

## 文档

| 文件 | 用途 |
|---|---|
| [docs/PROJECT.md](docs/PROJECT.md) | 目标、非目标、使用方、约束、成功标准、架构 |
| [docs/STATUS.md](docs/STATUS.md) | 当前阶段、已完成、阻塞、下一步 |
| [docs/DECISIONS.md](docs/DECISIONS.md) | 决策记录（编号、背景、结论、复审条件） |
| [docs/RUNBOOK.md](docs/RUNBOOK.md) | 环境、启动、构建、测试、部署、回滚、故障 |
| [docs/VERIFICATION.md](docs/VERIFICATION.md) | 验证项、命令、实际结果 |
| [docs/TASKS.md](docs/TASKS.md) | 任务清单与验收标准 |
| [docs/handoff/](docs/handoff/INDEX.md) | 操作交接日志 |

## 开发

```powershell
cd engine
npm install          # 首次；Bun 仅测试用
npm test             # 单测 43 + 协议回归 405
npm start            # 需 TRAE_ENGINE_TOKEN / TRAE_CRED_KEY（见 engine/README.md）
```

开发约定见 [`AGENTS.md`](AGENTS.md) 与 [`GLOBAL-DEVELOPMENT-DISCIPLINE.md`](GLOBAL-DEVELOPMENT-DISCIPLINE.md)；提交信息格式 `<scope>: <summary>`，scope ∈ `engine|server|web|deploy|docs`。

协议层为 vendor 只读区（`engine/src/protocol/`），升级流程见 [`docs/upstream-sync.md`](docs/upstream-sync.md)；任何新增逻辑放 `pool/`、`credentials/`、`http/`。
</content>
