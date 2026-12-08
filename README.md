# DSH Nav

DeepSeek Harness 插件目录，包含搜索、分类、作者页、社区和管理后台。文件模式附带三个公开插件的历史样例，展示提示词、文献检索和浏览器工具。样例指标以条目记录的采集时间为准。

## 本地运行

使用 Node.js 24，执行 `npm ci`、`npm run dev`，打开 <http://127.0.0.1:3213>。文件模式可直接浏览示例。运行 `npm run data:validate` 核对目录，运行 `npm run build` 构建网站。

数据库、登录和后台配置见 `.env.example`。数据库测试通过 `npm run test:db -- <命令>` 分配独立的临时 PostgreSQL。需要独立预览时使用 `npm run test:db -- --preview -- <命令>`，在独立浏览器上下文中验收登录。

## GitHub 同步到 Gitee

日常开发只向 GitHub 提交。指定 GitHub 仓库的 `main` 收到推送并通过 `app` 检查后，工作流将本次通过检查的提交同步到 Gitee 的 `main`，并核对两端的提交 SHA。首次同步使用空的 Gitee 仓库。以后只允许快进，目标分支出现独有提交时，同步失败并保留目标分支，维护者可核对两端历史后重试。

启用前，在 GitHub 仓库设置中创建环境 `gitee-main`，将允许使用该环境的分支限制为 `main`。在环境中设置变量 `GITEE_REPOSITORY`（格式为 `所有者/仓库名`）和 `GITEE_USER`，并将同步账号的令牌保存为环境密钥 `GITEE_SYNC_TOKEN`。该账号只需对目标仓库的 `main` 有普通推送权限。最后将**仓库级** Actions 变量 `GITEE_SYNC_SOURCE_ID` 设为源 GitHub 仓库的数字 ID，以启用同步。

运行 `bash .github/scripts/test-sync-main.sh` 可在本机临时仓复现首次同步、快进、重复运行和分叉拒绝。生产发布单独执行，经确认后从 Gitee 拉取已核对的提交。

## 许可证

本项目的自有代码采用 MIT 许可证，允许使用、修改、分发和商业使用。分发代码的副本或实质性部分时，请一并保留版权声明和许可声明。[MIT 许可证全文](LICENSE)

### DSH Nav 名称、Logo 和品牌素材

DSH Nav 名称、Logo、站点及应用图标（`public/brand/`、`public/brand-icon.svg`）和「共生叶」社区贡献徽章（`public/community-badges/`）单独保留品牌权利，不在上述 MIT 代码授权范围内。可以使用项目名称注明代码来源。以这些标识为自己的产品或服务命名、使用官方 Logo 作为站点标识，或表示获得官方认可，请先取得相应授权。独立部署可替换为自己的名称和图标。

### 其他素材与第三方声明

| 素材 | 来源和使用说明 |
| --- | --- |
| 插件功能示意图 | `public/plugin-media/` 中的示意图和缩略图由本站绘制。单独再分发这些图片的授权范围待维护者确认。 |
| 社区预设头像 | 采用 DiceBear 的 Critters、Sprouts、Moods 风格，原图适用 CC0 1.0。[作者、风格与生成参数](public/community-avatars/README.md) |
| 界面图标与组件 | Kubai Icons 和 shadcn/ui 各自适用 MIT 许可，分发时保留相应声明。[Kubai Icons](design/plugin-status/assets/LICENSE-kubai.txt) · [shadcn/ui](third-party/shadcn-ui-LICENSE.md) |
| 登录和仓库链接的品牌标志 | 微信图形取自 Simple Icons v14.0.0。GitHub Invertocat 用于标识 GitHub 登录及仓库链接。微信和 GitHub 的品牌标志分别归各自权利人，复用时应遵守相应品牌规则。[微信图标来源](https://github.com/simple-icons/simple-icons/blob/14.0.0/icons/wechat.svg) · [Simple Icons 的 CC0 声明](https://github.com/simple-icons/simple-icons/blob/14.0.0/LICENSE.md) · [GitHub 品牌指南](https://brand.github.com/foundations/logo) |

## 可选服务

后台本地预览沿用 `ADMIN_AUTH_URL` 的回环地址。通过外部域名访问时，将它设为浏览器实际使用的 HTTPS 源（含非默认端口），并设置 `ADMIN_ACCESS_MODE`。选 `ip` 时配置 `DSH_ADMIN_CLIENT_IP`，选 `mtls` 时配置 `DSH_ADMIN_CLIENT_SHA256`。可信入口须覆盖所选模式的请求头，mTLS 入口还须验证客户端证书；应用端口应仅供该入口或本机访问。缺少模式或对应校验值时，外部后台保持关闭。

启用微信公众号登录时提供自己的账号名、二维码文件和服务端密钥。启用插件介绍图片时，将 `NEXT_PUBLIC_PLUGIN_IMAGE_BASE` 设为自己的 HTTPS 目录并保留末尾斜线，构建和运行环境使用同一值。自动上传还需在运行环境配置 OSS 存储桶、区域和写入凭据。收录脚本在制图前校验图片目录、桶名和区域；文件模式浏览样例可保留环境模板的空值。百度统计仅在正式站已配置公开站点标识时启用。
