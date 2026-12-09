# <img src="./public/brand/logo.png" alt="" width="36" height="36" align="absmiddle"> DeepSeek Harness 插件推荐

**[在线体验](https://dshnav.com/)**

**我用 Codex 和 Antigravity，花了三天把这个插件推荐站从想法做到了上线。** 你可以用它按任务找 DeepSeek Harness 插件，比较运行条件，找到适合自己环境的安装方式。

我会用这个项目做一套 AI 编程实战教程，讲清楚一个网站从需求到上线、再到日常维护的完整过程：怎么和 AI 定首版范围、写设计规范，怎么把数据库、登录和后台拆开交付，以及上线前该测哪些回归用例。比如部署方案这一环，我先让 Codex 拟方案，再请 Antigravity 独立检查：如果发布中途断开连接怎么办？数据库迁移后还能不能退回旧版？最后由我确认是否上线。

![Node.js 24](https://img.shields.io/badge/Node.js-24-417E38) ![Next.js 16](https://img.shields.io/badge/Next.js-16-222222) ![React 19](https://img.shields.io/badge/React-19-087EA4) ![PostgreSQL 16](https://img.shields.io/badge/PostgreSQL-16-416582)

[项目介绍](#项目介绍) · [效果展示](#效果展示) · [快速开始](#快速开始) · [参与贡献](#参与贡献)

## 项目介绍

这是一个面向 DeepSeek Harness 用户的中文插件目录。比如你想让 Harness 检索 Zotero 文献，可以从首页搜“文献”，点开插件看支持哪种运行入口、需要哪个版本的 Zotero、是否要开启本地 API，再按作者文档安装。

| 想做什么 | 从哪里开始 |
| --- | --- |
| 找到能完成某个任务的插件 | 在首页搜插件名、用途或作者，也可以按任务分类浏览。从作者页还能找到同一作者的其他插件。 |
| 在几个候选之间做选择 | 从目录选 2～3 个插件并排对比，逐项看运行入口、安装要求、使用限制和费用，也可以只看差异。 |
| 确认能不能装 | 在详情页看安装前须知和来源。有安装命令时可以直接复制，需要额外配置时可继续查作者文档。 |
| 跟进插件和反馈问题 | 收藏常用插件，查看更新。登录社区后，可以评分、评论，也可以提交插件线索或资料纠错。 |
| 维护目录 | 维护者在独立后台审核候选、编辑条目、处理反馈，并管理目录的发布版本。 |

### 想改成自己的项目或工具推荐站？

这套目录模型适合大多数按用途收录、比较和推荐项目或工具的网站。以开源项目推荐站为例，条目仍然需要名称、作者、用途和来源，可以沿用任务分类、搜索、对比、收藏、评分和后台审核。需要按主题调整的是收录标准和详情字段，比如把插件的“Harness 运行入口”和“安装命令”换成项目的“支持平台”和“部署方式”。

二次开发可以先仿照仓库里的三个样例录入自己的条目，改好分类和对比字段，走一遍“搜索 → 对比 → 查看详情”，再决定要启用哪些社区功能。[样例条目](content/plugins/editorial.json) · [条目类型](src/data/catalog-types.ts) · [对比字段](src/lib/plugin-compare.ts)

## 效果展示

**桌面首页**可以直接搜用途。还没确定插件名时，可以从“资料检索”“写作表达”等任务入口开始。

![桌面首页的搜索框、任务分类与精选插件卡片](https://oss.javaguide.cn/projects/mark-dsh-picks/01-live-homepage-desktop.png)

**插件详情页**以 dsh-context 为例。标题下的“查看安装方式”通往安装区，右侧可以核对仓库、npm 包和作者资料。

![dsh-context 的插件介绍、安装前须知、安装命令与来源信息](https://oss.javaguide.cn/projects/mark-dsh-picks/02-live-plugin-detail-desktop.png)

截图展示的是已运营的目录。公开仓库附带三个历史样例，便于本地体验不同类型的插件。

## 快速开始

### 在本地浏览目录

安装 Node.js 24，在终端运行以下命令。默认从仓库读取样例，浏览目录、查看详情和对比插件都可以直接体验。

```bash
git clone https://github.com/Snailclimb/xg-dsh-picks.git
cd xg-dsh-picks
npm ci
npm run dev
```

打开 <http://127.0.0.1:3213>。可以搜 `dsh-prompt` 看提示词插件的安装命令，搜 `dsh-zotero` 看文献检索的本地服务要求，或搜 `BrowserSkill` 看浏览器工具。样例里的仓库指标以条目记录的采集时间为准。

### 启用社区和管理后台

需要保存社区评分、评论或后台账号时，再连接 PostgreSQL。以下步骤用于**自己的本地开发库**。

1. 在项目根目录将 `.env.example` 复制为 `.env.local`。填写 `DSH_POSTGRES_PASSWORD`，并在 `DATABASE_URL` 中填入对应密码和端口。为 `BETTER_AUTH_SECRET` 和 `ADMIN_AUTH_SECRET` 分别生成独立密钥，可各运行一次 `openssl rand -hex 32`。
2. 启动 Docker，然后在终端运行以下命令，等待数据库就绪、创建表并按提示设置首个后台账号。

   ```bash
   docker compose --env-file .env.local up -d --wait postgres
   npm run db:migrate
   npm run admin:init
   ```

3. 重新启动 `npm run dev`，打开 <http://127.0.0.1:3213/admin/login>。如需体验前台 GitHub 登录，在环境文件中配置自己的 OAuth 应用，并按模板登记回调地址。前台用户与后台人员分别登录。[环境变量模板](.env.example)

### 开发校验

| 命令 | 用途 |
| --- | --- |
| `npm run data:validate` | 检查目录数据及条目之间的引用 |
| `npm run data:test` | 运行目录数据处理测试 |
| `npm run lint` / `npm run typecheck` | 分别检查代码规范和 TypeScript 类型 |
| `npm run build` | 构建网站 |
| `npm run test:db -- --preview -- npm run community:test` | 启动独立的临时 PostgreSQL 和预览站，运行社区集成测试，结束后自动清理 |

人工验收登录流程时，用 `npm run test:db -- --preview` 启动独立预览，在专用浏览器配置或独立上下文中打开 <http://127.0.0.1:3214>。验收结束按 Ctrl+C 退出。完整的提交检查见 [GitHub Actions 工作流](.github/workflows/ci.yml)。

## 技术栈与项目结构

| 模块 | 技术 | 对应代码 |
| --- | --- | --- |
| 页面与交互 | Next.js App Router、React、TypeScript、Tailwind CSS、Kubai Icons | [页面与路由](src/app/) · [界面组件](src/components/) |
| 插件目录 | 文件模式读取随仓库提供的目录，数据库模式读取已发布版本 | [样例条目](content/plugins/editorial.json) · [目录服务](src/server/catalog/) |
| 社区与后台 | PostgreSQL、Drizzle ORM、Better Auth，后台使用独立认证 | [社区服务](src/server/community/) · [后台服务](src/server/admin/) · [数据库迁移](drizzle/) |
| 数据维护 | Node.js 脚本校验目录、处理候选插件和仓库指标 | [数据处理](scripts/data/) · [收录与发布](scripts/catalog/) |

## 参与贡献

发现值得收录的插件，请附上作者仓库和安装说明。反馈资料错误时，指出具体条目、需要修正的字段及核对来源。代码改进可以直接提交 Pull Request。[提交插件](https://github.com/Snailclimb/xg-dsh-picks/issues/new?template=plugin-submission.yml) · [资料纠错](https://github.com/Snailclimb/xg-dsh-picks/issues/new?template=data-correction.yml)

## 许可证

本项目的自有代码采用 MIT 许可证，允许使用、修改、分发和商业使用。分发代码的副本或实质性部分时，请一并保留版权声明和许可声明。[MIT 许可证全文](LICENSE)

DSH Nav 名称、Logo、站点图标和「共生叶」徽章保留品牌权利。独立部署可使用自己的品牌，单独分发插件示意图前请联系维护者确认授权。

第三方素材按各自许可或品牌规则使用。[社区头像](public/community-avatars/README.md) · [Kubai Icons](design/plugin-status/assets/LICENSE-kubai.txt) · [shadcn/ui](third-party/shadcn-ui-LICENSE.md) · [微信图标来源](https://github.com/simple-icons/simple-icons/blob/14.0.0/icons/wechat.svg) · [GitHub 品牌指南](https://brand.github.com/foundations/logo)
