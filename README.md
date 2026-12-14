# AI 用量监控

[从 Chrome 网上应用店安装](https://chromewebstore.google.com/detail/ai-%E7%94%A8%E9%87%8F%E7%9B%91%E6%8E%A7/ofkhipfajnedeadhfjhdlaeonhfmbdhe)

<img width="314" height="421" alt="image" src="https://github.com/user-attachments/assets/45ee3a77-1cea-438e-a124-b9d22c138f1b" />


Chrome 插件（Manifest V3）。`background.js`（service worker）直接调用 `claude.ai` 自己在渲染
Settings → Usage 页面时用的同一个 JSON 接口：

```
GET https://claude.ai/api/organizations/{orgId}/usage
```

`orgId` 从 `lastActiveOrg` 这个 cookie 里读（明文存着，不用另外发请求去查），请求本身用
`fetch(url, { credentials: "include" })`，靠浏览器里已有的 `claude.ai` 登录态 cookie 完成鉴权。
全程**不打开任何标签页或窗口**，只是一次后台 HTTP 请求，通常几十到几百毫秒就能拿到结果。

返回 JSON 里用了这几个字段（来自实际抓包确认）：

- `five_hour.utilization` / `five_hour.resets_at`：**Current Session**（5 小时滚动窗口）用量百分比和重置时间
- `seven_day.utilization` / `seven_day.resets_at`：**All Models**（7 天滚动窗口，所有模型合计）用量百分比
  和重置时间；部分账号/套餐可能没有这块数据（`seven_day` 为 `null`），此时弹窗里对应卡片会自动隐藏

`resets_at` 是 ISO 8601 字符串（如 `2026-07-03T03:00:00...+00:00`），展示时用 `Date` 自动转成本地
时区；如果重置日期和今天不是同一天（7 天限额几乎总是这样），会自动带上月-日，显示成
`MM-DD HH:MM`，避免误以为是当天。

弹窗（点击工具栏图标）是纯展示层，Current Session 和 All Models 各一张卡片，分别显示：

- 用量百分比（进度条 + 数字）
- 重置时间（HH:MM，跨天会带上 MM-DD）
- 剩余重置时长（H:MM，如 `3:13`，每 30 秒在本地重新计算一次，不需要重新请求接口）
- 最后更新时间（共用一个）

**工具栏图标角标**：无论是否打开弹窗，图标右下角都会常驻显示当前用量百分比数字，并按 20% 一档
变色提示（0-20% 绿 `#22C55E`、20-40% 蓝 `#0284C7`、40-60% 黄 `#FACC15`、60-80% 橙 `#F97316`、
80-90% 红 `#EF4444`、90%+ 深红 `#7F1D1D`），一眼就能看出是否快用完。

**刷新时机**：

1. 用户点击弹窗里的 ⟳ 按钮，立即刷新一次
2. 插件安装后自动开始，此后每 5 分钟在后台自动刷新一次（用 `chrome.alarms` 实现，弹窗关不关闭都会执行）

Codex 标签页已支持查询 `https://chatgpt.com/backend-api/wham/usage`，并复用同一套卡片展示 5 小时窗口和每周窗口。
切换到 Codex 时，弹窗会自动切换为银灰色主题；查询依赖浏览器中已有的 `chatgpt.com` 登录态。

### Gemini

Gemini 标签页调用 Gemini 网页版「设置 → 用量限额」（`gemini.google.com/usage`）页面自己使用的 GraphQL 接口：

```
GET https://gemini.google.com/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery
    ?query_signature=<UsagePageQuery 的持久化查询 id>&variables=<JSON>
```

靠浏览器里已有的 `gemini.google.com` 登录 cookie 鉴权，用到的字段：

- `viewer.status.featureGates.canSeeUsageLimits`：账号是否有用量限额页面
- `getUsageInfo.pools[]`，按 `poolType` 区分：
  - `GXU_FIVE_HOURLY`：5 小时窗口，`percentageUsed`（0~1）和 `gxu.windowRefreshesAt`（重置时间）
  - `GXU_WEEKLY`：每周窗口，字段同上
  - `OVERAGE_CREDITS`：`remainingCredits`，即 AI 点数余额，有这项时弹窗会多显示一行余额

`query_signature` 会随 Google 发版变化。插件内置了一个初始值，如果失效，会按 `/app` 页面 → `islands-*.js` →
`usage-*.js` → `UsagePageSurface-*.js` 的顺序从线上 JS 里重新找到 `UsagePageQuery` 的 id，缓存起来后重试。

**注意**：Google Workspace 工作账号（`isDasherAccount`）目前拿不到用量数据，服务端返回 `canSeeUsageLimits: false`，
弹窗会直接提示。个人账号（Google AI Pro / Ultra 等）可以正常显示。

### Workspace 工作账号：读取 Antigravity 额度（仅 Windows）

装了本地助手后，Gemini 页签优先显示 agy 所登录账号的额度（不受浏览器账号顺序影响），未安装时才查 Gemini 网页版。本地助手 `native/agy_quota_host.py`：它从 Windows 凭据管理器取 Antigravity（agy）
自己保存的登录令牌（`gemini:antigravity`），调用 agy 同款接口 `daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels`，
把推荐模型里剩余最少的那项换算成「已用百分比 + 重置时间」交给插件显示。令牌只发往 googleapis.com。

1. 本机需已安装 Python 3（在 PATH 中）并登录过 agy
2. 运行 `powershell -ExecutionPolicy Bypass -File native\install.ps1 -ExtensionIds <扩展 ID>`
   （扩展 ID 见 `chrome://extensions`；商店版 ID 已默认包含）
3. 可先用 `python native\agy_quota_host.py --test` 检查输出
4. 在弹窗 Gemini 页签检测到 Workspace 账号时会弹出授权提示，点「启用 Antigravity 额度」授予可选权限 `nativeMessaging`（只需一次；跳过后可在用量下方再点）

令牌过期时，助手用 agy 自己的 OAuth 客户端在内存里换新令牌（客户端密钥运行时从 `agy.exe` 读取并缓存到
`%LOCALAPPDATA%\AICurrentUsage\`），不改动 agy 保存的凭据，所以 agy 不运行也能一直刷新。

## 安装（开发者模式加载）

1. Chrome 打开 `chrome://extensions`
2. 打开右上角「开发者模式」
3. 点击「加载已解压的扩展程序」，选择源码或解压后的扩展包中包含 `manifest.json` 的目录
4. 确保当前浏览器里已经登录了 `claude.ai`
5. 点击工具栏里的插件图标，再点右上角 ⟳ 刷新

## 走过的弯路（供参考）

最早的两版实现都是在隐藏浏览器窗口/标签页里打开用量页面，靠正则从渲染出来的文字里抓百分比和
剩余时长，主要卡在两个问题上：

1. **做不到真正无感知**：`chrome.windows.create({ state: "minimized" })` 在部分 Windows 环境下仍会
   闪一下；把窗口建在屏幕坐标之外又被 Chrome 拒绝（`Bounds must be at least 50% within visible
   screen space`，较新版本强制要求窗口至少一半在可见屏幕内）；换成后台非激活标签页虽然不再有窗口
   动画，但标签栏还是会短暂多出一条。
2. **慢**：每次都要整页刷新走一遍 SPA 启动流程（下载 JS、鉴权、渲染），还要轮询等文字出现。

后来用户帮忙用浏览器 DevTools 抓到了页面实际调用的接口和返回的 JSON，才发现有现成的结构化数据可以
直接拿，于是彻底去掉了标签页/窗口这条路，改成后台直连 fetch——这是目前能做到的最快、最不打扰的方案。

## 权限说明

- `host_permissions: https://claude.ai/*`、`https://chatgpt.com/*`、`https://gemini.google.com/*`：用于跨域请求用量接口并带上登录 cookie
- `host_permissions: https://www.gstatic.com/bg3/boq-bard-web/*`：Gemini 查询 id 失效时，从这里的公开 JS 重新查找
- `cookies`：读取 `lastActiveOrg` cookie 拿到当前组织 id，用来拼接接口地址
- `alarms`：用于每 5 分钟触发一次后台自动刷新
- `storage`：缓存最近一次查询结果，下次打开弹窗时先展示缓存，同时剩余时长会每 30 秒在本地重新计算显示

## 注意事项

这个接口没有公开文档，是内部接口，Anthropic 随时可能调整字段或加更严格的校验（比如要求额外的
请求头）。如果哪天刷新突然报"返回数据里没有找到 session 用量字段"，把弹窗调试信息面板里的原始 JSON
发给我，照着新格式改一下解析逻辑就行。
