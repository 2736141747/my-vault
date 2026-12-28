# My Vault · WebSocket 实时传话筒中继服务

My Vault 网页端内置了「实时传话筒（Live Socket）」功能，支持以下两种连接方式：

1. **零服务器模式（本机多标签页体验）**：直接在网页内选择「本机演示通道」，即可在同一浏览器的多个标签页之间毫秒级互传消息，无需启动任何后端。
2. **跨设备实时互联模式（WebSocket `wss://`）**：运行或部署本目录下的中继服务，然后在网页里填入对应的 `wss://` 地址和相同的房间口令，即可在手机和电脑之间实时互传文字、链接与代码片段。

---

## 方式一：本地或自有服务器运行（Node.js 零依赖）

无需 `npm install`，只要机器装有 Node.js 18+：

```bash
node server/relay.mjs
```

默认监听 `ws://0.0.0.0:8787`，可通过环境变量修改端口：

```bash
PORT=9000 node server/relay.mjs
```

- 健康检查：`GET http://localhost:8787/health`
- WebSocket 地址：`ws://localhost:8787/?room=你的房间号&name=你的昵称`
- 部署到线上（如 Cloud Run、Fly.io、Render 或 Nginx 反向代理开启 HTTPS）后，将协议改为 `wss://你的域名` 即可直接从 GitHub Pages 网页连接。

---

## 方式二：部署到 Cloudflare Workers（自带免费 `wss://`）

本目录提供了 [`cloudflare-worker.js`](./cloudflare-worker.js)（基于 Durable Objects 按房间路由），配置好 `wrangler.toml` 后运行 `npx wrangler deploy` 即可获得自带 HTTPS/WSS 证书的公网地址。

示例 `wrangler.toml`：

```toml
name = "my-vault-relay"
main = "cloudflare-worker.js"
compatibility_date = "2026-01-01"

[[durable_objects.bindings]]
name = "RELAY_ROOM"
class_name = "RelayRoom"

[[migrations]]
tag = "v1"
new_sqlite_classes = ["RelayRoom"]
```
