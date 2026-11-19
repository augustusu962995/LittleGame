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
| 发版命令 | `node build/publish-gitee-tauri.js <版本号>`（打包+分卷+建 Release+推源码） |
| 单独打包 | `node build/make-share-tauri.js <版本号>` → `build/share/点游/` |
| 编译 exe | `tauri-app/build_release.bat`（产物 `tauri-app/src-tauri/target/release/dianyou-tauri.exe`） |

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
| 官网发布站 | WorkBuddy 账号 | WorkBuddy 应用权限 | ⚠️ 见下方「官网已知坑」 |
| 快手创作者 | 点游 LittleGame | 浏览器扫码 | 新设备重新扫码，无捷径 |
| 闲鱼 | leorange | 浏览器扫码 | 新设备重新扫码，无捷径 |
| 淘宝/千牛 | why0taobao | 浏览器扫码 | 新设备重新扫码，无捷径 |

### ⚠️ 官网已知坑（2026-11-19 卡了一整晚）

`D:\点游官网` 这个目录发布时绑定的应用是 `wbapp_R3AemlaBv5irLq8OWkxDqW`，
**属于另一个 WorkBuddy 账号**。当前账号发布返回 `SITES_ACCOUNT_MISMATCH`，
发布服务明确：「重试也不会成功，请切换回当初发布它时使用的账号」。

换设备/换 AI 都绕不过去——这是账号归属问题，不是代码问题。

**两条路，必须二选一（需要用户拍板）：**
- **A. 保持现状**：记住「官网必须用当初那个 WorkBuddy 账号登录才能发」，把该账号写进密码管理器。缺点：永远绑一个账号。
- **B. 彻底脱钩（推荐）**：官网改到不依赖 WorkBuddy 账号的托管，例如 Gitee Pages（复用已有的 `one1eno` token）或自有域名。这样换设备只要 Gitee 凭据就能发，跟源码同一套。

### 官网脱钩方案（2026-11-19 采用）

**核心改动：官网下载链接改为 Gitee Release 直链，不再依赖任何 WorkBuddy 发布账号。**

- 官网源文件同步进仓库 `dianyou-site/`，随源码一起走；每次改官网先改这里，再同步到 `D:\点游官网\`
- 下载按钮指向 `https://gitee.com/one1eno/dianyou/releases/download/v1.20.7/dianyou-1.20.7-win64.zip`
  —— 只要 Gitee 仓库在、Release 在，用户就能下载，跟 WorkBuddy 账号无关
- 发版后固定动作：把新 zip 上传 Gitee Release（旧流程已有），再把 `dianyou-site/index.html` 的版本号和直链改掉、commit/push

**还剩一步需要人工做（一次性）**：开通 Gitee Pages，把 `dianyou-site/` 作为站点目录发布，
以后 push 即更新。Gitee Pages 的 API 被限制（405），需要在网页端登录操作：
1. 浏览器登录 Gitee（one1eno）
2. 打开 https://gitee.com/one1eno/dianyou → 设置 → Pages（或 服务 → Gitee Pages）
3. 部署目录选 `dianyou-site`，分支 master，开启 HTTPS
4. 得到形如 `https://one1eno.gitee.io/dianyou/` 的地址，记入 STATUS.md

在这步完成前，官网分享链接仍走旧的 WorkBuddy 发布站（需要原账号）；
但**源码里的官网已完全可用**，任何设备 clone 后都能本地预览或直接部署到任意静态托管。

在选定之前：**不要重新建一个官网应用**（会让老分享链接失效），也不要反复重试发布。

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
