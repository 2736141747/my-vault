# My Vault · 个人资料库 & 实时传话筒

一个部署在 **GitHub Pages** 上、以仓库 [`data/vault.json`](./data/vault.json) 作为数据存储的个人综合资料库网页应用，内置 **实时传话筒（Live Socket）** 与 WebSocket 协议调试台。

- **在线访问地址**：https://2736141747.github.io/my-vault/
- **技术栈**：纯原生 HTML5 / CSS3 / ES Modules（零构建依赖，推送即发布）

## 功能特性

- **三类资料统一管理**：支持 Markdown 笔记文档、网址书签、以及自定义键值对的结构化条目（支持一键复制字段值）。
- **实时传话筒 · Live Socket**：
  - **云端公共中继（默认，跨设备即开即用）**：基于加密 WebSocket（MQTT over WSS，内置 EMQX / HiveMQ 自动切换），消息按房间口令进行浏览器端 AES-GCM 端到端加密；支持一键复制房间邀请链接，发给好友打开即自动入房互通。
  - **自建 WebSocket 服务**：可切换连接自己部署的 `wss://` 或本地 `ws://` 房间中继服务，支持在线端数、心跳测速与原始报文调试视图。
  - **本机多标签模式**：基于 `BroadcastChannel`，适合同一浏览器内快速测试。
  - **与资料库打通**：收到的文字、网址或代码可**一键存入 My Vault 资料库**；资料库条目也可一键发送到实时传话筒。
- **自带零依赖 WebSocket 服务端**：仓库 [`server/`](./server/README.md) 提供了纯 Node.js（无需 `npm install`）房间中继脚本 [`server/relay.mjs`](./server/relay.mjs) 及 Cloudflare Workers 模板 [`server/cloudflare-worker.js`](./server/cloudflare-worker.js)。
- **网页内同步到 GitHub & 导入导出**：可选配置 Fine-grained Personal Access Token 直接提交回 `data/vault.json`，或使用本地暂存与 JSON / CSV 备份导入导出。

## 开启网页内同步到 GitHub

1. 打开网页后点击左下角的 **GitHub 设置**。
2. 前往 [GitHub Fine-grained Personal Access Tokens](https://github.com/settings/personal-access-tokens/new) 创建一个 Token：
   - **Repository access**：选择 `Only select repositories` → 仅勾选 `2736141747/my-vault`
   - **Repository permissions**：将 `Contents` 设为 `Read and write`
3. 将生成的 Token 填入网页设置中并点击 **验证并保存**（Token 仅保存在你当前浏览器中，绝不会提交到仓库）。

> **安全提示**：本仓库为公开仓库（Public），`data/vault.json` 中的资料内容对互联网公开可见，请勿在资料条目中存放密码、密钥或个人隐私敏感信息。
