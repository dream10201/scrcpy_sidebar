# Scrcpy Sidebar

在 VS Code 或 code-server 的侧边栏里查看和操作 Android 设备。手机可以通过 USB 接入开发机，也可以通过无线 ADB 连接。视频由 [scrcpy](https://github.com/Genymobile/scrcpy) 提供，浏览器通过 WebCodecs 解码。

![Scrcpy Sidebar 设备选择和投屏设置](media/preview.png)

> **MIUI 用户请在连接前确认**
>
> 进入 Root 控制模式后，扩展会尝试自动开启手机的「USB 调试（安全设置）」。此更改在断开后仍然保留，重启手机后生效。默认的自动模式也可能触发此操作。若不希望修改，请在首次连接前将 `scrcpySidebar.rootMode` 设为 `never`。禁用 Root 不会撤销已生效的更改。

## 连接设备

1. 在扩展运行的主机上启动 ADB 服务。用 USB 连接时，在手机上开启 USB 调试并允许该主机连接。
2. 打开活动栏的「Android 投屏」，在设备列表中选择手机。无线连接需先完成配对，再输入调试地址 `IP:端口`，省略端口时使用 `5555`。
3. 点击「开始投屏」。使用鼠标点击、拖动或滚动，右键返回。底部提供返回、主页、最近任务和电源键。
4. 点击画面后可使用键盘输入。按 Ctrl+V 或 ⌘V 可将主机剪贴板中的文本粘贴到手机。点击顶栏的停止按钮断开连接。

需要支持 Node.js 扩展宿主的 VS Code 1.90 或更高版本，或兼容的 code-server。使用浏览器时，需要支持 WebCodecs 的安全上下文，例如 HTTPS 或 localhost。仅有浏览器、无 Node.js 扩展宿主的环境无法运行此扩展。

若设备接在另一台主机上，可设置 `scrcpySidebar.adbHost` 和 `scrcpySidebar.adbPort`。远程窗口中的 localhost 指扩展宿主所在的机器。

## 画质与控制

- 「投屏设置」提供省流、均衡、高清三种预设。「高级参数」可调整帧率、最长边、码率、缓冲、编码和控制权限。点击「应用设置」保存。
- 默认使用 H.264，帧率上限为 30 FPS，最长边为 1280 px，码率为 4 Mbps，客户端缓冲为 20 ms。持续拥塞时会自动降低画质并重连。
- 开启虚拟显示后，连接时可选择应用，画面大小跟随侧边栏变化。
- 默认使用标准控制，输入注入被拒时会尝试切换到 `su`。若要禁用 Root 控制，请将 `scrcpySidebar.rootMode` 设为 `never`。
- 实验性音频功能仅采集设备音频，暂不支持在浏览器中播放。

## 设备与隐私

- 投屏期间，设备复制的文本会同步到主机剪贴板，可能覆盖原有内容。
- 默认会在采集前唤醒处于休眠状态的手机，收到视频后关闭真机屏幕，断开后熄屏。可在「投屏设置」中调整。
- 默认启用 UHID 硬件键盘。注册成功后，扩展会关闭手机的「使用实体键盘时显示虚拟键盘」选项。可在连接前关闭 `scrcpySidebar.uhidKeyboard`。
- 为兼容早期版本，连接时会将 Android 的 `stay_on_while_plugged_in=7` 恢复为 `0`，将 `screen_off_timeout=86400000` 恢复为 `30000`。断开后这些设置仍然生效。

## 安装与升级

正式版扩展 ID 为 `dream10201.scrcpy-sidebar`。也可从 [GitHub Releases](https://github.com/dream10201/scrcpy_sidebar/releases) 下载 VSIX，通过「从 VSIX 安装」安装。

使用过本地版 `local.scrcpy-sidebar` 的用户，请先禁用旧版，再启用正式版，避免两个扩展同时注册投屏视图。原有 `scrcpySidebar.*` 设置可继续使用。

## 开发

使用 Node.js 22 或更高版本。

```sh
npm ci
npm run watch
```

运行 `npm run package` 执行类型检查、构建并生成 VSIX。仓库已包含 [scrcpy-server 4.0](https://github.com/Genymobile/scrcpy/releases/tag/v4.0)。

## 许可证

扩展源码采用 MIT 许可证。随包分发的 scrcpy-server 采用 Apache-2.0 许可证。第三方版权声明见 [LICENSE](LICENSE)。
