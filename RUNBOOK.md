# 点游 · 续作运行手册（换设备 / 换 AI 照这份做）

> **这份文件在 Gitee 公开仓库里，随源码一起走。**
> 换电脑、换 AI、重装系统后，第一件事就是打开这份文件，而不是凭记忆。
> 原则：**不在这份文件和任何仓库文件里写明文密钥**。密钥只在本地 `gitignore` 文件里，本手册只写「在哪、怎么拿、丢了怎么办」。

---

## 0. 换设备 / 换账号 / 换 AI 后的第一句话（直接整段复制）

> 我在接手点游项目，是新设备 / 新账号 / 新 AI。请按顺序做，不要凭记忆或猜测：
> 1. 完整读仓库根目录的 `RUNBOOK.md` 和 `STATUS.md`，这两份是唯一事实源。
> 2. 核对源码：`git clone https://gitee.com/one1eno/dianyou.git`，确认 HEAD 版本与 STATUS.md 一致。
> 3. 核对凭据：让我把 `.gitee.json` 和 `keys/private.pem` 放好（或告诉我缺失），再继续。
> 4. 核对账号：Gitee 用 token；快手「点游 LittleGame」、闲鱼「leorange」、淘宝需我重新扫码。
> 5. 核对进度：以 `STATUS.md` + 各平台后台实时数据为准，**不要信 AI 本地 memory**。
> 6. 先告诉我「现在卡在哪一步、下一步该干什么」，等我确认后再动手。
>
> 硬性禁令：不要重新创建官网应用（老链接会失效）；不要改 `update.json`；不要删 v1.18.5~v1.19.2 旧 Release；
> 不要把 `.gitee.json`、`keys/private.pem` 提交进仓库（仓库是公开的）。

### 如果换了 WorkBuddy 账号（官网发布那道坎）

官网目录 `D:\点游官网` 绑定的应用属于**另一个 WorkBuddy 账号**，新账号发布会报 `SITES_ACCOUNT_MISMATCH`。
换账号后**先不要重试发布、也不要重建应用**，跳到本手册第 3 节「官网已知坑」，按 A/B 两条路之一处理。
代码和本地文件都不受影响，只有「发布」这一步需要账号权限。

---

## 1. 源码（唯一事实源）

| 项 | 值 |
|---|---|
| 仓库 | https://gitee.com/one1eno/dianyou （公开） |
| 默认分支 | master |
| clone | `git clone https://gitee.com/one1eno/dianyou.git` |
| 发版命令 | `node build/publish-gitee-tauri.js <版本号>`（打包+建 Release+推源码+**自动同步官网**） |
| 官网同步 | 发版脚本末尾自动调 `build/deploy-cf/sync-site.js`；单独跑 `node build/deploy-cf/sync-site.js <版本>`；只检查 `node build/deploy-cf/sync-site.js --check`；Cloudflare 没登录时发版加 `--skip-site` 稍后补 |
| 单独打包 | `node build/make-share-tauri.js <版本号>` → `build/share/点游/` |
| 编译 exe | `tauri-app/build_release.bat`（产物 `tauri-app/src-tauri/target/release/dianyou-tauri.exe`） |

**⚠️ Gitee 仓库附件总配额 1 GB（2026-11-25 实测）**：旧 Release 的 zip 累积满后，上传新包会报「文件大小已超出仓库附件配额：1 GB」，但 Release 本身会先被创建（变成只有源码归档的空壳）。处理办法：先问用户，再只删最旧 Release 的 `*-win64.zip` 附件（Release 与 tag 保留），然后带 `--skip-build --no-push` 重跑发版脚本。附件管理 API：`GET /repos/{owner}/{repo}/releases/{release_id}/attach_files` 列出（含 id/size），`DELETE /repos/{owner}/{repo}/releases/{release_id}/attach_files/{asset_id}` 删除。2026-11-25 已删 v1.20.8~v1.20.10 的 zip 腾出约 260 MB。

**关键：前端 `tauri-app/frontend/` 被 gitignore，是构建产物。**
新设备 clone 后要先生成再编译：

```
node build/build-tauri-frontend.js        # 混淆版（发布用）
node build/build-tauri-frontend.js --no-obf  # 明文版（调试用）
```

`renderer/app.js` 才是源文件，改界面改这里，再重新生成 frontend。

---

## 2. 凭据清单（只写位置和获取方式，不写值）

| 凭据 | 本地文件 | 用途 | 丢了怎么办 |
|---|---|---|---|
| Gitee token | `.gitee.json`（gitignore） | 发 Release、推源码 | 到 Gitee 设置→私人令牌重新生成，写回 `.gitee.json` 的 `token` 字段 |
| 激活码私钥 | `keys/private.pem`（gitignore） | 给用户签激活码 | **无法找回，丢了所有新激活码作废**。立即备份到离线U盘/密码管理器 |
| 激活码公钥 | `keys/public.hex` | 编译进 exe 验签 | 损坏则从 `main/license.js` 的 PK_Q/PK_R 拼回 |
| 腾讯云 COS | `.cos.json`（gitignore） | 旧官网静态托管，现已停用 | 一般不用管 |

**新设备初始化：**
1. clone 仓库
2. 从密码管理器/备份取回 `.gitee.json` 和 `keys/private.pem`，放回原位
3. `node -e "console.log(!!require('./.gitee.json').token)"` 应为 `true`
4. 跑 `npm install`（如需 Electron 相关工具）

> 强烈建议：把 `.gitee.json` 和 `keys/` 打一个加密压缩包，存到密码管理器或你信任的网盘。
> 这是换设备最容易丢、且丢了损失最大的东西（尤其私钥）。

---

## 3. 账号与权限（最容易卡死的一环）

| 平台 | 账号 | 登录方式 | 换设备怎么办 |
|---|---|---|---|
| Gitee | one1eno | token（文件） | 见上表 |
| 官网发布站 | WorkBuddy 账号 ID `ffde56df-7562-4558-b7f9-ef1f25a6a66a` | WorkBuddy 应用权限 | ⚠️ 见下方「官网已知坑」 |
| 快手创作者 | 点游 LittleGame | 浏览器扫码 | 新设备重新扫码，无捷径 |
| 闲鱼 | leorange | 浏览器扫码 | 新设备重新扫码，无捷径 |
| 淘宝/千牛 | why0taobao | 浏览器扫码 | 新设备重新扫码，无捷径 |

### ⚠️ 官网已知坑（2026-11-19 卡了一整晚）

`D:\点游官网` 这个目录发布时绑定的应用是 `wbapp_R3AemlaBv5irLq8OWkxDqW`，
访问链接 `https://dianyou-game.app.workbuddy.host/?sharecode=P24MSQS5DL`，
**属于另一个 WorkBuddy 账号**。当前账号发布返回 `SITES_ACCOUNT_MISMATCH`，
发布服务明确：「重试也不会成功，请切换回当初发布它时使用的账号」。

**发布账号已查明（2026-11-19）**：WorkBuddy 账号 ID = `ffde56df-7562-4558-b7f9-ef1f25a6a66a`。
查法：`~/.workbuddy/workbuddy.db` 的 `sessions` 表中，发布会话
`9f746e71-4636-42ea-9a90-549752ab0a69`（cwd = `D:\迅雷下载\2026-11-18-20-14-08`）
的 `user_id` 即为该账号；`cloudstudio-deploy-history/` 里该工作区记录的 appId 正是上面的应用 ID。
新设备当前账号是 `279b00b6-18ea-417e-b77b-5ba47de2f266`，两者不同故报账号不匹配。
登录标识（邮箱/手机/微信）在 WorkBuddy 服务端，本地无映射；切账号后在
「设置—数据管理—发布的应用」里能看到「点游官网」即说明切对了。

换设备/换 AI 都绕不过去——这是账号归属问题，不是代码问题。

**不要重新建一个官网应用**（会让老分享链接失效），也不要反复重试发布。

### ❌ Gitee Pages 已停服——此路作废，不要再试（2026-11-19 核实）

原计划「Gitee Pages 脱钩」已确认不可行，别再花时间找入口：

- 官方公告 gitee.io：「Gitee Pages 服务已下线，恢复时间暂无计划」
- Gitee 官方 issue #ID1EVM（2025-10-11）：「Gitee Pages 功能已经下架」
- 实测：`/pages`、`/settings/pages`、`/gitee_pages` 全 404；Pages API 405；
  账号「帐号管理」页（`/profile/account_information`）无实名认证项；
  仓库「服务」下拉 14 项无 Gitee Pages —— 不是没实名，是服务没了

### ✅ 官网落地页方案（2026-11-19 采用）

**双入口**：仓库 README 落地页（零账号依赖）+ 资料库团队空间官网（多账号可编辑）。

**入口 A — Gitee README**：仓库根目录 `README.md`，Gitee 首页直接可见，下载走 Release 直链
`https://gitee.com/one1eno/dianyou/releases/download/v1.20.7/dianyou-1.20.7-win64.zip`。
截图用仓库相对路径 `dianyou-site/assets/*.jpg`。前提：仓库保持**公开**。

**入口 B — 资料库团队空间（多账号可编辑，2026-11-19 建成）**：
- 访问：https://workbuddy.link/p/OTYI5MwGyV6YWU0lOZe0fW （对外发这个）
- 团队空间「点游官网」`LNXRo3Es2rY63BTNu6ecbc`，页面节点 `OTYI5MwGyV6YWU0lOZe0fW`，编辑态 `/space/d/OTYI5MwGyV6YWU0lOZe0fW`
- 原理：WorkBuddy 权限**按账号**授予、不按设备。要让本机任意账号都能改，就把它加为空间成员（editor）：
  成员登录一次、打开 editor 邀请链接加入即可。邀请链接约 7 天过期，过期在空间里重新生成
- 页面内容用的是图片公网直链版（原 5 张图/二维码已传 COS）；改版走页面增量编辑，editor 权限够用；
  整包重新导入需 admin
- 官网源文件始终是 `dianyou-site/`：改官网先改这里 → 若改的是结构/样式，需同步重传到团队空间页面

**发版后固定动作（必须同步官网，用户明确要求）**：
1. 改版本号：8 处字段一次性同步 —— `package.json` / `tauri.conf.json` / `Cargo.toml` / `Cargo.lock` /
   两个 `update.json` / `README.md` / `dianyou-site/index.html`。
2. 编译 exe（`build_release.bat`）→ 确认 FileVersion == 目标版本（曾踩过「只改文案漏改版本字段」的坑）。
3. 打包 zip → `node build/publish-gitee-tauri.js <版本>`：建 Release + 上传 + 推源码 + **自动同步官网**。
4. 官网同步由发版脚本自动完成（`sync-site.js`）：先校验三处版本一致，再用 `--branch=main` 部署到
   Production（正式域名），最后 curl 验证 `diangame.online` 首页/www/update.json 三处版本。
   若 Cloudflare 没登录，发版加 `--skip-site`，之后补跑 `node build/deploy-cf/sync-site.js <版本>`。
5. 本地 `D:\点游` 更新：双击 `更新点游.bat`（白名单只覆盖程序，GAME/data 绝不动，老版本自动归档到
   `D:\点游退役文件\`）。**若点游.exe 正在运行会锁文件，先关软件**。
6. 更新 `STATUS.md` 并 commit/push。

旧 WorkBuddy 分享链接仍需原账号才能发布，已不是唯一入口。

---

## 4. 本机路径（换设备后按实际情况改）

| 用途 | 本机路径 | 说明 |
|---|---|---|
| 工作区 | `C:\Users\Administrator\WorkBuddy\2026-11-08-19-39-53` | AI 的工作目录 |
| 源码 | 上面工作区的 `dianyou\` | git 仓库 |
| 交付/运行包 | `D:\点游\` | 给朋友的就是这个目录，含 GAME/data/resources |
| 官网源文件 | `D:\点游官网\` | 静态站，改这里再发布 |
| 官方目录数据 | 仓库内 `data\catalog.json` + `data\covers\` + `data\covers_thumb\` | 受 git 管理，最稳妥 |
| 桌面素材暂存 | `C:\Users\Administrator\Desktop\点游上传素材\` | 系统文件框只能手动选，素材先放这里 |

**注意**：历史包里曾有 793 张封面和 215 张缩略图，都在仓库 `data/` 下，clone 就有。
如果你看到「缩略图 0 张」的报错，说明 `data/covers_thumb` 丢了，从仓库恢复即可。

---

## 5. 进度记忆（换 AI 不丢的关键）

本仓库内维护两份文件，**每次干完活必须更新并 commit/push**：

- `STATUS.md` — 当前状态快照：版本号、各平台进度、下一步、待用户拍板的事
- `RUNBOOK.md` — 本文件：流程、坑、凭据位置

AI 本地的 `.workbuddy/memory/` 日志只是本机缓存，**换 AI 看不到，不可当事实源**。
今天（11-19）就因为只读了本地日志（停在 11-17），误判快手还在 Day1 起步，白折腾一轮。

**规则：以仓库内的 STATUS.md 和平台后台实际数据为准，不以 AI 记忆为准。**

---

## 6. 每次干完活的固定动作（不可跳过）

1. 发版后更新 `STATUS.md` 的版本号和下载链接
2. `git add STATUS.md RUNBOOK.md && git commit -m "chore: update status" && git push`
3. 平台后台核对真实数据（作品列表、评论、播放），不要靠截图猜
4. 用户在系统文件框手动选素材这类事，素材先放桌面「点游上传素材」，然后等用户说「好了」

---

## 7. 绝对不要做的事

- 不要改 `dianyou-site/update.json` 指向新版本（会让老用户自动更新，覆盖 data 目录）——这是有意为之的设计
- 不要删除 v1.18.5~v1.19.2 这 5 个 Electron 旧 Release（update.json 还指向 v1.19.2）
- 不要重新创建官网应用来绕过账号不匹配（老链接会失效）
- 不要把 `.gitee.json`、`keys/private.pem`、`*.token` 提交进仓库（仓库是公开的）
- 在快手/闲鱼的视频、图片、评论、私信里不要出现网址、二维码、微信/QQ号——平台规则明令禁止
