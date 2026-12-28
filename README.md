# My Vault · 个人资料库

一个部署在 **GitHub Pages** 上、以仓库 [`data/vault.json`](./data/vault.json) 作为数据存储的个人综合资料库网页应用。

- **在线访问地址**：https://2736141747.github.io/my-vault/
- **技术栈**：纯原生 HTML5 / CSS3 / ES Modules（零构建依赖，推送即发布）

## 功能特性

- **三类资料统一管理**：支持 Markdown 笔记文档、网址书签、以及自定义键值对的结构化条目（支持一键复制字段值）。
- **即时检索与组织**：支持全文搜索（标题、正文、网址、标签、结构化字段）、按类型筛选、按标签筛选、置顶收藏、排序及卡片/列表双视图切换。
- **网页内直接保存到 GitHub**：在页面左下角配置仅授权本仓库的 Fine-grained Personal Access Token 后，每次新增、编辑、置顶、删除都会自动提交更新到 `data/vault.json`。
- **本地暂存与导入导出**：未配置 Token 时修改会暂存在浏览器本地，并支持随时导出 JSON / CSV 备份或导入合并数据。
- **浅色 / 深色主题与移动端适配**：默认跟随系统主题并支持手动切换。

## 开启网页内同步到 GitHub

1. 打开网页后点击左下角的 **GitHub 设置**。
2. 前往 [GitHub Fine-grained Personal Access Tokens](https://github.com/settings/personal-access-tokens/new) 创建一个 Token：
   - **Repository access**：选择 `Only select repositories` → 仅勾选 `2736141747/my-vault`
   - **Repository permissions**：将 `Contents` 设为 `Read and write`
3. 将生成的 Token 填入网页设置中并点击 **验证并保存**（Token 仅保存在你当前浏览器中，绝不会提交到仓库）。

> **安全提示**：本仓库为公开仓库（Public），`data/vault.json` 中的资料内容对互联网公开可见，请勿在资料条目中存放密码、密钥或个人隐私敏感信息。
