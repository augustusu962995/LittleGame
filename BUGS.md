# 点游 · 问题台账（当前版）

用法：说一句「哪里不对」，定位、修、升版本、发更新，每次修复在这里记一行。
v1.20.23 及更早的历史台账见 [docs/archive/BUGS.md](docs/archive/BUGS.md)。

## 待确认（需真实设备）

- [ ] 沉浸全屏模式下，手柄操作能否被点游读到（嵌入模式已验证）
- [ ] 多显示器 / 高 DPI（125% 缩放）下，沉浸全屏是否铺满主屏
- [ ] 集显 + RetroArch Vulkan 核心嵌入时黑屏（退路：独立窗口 / 沉浸全屏）

## 待修 / 待优化

- [ ] 游戏库超过 1000 个时，扫描与封面墙滚动是否卡顿（未压测）
- [ ] 更新包下载完成后旧的 `dianyou-*.zip` 不会自动清理，会堆在下载目录

## 当前发版流程（Tauri 唯一发行版）

1. 改 `renderer/`（唯一前端源码）或 `tauri-app/src-tauri/`（Rust 主进程）
2. `npm run build:frontend` 重新生成前端产物（禁止手改 `tauri-app/frontend/`）
3. `tauri-app\build_release.bat` 编译 release exe
4. `node build/make-share-tauri.js <版本号>` 生成分享目录，再 `py build/zip-share.py <版本号> <输出.zip>`
5. `npm run test:smoke` 冒烟测试；更新 `update.json` 与 `dianyou-site/update.json`
6. 发布到 Gitee / GitHub Release，`node build/deploy-cf/sync-site.js <版本号>` 同步官网
