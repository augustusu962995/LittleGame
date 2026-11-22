<p align="center">
  <img src="dianyou-site/assets/icon-192.png" width="96" alt="点游 LittleGame 图标" />
</p>

<h1 align="center">点游 LittleGame</h1>

<p align="center"><b>把模拟器游戏和 PC 游戏，收进一个客厅</b></p>

点游是一个**一站式游戏前端**：把 FC、GBA、SFC、街机、PS、Switch 模拟器游戏，与 Steam、Epic、GOG 的 PC 游戏放在同一个库里。封面、简介、分类自动整理，手柄拿起来就能玩。

> 点游只是前端，**不自带任何游戏 ROM、BIOS 或破解资源**，模拟器也需要你自己准备。请使用你合法拥有的游戏文件。

## 下载

| 版本 | 说明 | 链接 |
|---|---|---|
| **v1.20.13**（最新） | Windows 10/11 64 位，免安装，约 87 MB | [下载 zip](https://gitee.com/one1eno/dianyou/releases/download/v1.20.13/dianyou-1.20.13-win64.zip) |
| 历史版本 | v1.18.5 ~ v1.20.6 | [全部 Release](https://gitee.com/one1eno/dianyou/releases) |
| 使用说明 | 扫描、模拟器配置、手柄设置 | [查看](dianyou-site/downloads/使用说明.txt) |

解压后双击 `点游.exe` 即可，打开即全屏（`F11` 退出）。首次运行若提示「未知发布者」，点「更多信息 → 仍要运行」。运行要求：Windows 10/11 64 位、4GB 内存以上、集显即可。

**先免费试用，觉得合适再买。** 完整版 ¥39 永久买断，后续版本免费更新；一份授权可用于你自己的多台电脑。购买与联系方式见[官网](dianyou-site/index.html)或加微信 `dianyou888`。

## 功能

- **多平台一个库** —— FC、SFC、GBA、街机、PS、Switch 与 PC 游戏共用一套封面墙，按主机世代分成中文分类
- **手柄全流程** —— 十字键选游戏、A 启动、B 返回、Y 回主页；LB/RB 在三行标签间切换；进入游戏后手柄交给模拟器，不抢按键
- **游戏嵌入客户端** —— 模拟器窗口直接接进点游，不再弹出一堆独立窗口
- **金手指面板** —— 自动读取 RetroArch 的 cheats 目录，勾选重开即生效，不改原文件
- **封面自动补** —— 包内自带 793 张封面离线识别；新增游戏自动联网搜封面
- **客厅模式** —— `F10` 放大界面隐藏状态栏；大厅静止 60 秒自动全屏轮播游戏海报

## 界面预览

| 首页 | 游戏大厅 |
|---|---|
| ![点游首页（Rust 版）](dianyou-site/assets/home-rust.jpg) | ![游戏封面墙（Rust 版）](dianyou-site/assets/hall-wall-rust.jpg) |

| 金手指面板 | 按键说明 |
|---|---|
| ![金手指](dianyou-site/assets/cheats.jpg) | ![按键说明](dianyou-site/assets/hint.jpg) |

## 常见问题

**软件里带游戏吗？** 不带。ROM、BIOS、模拟器都需要你自己准备。官方目录里的条目只有名称、资料和封面，点了会打开官方商店或提示获取方式。

**支持哪些模拟器？** RetroArch（FC/SFC/GBA/街机/PS1 等）、DuckStation、PCSX2、PPSSPP、RPCS3、Ryujinx、yuzu、Cemu、Azahar 等，设置里指定根目录后自动识别。

**付款后怎么拿到完整版？** 扫码付款后把截图和邮箱/微信号发给 `dianyou888`，会收到最新完整版链接和后续更新。

更多见[完整官网页面](dianyou-site/index.html)。

## 开发者

本仓库同时包含两个版本的实现：

- `main/` + `renderer/` —— Electron 版（v1.19.x）
- `tauri-app/src-tauri/` —— Rust (Tauri v2) 重构版（v1.20.x）

换设备 / 换 AI 接手时，请先完整阅读 [RUNBOOK.md](RUNBOOK.md) 和 [STATUS.md](STATUS.md) —— 这两份是唯一事实源，不要凭记忆或本地 AI 日志判断进度。

> 本软件不包含、不分发任何游戏 ROM、BIOS 或破解资源；模拟器版权归各自作者所有。购买前请确认你所在地区对模拟器的相关规定。
