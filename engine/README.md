# engine — Node 引擎（L3 数据面）

状态：M1 骨架已落地（2026-12-06）。已可用：进程启动、内部契约（status/accounts/reload）、凭据加密存储、选号纯函数。未接线：协议端点（usage/checkin/login/models）与 `/v1` 网关。

## 命令

```powershell
cd engine
npm install                 # 首次（Bun 仅测试用，~120 MB）

npm run test:unit           # 引擎单测（node:test），当前 43/43
npm run test:protocol       # 上游协议回归（bun test），当前 405/405（31 文件）
npm test                     # 两者串行

npm start                   # 需环境变量（见下）
```

## 启动环境变量（最小集）

```powershell
$env:TRAE_ENGINE_TOKEN = "dev-token-0123456789"     # 控制面调用凭据，≥ 8 字符
$env:TRAE_CRED_KEY     = "<32 字节 base64>"          # AES-256-GCM 主密钥；丢失即账号凭据不可解（B14）
$env:TRAE_DATA_DIR     = "$PWD\..\data"              # 默认 ~/.trae-manager/data
npm start                                            # 监听 127.0.0.1:8788
```

生成主密钥：

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

完整变量表见 `Trae-Manager-实现文档.md` §8.3 与 `src/config.mjs`。

## 目录

| 路径 | 说明 |
|---|---|
| `src/main.mjs` | 进程入口、优雅停机 |
| `src/config.mjs` | 环境变量校验（失败即退出 2） |
| `src/http/internal.mjs` | `/internal/*` 路由 + Bearer 校验 |
| `src/pool/` | 选号、冷却、会话粘性、池门面（纯函数优先） |
| `src/credentials/` | AES-256-GCM、文件锁 + 原子替换 |
| `src/protocol/` | vendor 自 `packages/trae` v0.2.65，**只读**；规则见该目录 README |
| `scripts/loopback.mjs` | 断网守卫依赖（vendor） |
| `test/` | 引擎自身的 node:test 用例 |

## 约定（硬性）

- `src/protocol/` 正文不得修改；新增逻辑放 `pool/` `credentials/` `http/`（实现文档 §11.3）。
- 任何日志不得出现 token / refresh / 私钥；`src/obs/logger.mjs` 统一脱敏。
- 对外视图（`/internal/accounts`）不得含 `access` / `refresh` / `devicePrivateKey`。
