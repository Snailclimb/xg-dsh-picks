---
version: "1.0"
updated: 2026-12-08
name: DSH Nav
description: 面向 DeepSeek Harness 的中文社区插件目录设计规范。
colors:
  light:
    canvas: "#f3f5f8"
    canvas-soft: "#f8f9fb"
    surface: "#ffffff"
    header-bg: "rgb(255 255 255 / 0.86)"
    foreground: slate-12
    secondary: slate-11
    border: slate-5
    control-border: slate-7
  dark:
    canvas: "#101216"
    canvas-soft: "#15181e"
    surface: "#181b21"
    header-bg: "rgb(24 27 33 / 0.84)"
  default-accent:
    name: indigo
    primary: "#3e63dd"
    primary-hover: "#3358d4"
    accent: indigo-11
    accent-soft: indigo-3
    focus: indigo-8
  accents: [indigo, blue, teal, violet, crimson, orange]
typography:
  fontFamily: system-ui
  scale:
    micro: { fontSize: 12px, lineHeight: 1.5 }
    meta: { fontSize: 13px, lineHeight: 1.6 }
    body: { fontSize: 15px, lineHeight: 1.7 }
    card-title: { fontSize: 17px, lineHeight: 1.4, weight: 600 }
    panel-title: { fontSize: 18px, lineHeight: 1.35 }
    section: { fontSize: 22px, lineHeight: 1.3 }
    page-title: { fontSize: 36px, mobileFontSize: 28px, lineHeight: 1.18 }
    display: { fontSize: 48px, mobileFontSize: 36px, lineHeight: 1.12, weight: 700 }
rounded:
  control: 10px
  card: 16px
  dialog: 20px
  pill: 999px
shadows:
  light:
    card: 0 1px 2px rgb(16 24 40 / 0.04), 0 1px 3px rgb(16 24 40 / 0.03)
    lift: 0 14px 32px -14px rgb(16 24 40 / 0.22), 0 2px 6px rgb(16 24 40 / 0.05)
    panel: 0 24px 64px -28px rgb(16 24 40 / 0.30), 0 4px 14px rgb(16 24 40 / 0.06)
  dark:
    card: 0 1px 2px rgb(0 0 0 / 0.32), 0 0 0 1px rgb(255 255 255 / 0.04)
    lift: 0 14px 32px -14px rgb(0 0 0 / 0.68), 0 2px 6px rgb(0 0 0 / 0.36)
    panel: 0 24px 64px -28px rgb(0 0 0 / 0.82), 0 4px 14px rgb(0 0 0 / 0.45)
---

## 信息架构与文案

- **首页结构**：不设独立首屏大 Banner，头部直接承载搜索；主体依次为「按任务浏览」（默认可折叠）、「精选插件」、「插件目录」与「使用指南」。页面只保留一个读屏可见的主标题。
- **筛选与目录状态**：筛选条件同步到 URL 并在页面以选中状态和可移除胶囊呈现；窄屏显示当前分类并支持展开「全部分类」面板。排序与「仅收藏」相邻，结果行交代当前区间与插件总量；清除条件只在有筛选时出现一次，空结果说明原因并给出返回或缩短搜索动作。
- **分组呈现**：套件和同仓库集合以单张浅底分组卡占据网格单元，展开后跨满整行展示成员卡网格，收起后恢复普通卡片尺寸。
- **详情页信息层次**：顶部依次展示身份图标、类别、作者、名称、核心指标/评分与操作栏；正文为插件介绍、安装与使用、关联套件与社区（评分、评论），来源与核对指标固定在右侧粘性栏。插件用途只在介绍中说明一次，过期指标用文字标明「待更新」，公开页面不展示内部审核或测试状态。
- **附属页面**：公开路由包含本周上升榜（`/trending`）、插件对比（`/compare`）、使用指南（`/guide`）、常见问题（`/faq`）、帮助与隐私（`/support`）、作者页（`/authors/[author]`）与个人中心（`/account`）。
- **文案规范**：统一使用完整中文句子和标准中文标点，不使用中点（`·`）拼接短语，不在句尾追加装饰符号。

## 颜色与主题

- **基础色阶**：基于 Radix Colors（`slate` 及对应 `-dark` 色阶），源令牌定义见 `src/app/globals.css`。
  - 浅色模式：画布 `#f3f5f8`、浅底 `#f8f9fb`、卡片/面板 `#ffffff`；正文 `slate-12`，次要文字 `slate-11`（白底对比度 5.94:1，画布 5.44:1），装饰分隔线 `slate-5`，控件边界 `slate-7`。
  - 深色模式（`html.dark`）：画布 `#101216`、浅底 `#15181e`、卡片/面板 `#181b21`；通过同步注入的 `THEME_INIT_SCRIPT`（`src/lib/theme.ts`）在首屏渲染前应用，避免闪烁。
- **用户可选主题**：公开站点支持 `system / light / dark` 三种外观模式与 6 种强调色（`indigo` 默认、`blue`、`teal`、`violet`、`crimson`、`orange`），切换仅更新 `--primary`、`--accent*`、`--focus`、`--selection*` 语义变量。默认 Indigo 下主按钮白字对比度 5.21:1，链接文字 `indigo-11` 白底对比度 6.0:1。后台页面（`/admin`）固定浅色，不套用公开站点主题偏好。
- **语义与状态色**：成功用 `green-11`、警告用 `amber-11`、错误用 `red-11`；评分星标浅色 `#b77b20`、深色 `amber-10`。颜色不作为唯一状态表达，须配合文字。
- **默认六类任务色系**（仅用于图标底色、类别标签和分组卡边界；标签文字用 12 阶保证浅底对比度 > 9:1，图标用 11 阶）：

| 类别 | 底色 | 图标与边界 | 文字 |
| --- | --- | --- | --- |
| 编程开发 | Indigo 3 | Indigo 11 / 6 | Indigo 12 |
| 学习研究 | Green 3 | Green 11 / 6 | Green 12 |
| 写作表达 | Amber 3 | Amber 11 / 6 | Amber 12 |
| 文档办公 | Cyan 3 | Cyan 11 / 6 | Cyan 12 |
| 工作流自动化 | Violet 3 | Violet 11 / 6 | Violet 12 |
| 界面与会话 | Pink 3 | Pink 11 / 6 | Pink 12 |

## 字体与排版

- **字体栈**：全站使用系统无衬线字体，中文优先 `PingFang SC`、`HarmonyOS Sans SC`、`Microsoft YaHei`、`Noto Sans CJK SC`；数字指标使用 `font-variant-numeric: tabular-nums`，仅安装命令框使用 13 px 等宽字体。
- **字号层级**：共 8 档——`12`（微标签）、`13`（辅助信息/元数据）、`15`（正文）、`17`（卡片标题）、`18`（面板标题）、`22`（区块标题）、`36`（详情页标题，窄屏降为 `28`）、`48`（预留 display 令牌）。
- **字重与行宽**：标题字重 `650–700`、字距 `-0.02em` 至 `-0.035em`、行高 `1.12–1.4`；卡片标题 `600`；正文 `400`、行高 `1.7`。中文正文行宽控制在约 `56ch` 以内，摘要用 `text-wrap: pretty`，标题用 `text-wrap: balance`。

## 布局、间距与边框

- **间距基数**：以 4 px 为基准，优先复用 `--space-1`（4 px）至 `--space-6`（24 px）、`--space-12`（48 px）、`--space-16`（64 px）。同组元素间距小于跨组间距；图标与紧凑控件允许按视觉微调，但不牺牲可读性与触控面积。
- **页面尺寸**：内容区最大宽 `1200 px`，桌面左右留白 `24 px`（窄屏 `20 px`）；区块间距 `64 px`（窄屏 `48 px`）；面板内边距 `24 px`（窄屏 `18 px`），卡片内边距 `16 px`。
- **响应式网格**：
  - 任务入口：桌面 3 列，`≤ 900 px` 2 列，`≤ 380 px` 单列；恰好 10 个分类时 `> 1080 px` 排 5 列、`381–1080 px` 排 2 列。
  - 精选插件：按数量自适应（1 张通栏、2 张两列、3 张三列、4 张在 `> 1080 px` 排 4 列），`768–1080 px` 统一 2 列，`≤ 767 px` 单列。
  - 插件目录：桌面 3 列，`≤ 1080 px` 2 列，`≤ 767 px` 单列。
  - 使用指南：桌面 3 列有序步骤（细线分隔），`≤ 900 px` 单列。
  - 详情页主体：正文与右侧来源栏约 `2:1`，`≤ 900 px` 单列。
- **边线与圆角**：卡片、面板与区块分隔采用 `0.5 px`（`--decor-line`）装饰线 + `16 px` 圆角 + 基础投影，悬停最多上移 `2 px`；输入框、按钮、头部与弹窗边界使用 `1 px`（`--hairline`），焦点环固定 `2 px`。控件圆角 `10 px`、弹窗 `20 px`、胶囊 `999 px`。

## 核心组件

- **按钮与反馈**：统一复用 `Button`（`default` 主操作、`outline` 次操作、`ghost` 工具栏/筛选、`link` 文字操作）；导航跳转用链接语义，开关态提供 `aria-pressed`。同一区域只突出一个主操作；错误留在操作附近并给出重试/修正入口；Tooltip 仅作补充，不隐藏必填条件。
- **站点头栏（`SiteHeader`）**：半透明模糊底 + `1 px` 下边线；左侧品牌（`BrandLogo` + 名称），中部搜索框（高 `42 px`、最大宽 `520 px`，带 `/` 快捷提示、清除与实色搜索按钮），右侧依次为「提交插件」（弹窗表单）、主题切换器（`ThemeControl`）、账号/登录控件（`AccountControl`）及窄屏「更多操作」折叠菜单（提交插件、本周上升榜、使用指南、帮助与隐私）。窄屏分两行，搜索占满第二行。
- **登录弹窗与认证入口**：最大宽 `460 px`，逐行展示当前启用的登录方式（图标、名称、方向箭头）；选择公众号登录时在同弹窗展示二维码、一次性口令与复制按钮。提交插件与资料纠错在未登录时先展示登录提示，登录后回到原页。GitHub 图标仅用于登录方式行及插件仓库外链。
- **卡片与身份图标**：目录卡、精选卡、套件成员、详情头和个人中心收藏按插件 ID 共享同一套身份图标（已核实作者 Logo 置于白底圆角槽保留原色；无 Logo 时映射 Kubai 图形并着色类别色，图片失败自动回退避免破图与跳动）。功能示意图与身份图标分离，无示意图的详情页不展示占位封面。
- **详情页操作区（`PluginDetailHeader`）**：主操作区包含「查看安装方式」（实色主按钮）、「收藏 / 已收藏」与「更多」折叠面板；次级操作收纳点赞、分享卡片（`PluginShare`）及作者文档/仓库链接。未登录点击收藏先弹出登录弹窗。

## 交互与无障碍

- **动效节制**：悬停过渡 `140–160 ms`（`--ease-out`），位移不超过 `2 px`；不做入场动画。`prefers-reduced-motion: reduce` 下禁用位移、过渡、平滑滚动和加载旋转。
- **即时反馈与等待**：搜索、筛选、翻页即时更新；超过 `300 ms` 的异步请求显示原位等待且至少保留 `500 ms`。成功用短 Toast 提示，失败留在操作附近；收藏写入失败时保留当前页提示并允许重试。
- **键盘与焦点**：支持 `/` 聚焦搜索框及全局命令面板（`CommandPalette`）；弹窗打开锁定焦点、关闭回焦原触发元素，窄屏弹窗自底部滑入。焦点环统一 `2 px` `--focus`、偏移 `2 px`；整卡可点时焦点环落在卡片外边界。图标按钮触控目标至少 `36 px`，主要操作至少 `44 px`。

## 管理后台（`/admin`）

- **视觉克制**：复用 Radix Colors、`0.5 px` 装饰线和 `10 / 16 px` 圆角，固定浅色、紧凑排版，不使用大标题、入场动画或装饰插画。仅使用三档字号：`12 px`（元信息、表头、空态）、`14 px`（正文、表格、导航）、`18 px`（页面/卡片标题、关键数字）。
- **布局与导航**　桌面端使用 `236 px` 固定分区侧栏，窄屏折叠为后台菜单。`56 px` 吸顶栏显示面包屑、返回站点和账号菜单。社区待办按队列直达，举报按评论分组计数。账号菜单和移动导航均支持 Esc 收起。
- **表格与审核**　表格采用浅底表头、`0.5 px` 行分隔线和横向滚动容器，筛选与分页紧贴列表。窄屏下反馈和站点用户列表改用卡片，举报和反馈详情的证据与处理面板改为上下排列。空态用虚线面板说明缺失内容。
- **安全与 CSP 约束**：后台启用严格 CSP（带请求级 `nonce`），**禁止内联 `style` 属性**，所有布局与样式必须通过 `src/app/admin/admin.css` 的类声明；响应固定 `Cache-Control: no-store` 与 `X-Robots-Tag: noindex, nofollow`。
