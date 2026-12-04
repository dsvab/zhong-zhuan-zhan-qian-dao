# 中转站签到 (zhong-zhuan-zhan-qian-dao)

Relay-station daily check-in board: a TypeScript Space (React client +
server actions + Drizzle/SQLite) that tracks daily check-ins across
multiple AI API relay stations, per-account invite links, balance
refreshes, and a VSLLM Gmail temp-mail panel for registering new
accounts with verification codes.

> 公开源码版本：仓库里**不含任何真实凭证或个人数据**。原站点的账号、
> 余额、邀请链接、邮箱地址和临时邮箱密钥都已替换为占位符 / 空示例
> 数据。自己部署使用时，在界面里添加自己的站点和账号。

## 功能

- 签到板：站点、账号、今日是否已签、下次签到时间（每日 00:00
  重置，定时刷新 00:05 Asia/Shanghai）、签到历史。
- 支持的站点类型：freegg.app（登录即签到，$20/天）、
  AgentRouter（退出重登或点按钮签到，$25/天，日志核对）、
  慧慧云 api.huihuiyun.top（Sub2API，按钮签到）。
- 每个账号一个邀请链接，显示为按钮，点一下复制到剪贴板；
  每个账号有余额刷新按钮。
- 临时邮箱（VSLLM Gmail temp-mail API）：
  - 原生接口 `https://vsllm.cc/api/tempmail/v1`：
    `GET /switch?type=plus|dot|gmail`、`GET /latest?wait=60&since=0`
    （返回自动识别的验证码 `code` 和验证链接 `link`）、
    `GET /messages`、`GET /messages/{id}`、`GET /mailbox`、
    `GET /history`、`GET /reuse?email=...`、`GET /account`。
  - 兼容 mail.tm 格式：`.../mailtm/<API_KEY>`（`/domains`、
    `POST /accounts`、`POST /token`、`GET /me`、`GET /messages`、
    `GET /messages/{id}`）。
  - 兼容 Guerrilla Mail 格式：`.../guerrilla/<API_KEY>/ajax.php`
    （`get_email_address`、`check_email`、`fetch_email` 等，
    用 `sid_token` 沿用当前邮箱）。
  - 切换邮箱会作废旧邮箱；等邮件请用 `latest` 的 `wait` 参数，
    不要每秒轮询；`rate_limited` 按 `retry_after` 等待。

## 配置

```bash
# 临时邮箱密钥（不要写进仓库）
export VSLLM_TEMPMail_API_KEY="YOUR_API_KEY"
```

密钥在 VSLLM 网站「临时邮箱」页面生成，重置后旧密钥立即失效。
服务端只返回脱敏后的密钥形式（`tm-…••••`），客户端看不到完整密钥。

其他数据（站点、账号、余额、邀请链接）全部在界面里添加，
不写在代码里。

## 目录结构

```
client/                 React 前端（App.tsx、Widget.tsx）
server/src/actions.ts   服务端 actions：签到板、邀请链接、余额刷新、临时邮箱
server/src/schema.ts    Drizzle schema
drizzle/                SQL 迁移（0001–0005）
space.json              Space 元数据（slug、定时刷新、widget）
```

## 运行

这是 Muse 平台 TypeScript Space 的源码，需要 Muse 的 Space
运行时才能直接作为 Space 运行（`space.json`、`@hatch/space-sdk`
及 `client/dist` 构建产物由该运行时管理）。本仓库提供源码供
参考和二次开发；按自己平台的部署方式调整构建与运行即可。

```bash
bun install
bun run typecheck
bun run build
```

## 隐私说明

- 仓库中没有真实的 API 密钥、邮箱、密码、余额、邀请码或账号 ID。
- `app.db`（运行期数据库）和构建产物（`dist/`、`node_modules/`）
  不在仓库中。
- 注册新账号时输入的密码只保存在你自己的运行期数据库里，
  不要把它提交到任何公开仓库。
