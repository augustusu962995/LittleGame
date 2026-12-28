<p align="center">
  <img src="dianyou-site/assets/icon-192.png" width="96" alt="点游 LittleGame 图标" />
</p>

<h1 align="center">点游 LittleGame</h1>

<p align="center"><b>把模拟器游戏和 PC 游戏，收进一个客厅</b></p>

<p align="center">
  <a href="https://github.com/augustusu962995/LittleGame">GitHub</a> ·
  <a href="https://gitee.com/one1eno/dianyou">Gitee</a> ·
  <a href="https://diangame.online">官网</a> ·
  <a href="#赞助">赞助</a>
</p>

> **完全免费、开源、无需赞助即可使用全部功能。** 无注册账号、无激活码、无试用期限、无功能限制。
> 赞助完全自愿，只是给作者继续更新的动力。

点游是一个**一站式游戏前端**：把 FC、GBA、SFC、街机、PS、Switch 模拟器游戏，与 Steam、Epic、GOG 的 PC 游戏放在同一个库里。封面、简介、分类自动整理，手柄拿起来就能玩。

> 点游只是前端，**不自带任何游戏 ROM、BIOS 或破解资源**，模拟器也需要你自己准备。请使用你合法拥有的游戏文件。

## 免费下载

| 版本 | 说明 | 链接 |
|---|---|---|
| **v1.20.25**（最新，免费开源版） | Windows 10/11 64 位，免安装，约 5 MB | [免费下载 zip](https://gitee.com/one1eno/dianyou/releases/download/v1.20.25/dianyou-1.20.25-win64.zip) |
| 历史版本 | v1.18.5 ~ v1.20.6 | [全部 Release](https://gitee.com/one1eno/dianyou/releases) |
| 使用说明 | 扫描、模拟器配置、手柄设置 | [查看](dianyou-site/downloads/使用说明.txt) |
| 源码 | MIT 协议开源 | [GitHub](https://github.com/augustusu962995/LittleGame) / [Gitee](https://gitee.com/one1eno/dianyou) |

解压后双击 `点游.exe` 即可，打开即全屏（`F11` 退出）。首次运行若提示「未知发布者」，点「更多信息 → 仍要运行」。运行要求：Windows 10/11 64 位、4GB 内存以上、集显即可。

> v1.20.23 起为**全新免费开源构建**：已彻底移除账号登录、激活码、开码台服务端与完整性校验，解压双击即用，全程不联网也能玩本地游戏。

## 赞助

点游免费开源，**不赞助也完全可以正常使用**。如果它帮你把客厅的游戏重新整理起来，欢迎随手支持一下：

| 微信赞助 | 支付宝赞助 |
|---|---|
| ![微信收款码](dianyou-site/assets/wechat.png) | ![支付宝收款码](dianyou-site/assets/alipay.png) |

扫码后自填任意金额即可，无需备注或发截图。也可在官网 [赞助区](https://diangame.online/#sponsor) 查看，或在软件「设置 → 关于 → 赞助一下」打开。赞助仅用于支持作者继续维护与更新。

## 功能

- **多平台一个库** —— FC、SFC、GBA、街机、PS、Switch 与 PC 游戏共用一套封面墙，按主机世代分成中文分类
- **手柄全流程** —— 十字键选游戏、A 启动、B 返回、Y 回主页；LB/RB 在三行标签间切换；进入游戏后手柄交给模拟器，不抢按键
- **游戏嵌入客户端** —— 模拟器窗口直接接进点游，不再弹出一堆独立窗口
- **金手指面板** —— 自动读取 RetroArch 的 cheats 目录，勾选重开即生效，不改原文件
- **封面自动补** —— 不附带第三方封面图，体积更小；官方目录封面按需加载，新增游戏自动联网搜封面
- **客厅模式** —— `F10` 放大界面隐藏状态栏；大厅静止 60 秒自动全屏轮播游戏海报

## 界面预览

| 首页 | 游戏大厅 |
|---|---|
| ![点游首页](dianyou-site/assets/home-rust.jpg) | ![游戏封面墙](dianyou-site/assets/hall-wall-rust.jpg) |

| 金手指面板 | 按键说明 |
|---|---|
| ![金手指](dianyou-site/assets/cheats.jpg) | ![按键说明](dianyou-site/assets/hint.jpg) |

## 常见问题

**点游收费吗？需要注册或激活吗？** 不收费。无需注册账号、无需激活码、无试用期限，下载解压即可使用全部功能；赞助自愿。

**软件里带游戏吗？** 不带。ROM、BIOS、模拟器都需要你自己准备。官方目录里的条目只有名称与资料，封面按需加载，点了会打开官方商店或提示获取方式。

**支持哪些模拟器？** RetroArch（FC/SFC/GBA/街机/PS1 等）、DuckStation、PCSX2、PPSSPP、RPCS3、Ryujinx、yuzu、Cemu、Azahar 等，设置里指定根目录后自动识别。

更多见[完整官网页面](dianyou-site/index.html)与[使用说明](dianyou-site/guide.html)。

## 开发者

**唯一发行版是 Tauri v2（Rust）**，Windows 上打包成单个 `点游.exe`。仓库中不存在 Electron 主进程、账号注册/登录、激活码签发、开码台后台与完整性锁定代码；启动无门禁、无联网校验，提供 `app_open_sponsor` / `app_open_repo` 打开赞助页与源码仓库。

目录说明：

- `renderer/` —— **唯一前端源码**（HTML / CSS / JS），请勿直接改 `tauri-app/frontend/`，它是生成产物且已被 gitignore，每次构建会从 `renderer/` 重新生成并注入桥接层
- `tauri-app/src-tauri/` —— Rust 主进程与全部原生命令（扫描、游戏宿主、更新、目录等）
- `tauri-app/bridges/` —— 前端调用 Rust 的桥接层源文件
- `build/` —— 前端生成、分享包制作、zip 打包、Release 发布与官网同步脚本
- `dianyou-site/` —— 官网 `https://diangame.online` 静态页面
- `data/` —— 官方游戏目录与本地设置（不含 ROM 与第三方封面）
- `docs/archive/` —— 商业版时期的历史文档与台账，仅供背景参考

构建与发版：

```bash
npm install                                    # 仅安装前端生成所需依赖
npm run build:frontend                         # 从 renderer/ 生成并混淆 tauri-app/frontend/
tauri-app\build_release.bat                    # cargo build --release
node build/make-share-tauri.js 1.20.24         # 生成 build/share/点游/
py build/zip-share.py 1.20.24 D:/dianyou-1.20.24-win64.zip
npm run test:smoke                             # 冒烟测试：无门禁、空库扫描、启动入口
```

当前问题台账见 [BUGS.md](BUGS.md)；旧版 `STATUS.md` / `RUNBOOK.md` / `TAURI迁移方案.md` 已归档至 `docs/archive/`。

## 开源协议

[MIT](LICENSE) —— 代码可自由使用、修改、分发与二次开发，欢迎提 Issue 和 PR。

> 本软件不包含、不分发任何游戏 ROM、BIOS 或破解资源；模拟器版权归各自作者所有。本发布包不附带第三方封面图；官方目录 Steam 条目按需加载 Steam 官方 CDN 封面，二次分发时请自行核对相应素材授权。使用前请确认你所在地区对模拟器的相关规定。
