# Scrcpy Sidebar

一个面向 `code-server` / `VS Code Web` 的 Android 投屏侧边栏扩展。  
它把 `scrcpy` 的视频与控制能力收进侧边栏里，适合在浏览器版 VS Code 中直接查看和操作远程设备。

## 特性

- 侧边栏内实时显示 Android 设备画面
- 首页自动列出 ADB 设备，支持手动刷新和调试授权提示
- 支持多设备筛选，也支持直接输入 `IP` / `IP:PORT` 进行 `adb connect`
- 支持点击、拖拽、长按、滑动等基础触控
- 选择设备后点击「开始投屏」，顶栏可断开连接
- 自动重连
- 支持 `su` / root 控制模式
- 支持 scrcpy 4.0 Keep active，并保留 Flex display 手动开关
- 支持右键映射为返回键
- 侧边栏可选择画质预设、调整高级参数和设备行为

## 适用场景

- 在 `code-server` 中远程调试 Android App
- 云服务器 / NAS / 远端开发机上的 Android 设备联调
- 需要在一个浏览器标签页里同时写代码和看设备画面

## 技术方案

项目当前采用：

- `@yume-chan/adb-server-node-tcp`
- `@yume-chan/adb-scrcpy`
- `@yume-chan/scrcpy-decoder-webcodecs`
- 官方 `scrcpy-server 4.0`

说明：

- 设备端实际运行的是官方 `Genymobile/scrcpy` server
- 扩展端负责 ADB 连接、scrcpy 会话管理、视频转发和 webview 交互
- 浏览器端依赖 `WebCodecs` 解码视频

## 环境要求

- 已安装并启动 `adb server`
- `code-server` 运行在支持普通 Node Extension Host 的环境
- 浏览器支持 `WebCodecs`
- 若设备厂商限制输入注入，可选开启 root / `su`

## 快速开始

```bash
npm install
npm run build
```

开发模式：

```bash
npm run watch
```

然后在 `code-server` 中执行：

```text
Developer: Reload Window
```

## 打包

```bash
npm run build
npx @vscode/vsce package
```

生成产物：

- `scrcpy-sidebar-<version>.vsix`

扩展包仅包含运行所需文件：

- `dist/*.js`
- `media/**`
- `package.json`
- `README.md`
- `LICENSE`

## 设置项

侧边栏的「投屏设置」提供省流、均衡、高清三种预设。「高级参数」可调整帧率、最长边、码率、缓冲、编码和控制权限。点击「应用设置」保存到用户设置。单独调整缓冲或自动降画质开关时无需重连。

- 默认使用 H.264，帧率上限为 30 FPS，最长边为 1280 px，码率为 4 Mbps，客户端缓冲为 20 ms。
- 默认启用自动降画质，持续拥塞时降低画质并重连。
- 默认先使用标准控制，仅在输入注入被拒时尝试切换到 `su`。
- 默认启用保持唤醒。真机熄屏时会短暂唤醒设备以启动采集，收到首个视频数据包后请求关闭真机屏幕，断开后熄屏。
- 虚拟显示默认关闭。开启后，选择设备时会提示选择应用，虚拟显示尺寸跟随侧边栏变化。

在 VS Code 设置中搜索 `scrcpySidebar` 可查看完整设置。更改 ADB 地址、端口或 scrcpy-server 版本会重建会话。

## GitHub Actions

仓库内置 `build-extension` 工作流，用于：

- 安装依赖
- 执行 `typecheck`
- 执行构建
- 打包 `.vsix`
- 上传构建产物

你可以在 GitHub Actions 页面直接下载生成的 `.vsix`。

## 已知说明

- `H.265` / `AV1` 在部分浏览器 webview 中可能无法稳定解码，因此默认仍为 `H.264`
- 实验性音频功能仅采集设备音频，暂不支持在浏览器中播放
- `scrcpySidebar.scrcpyServerVersion` 应与打包进 `media/scrcpy-server.bin` 的版本保持一致；默认安装脚本会下载 `4.0`
- 多个 `code-server` 标签页可能各自启动独立 extension host，因此仍可能出现多会话并行

## License

MIT
