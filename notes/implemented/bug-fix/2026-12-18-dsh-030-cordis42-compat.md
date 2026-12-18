# Agent Note: dsh 0.3.0-rc.4 升级适配（Cordis 4.2 root + Connection 认证注册表）

Status: implemented

落地于 2026-12-18，随 **0.4.21** 发布：`engines.dsh: ">=0.3.0-rc.4 <0.4.0-0"` —— 只接受 0.3.x（≥ rc.4），旧版本 dsh（0.2.x 及更早）由宿主的 plugin-compatibility 拒绝加载，**低版本宿主不要升级到 0.4.21，停留在 0.4.20**。触发：dsh 桌面端升级到 0.3.0-rc.4（桌壳 0.3.0-rc.4，Cordis 4.0.5 → 4.2.1，Connection 引入认证注册表并移除 authorizeIndex / authenticatedUrl）。

## Problem

dsh 升级后插件页报 `读取失败: Unexpected token 'o', "not found" is not valid JSON`，宠物卡片显示「进程未运行 · 召唤宠物」失效。根因链：

1. `dsh 0.3.0-rc.4` 的 Cordis 4.2.1 移除了 `ctx.root` 属性——读取即抛 `cannot get property "root" without inject`（root 只挂在 `Symbol.for('cordis.root')` 下）。`driver.ts` 的 `installPetDriver` 在 `const events = ctx.root` 处抛错，整个 `apply` 中断。
2. `apply` 中断在 `installSettingsPage` 之前 → `/api/pet-settings/*` 与 `/whale598` 路由全部未注册 → 设置页 fetch 落到 dsh webserver 的纯文本 404 `not found` → `res.json()` 炸成上述报错。
3. 即使跳过第 1 条，新 Connection 也移除了 `authorizeIndex` / `authenticatedUrl`，且 WebServer 路由默认 `auth: 'required'`，由 Connection 的 `webserver/authorize` + authentication providers 裁决——旧的「带 token 的 authenticatedUrl + authorizeIndex 手动校验」路径整体不存在。
4. `sessionProjectionCache.cachedSnapshot(header)` 也随 0.3 被移除（改由 `sessionProjections.getProjectionsFromCache` 提供同样的 zero-I/O 读），两处取当前 preset 的调用静默降级为 undefined。

## Decision

1. **root 解析**：`resolveRootContext(ctx)`（`src/driver.ts`，导出，供纯函数单测）先读 `ctx[Symbol.for('cordis.root')]`，取不到再 try/catch 回落 `ctx.root`（4.2 上读 `ctx.root` 是抛错而非 undefined）；两者皆无则 `installPetDriver` 显式 throw，不再静默半死。
2. **新认证路径（`surfaceAuth`）**：探测 `ctx.get('connection.authentication').register` + `ctx.connection.createPeer` 是否同时存在——存在即新宿主，走注册表：
   - 每进程生成 `surfaceToken = randomBytes(32).toString('base64url')`；注册 provider：`surfaceCredentialValid(request, token)` 检查 cookie `dsh-pet-surface` 或 URL query `pet_session`（长度 + `timingSafeEqual`），命中返回 `connection.createPeer({ principal: { kind: 'owner' } })` 建的 owner peer。
   - locator URL 改为 `<protocol>//127.0.0.1:<port>/whale598/?pet_session=<token>`；`/whale598` handler 在 query token 命中时回 `Set-Cookie: dsh-pet-surface=<token>; Path=/; HttpOnly; SameSite=Lax`。carrier 既有流程（先 `loadURL(authenticated)` 再 `loadURL(petSurfaceUrl)` 去 query）因此无需改动：首访兑换 cookie，第二次加载与后续 `/api/pet-settings/*` fetch 靠 carrier Electron session 里的 cookie 通过 WebServer 的默认 auth。
   - 旧的 `authorizeIndex` / `authenticatedUrl` 分支原样保留（老宿主走它）。
3. **必须 `ctx.get('connection.authentication')`，不能写属性**：`ctx.connection.authentication` 会撞 Cordis traceable proxy 的 inject 检查（`cannot get property "connection.authentication" without inject`，实测）——desktop provider 本身是 `inject = ['connection','connection.authentication']` 的独立插件；本插件不能静态加进 `inject`（老宿主无此服务会永远 pending），所以走免 inject 的 `ctx.get`。
4. **投影缓存读兼容**：`readCachedAgentPreset(getService, header)`（`src/binding.ts`）先探 `sessionProjections.getProjectionsFromCache(header, undefined, { acceptLowerFormatVersion: true })`，否则回落 `sessionProjectionCache.cachedSnapshot(header)`；`driver.ts` 的 `readCurrentPreset` 与 `settings-page.ts` 的 `findSessionHeader` 共用它。

## Alternatives considered

- **把 `/whale598` 与 `/api/pet-settings/*` 声明 `auth: 'anonymous'`**——输在安全面：设置读写（含 persona 文本、宠物状态）变成凭随机端口裸奔；Connection 的 `/api` 仍 required，不是一套。provider + cookie 才与新架构同构。
- **静态 `inject` 加 `'connection.authentication'`**——输在回退性：旧宿主（0.2.x）没有这个服务，插件会一直 pending，等于升级即弃旧版。
- **插件直接读桌面 `dsh-desktop-session` secret**——不可能也不应该：secret 只在 Electron 主进程 ↔ host 的私有 IPC 间流转（`receiveDesktopSecret`），不落盘不给插件。
- **改 carrier：首访前 `session.cookies.set` 注入 cookie**——输在改动面：carrier 是 monorepo 的独立构建产物（`carrier-src` 不在发布仓本地编译），而「query token → Set-Cookie」在插件侧即可闭环，carrier 一行不改。
- **在 provider 之外再给路由写 `auth` 选择器函数**——冗余：默认 `required` + provider 已经把匿名挡在 401（实测无 cookie 页面与 API 均 401）。

## Consequences

- `pet-surface-url.json` 里的 URL 从 root 变成 `/whale598/?pet_session=…`；每进程一枚 token，重启即换。carrier 的 `petSurfaceUrl()`（去 query、重写 pathname）不变。
- 多实例 carrier 共用同一 token（locator / `DSH_PET_URL`），各自 session 独立兑换 cookie。
- 自定义 provider 的 peer 由 `ctx.connection.createPeer` 创建在插件 ctx 的 scope 上，插件卸载随之失效；provider 注册走 `ctx.effect(() => registry.register(...))` 收回。
- dsh 0.3 启动时以版本不兼容跳过 `dshmarket@1.71.1` 与 legacy `dsh-pet@0.4.1`（profile 的 bundle 清单），与本插件无关；`dsh-agentic-pet` 自身正常加载。
- **0.4.21 起 `engines.dsh: ">=0.3.0-rc.4 <0.4.0-0"`**：dsh 的 `evaluatePluginCompatibility` 在 manifest 有 `engines.dsh` 时只认它（不再看 peerDependencies 的 dsh-* 项）。放行 0.3.0-rc.4 ~ 0.3.x，拒绝 0.2.x 及更早与 0.4+（宿主层判不兼容并跳过）；「低版本不要升级」由此强制，旧宿主留在 0.4.20（0.2.x 最后可用版）。README 双语已标注。

## Testing

- 隔离实跑 dsh 0.3.0-rc.4 桌面宿主（同 profile、同 `DSH_HOME`，`.scratch/host-probe.mjs`）：host ready → locator 写出 `/whale598/?pet_session=<token>`；无 cookie `GET /whale598/` → 401、`GET /api/pet-settings/read` → 401；query token 首访 → 200 HTML + `Set-Cookie: dsh-pet-surface=…`；带 cookie `GET /whale598/` → 200、`GET /api/pet-settings/read` → 200 JSON（keys: settings,affection,windowPosition,windowPositions,pets,touchTotals,persona,personas）、`GET /api/pet-settings/electron-runtime` → 200；错 token → 401。
- `pet-driver.log` 同一轮出现 `installPetDriver entered` → `listeners registering on root` → `VOICE store loaded / session attached / bindings refreshed`。
- 发布仓：严格 tsc 0 错；vitest 25 文件 / 473 passed（1 skipped，含新增 `tests/dsh-030-compat.spec.ts` 14 例）；`lib/` 重建（`driver-BzhXsYGp.js` + `index.js`）并部署安装位 `~/.dsh/profiles/desktop/node_modules/dsh-agentic-pet/`（备份 `dsh-agentic-pet.bak-0.4.20-20261218`）；monorepo `packages/bundle/pet-app/src` 四文件 + 新测试逐字节同步。
