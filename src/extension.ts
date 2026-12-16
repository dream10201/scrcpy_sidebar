import * as vscode from "vscode";
import * as fs from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { ScrcpySidebarSession } from "./session";
import type { ExtensionConfig, WebviewToExtensionMessage } from "./types";

function defaultAdbServer(): { host: string; port: number } {
  // 与 adb 客户端一致：优先 ANDROID_ADB_SERVER_ADDRESS / ANDROID_ADB_SERVER_PORT，
  // 地址也兼容 host:port 写法
  let host = "127.0.0.1";
  let port = 5037;
  const envAddr = process.env.ANDROID_ADB_SERVER_ADDRESS?.trim();
  const envPort = Number(process.env.ANDROID_ADB_SERVER_PORT);
  if (Number.isInteger(envPort) && envPort > 0) {
    port = envPort;
  }
  if (envAddr) {
    const match = /^(.+):(\d+)$/.exec(envAddr);
    if (match && !envAddr.includes("]") && envAddr.indexOf(":") === envAddr.lastIndexOf(":")) {
      host = match[1];
      port = Number(match[2]);
    } else {
      host = envAddr;
    }
  }
  return { host, port };
}

function getConfig(): ExtensionConfig {
  const config = vscode.workspace.getConfiguration("scrcpySidebar");
  const adbDefaults = defaultAdbServer();
  // package.json 声明了 default，需用 inspect 区分“用户显式设置”与“声明默认值”
  const userSet = <T>(key: string): T | undefined => {
    const info = config.inspect<T>(key);
    return (
      info?.workspaceFolderValue ??
      info?.workspaceValue ??
      info?.globalValue ??
      undefined
    );
  };
  return {
    adbHost: userSet<string>("adbHost") ?? adbDefaults.host,
    adbPort: userSet<number>("adbPort") ?? adbDefaults.port,
    maxFps: config.get("maxFps", 30),
    maxSize: config.get("maxSize", 1280),
    videoBitRate: config.get("videoBitRate", 4000000),
    videoCodec: config.get("videoCodec", "h264"),
    videoBufferMs: config.get("videoBufferMs", 20),
    autoReconnectDelayMs: config.get("autoReconnectDelayMs", 3000),
    scrcpyServerVersion: config.get("scrcpyServerVersion", "4.0"),
    rootMode: config.get("rootMode", "auto"),
    screenOffOnStart: config.get("screenOffOnStart", true),
    keepActive: config.get("keepActive", true),
    flexDisplay: config.get("flexDisplay", false),
    powerOnOnStart: false,
    powerOffOnClose: config.get("powerOffOnClose", true),
    audioEnabled: config.get("audioEnabled", false),
    audioCodec: config.get("audioCodec", "aac"),
    adaptiveQuality: config.get("adaptiveQuality", true),
    uhidKeyboard: config.get("uhidKeyboard", true),
  };
}

class SidebarProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view?: vscode.WebviewView;
  private session?: ScrcpySidebarSession;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly output: vscode.OutputChannel,
  ) {}

  dispose(): void {
    this.session?.dispose();
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
  }

  async migrateLegacySettings(): Promise<void> {
    const config = vscode.workspace.getConfiguration("scrcpySidebar");
    const legacyValue = config.inspect<boolean>("powerOnOnStart");
    if (
      legacyValue?.globalValue === undefined &&
      legacyValue?.workspaceValue === undefined &&
      legacyValue?.workspaceFolderValue === undefined
    ) {
      return;
    }

    this.output.appendLine("removing legacy scrcpySidebar.powerOnOnStart setting");
    await config.update("powerOnOnStart", undefined, vscode.ConfigurationTarget.Global);
    await config.update("powerOnOnStart", undefined, vscode.ConfigurationTarget.Workspace);
    await config.update("powerOnOnStart", undefined, vscode.ConfigurationTarget.WorkspaceFolder);
  }

  async resolveWebviewView(view: vscode.WebviewView): Promise<void> {
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, "dist"),
        vscode.Uri.joinPath(this.context.extensionUri, "media"),
      ],
    };
    view.onDidDispose(() => {
      this.session?.dispose();
      this.session = undefined;
      if (this.view === view) {
        this.view = undefined;
      }
    });

    view.webview.onDidReceiveMessage(async (message: WebviewToExtensionMessage) => {
      this.ensureSession();
      await this.session?.handleMessage(message);
    });
    view.webview.html = await this.renderHtml(view.webview);
  }

  // Commands can run while the sidebar view has never been resolved; focus it and wait
  // for resolveWebviewView so the session can be created.
  private async revealView(): Promise<void> {
    if (this.view) {
      return;
    }
    await vscode.commands.executeCommand("scrcpySidebar.view.focus");
    for (let attempt = 0; attempt < 20 && !this.view; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  async selectDevice(): Promise<void> {
    await this.revealView();
    this.ensureSession();
    await this.session?.promptAndConnect();
  }

  async disconnect(): Promise<void> {
    await this.session?.handleMessage({ type: "disconnect" });
  }

  async reconnect(): Promise<void> {
    await this.revealView();
    this.ensureSession();
    await this.session?.handleMessage({ type: "reconnect" });
  }

  private ensureSession(): void {
    if (!this.view || this.session) {
      return;
    }
    this.session = new ScrcpySidebarSession(this.context, this.output, getConfig(), this.view.webview);
  }

  async handleConfigurationChange(event: vscode.ConfigurationChangeEvent): Promise<void> {
    if (!event.affectsConfiguration("scrcpySidebar")) {
      return;
    }

    if (!this.session || this.session.isPersistingConfig) {
      return;
    }
    const nextConfig = getConfig();

    const needsSessionReset = await this.session.applyConfig(nextConfig);
    if (!needsSessionReset) {
      return;
    }

    await this.session.disposeAsync("ADB/server settings changed");
    this.session = undefined;
    if (this.view) {
      const session = new ScrcpySidebarSession(this.context, this.output, nextConfig, this.view.webview);
      this.session = session;
      await session.initialize();
    }
  }

  private async renderHtml(webview: vscode.Webview): Promise<string> {
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, "dist", "webview.js"));
    const logoUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, "media", "logo.png"));
    const nonce = randomBytes(16).toString("base64");
    const cssUri = vscode.Uri.joinPath(this.context.extensionUri, "media", "webview.css");
    const css = await fs.readFile(cssUri.fsPath, "utf8");
    const paths = {
      settings: "M10 2h4l.7 2.6 2.1 1.2 2.6-.7 2 3.5-1.9 1.9v3l1.9 1.9-2 3.5-2.6-.7-2.1 1.2L14 22h-4l-.7-2.6-2.1-1.2-2.6.7-2-3.5 1.9-1.9v-3L2.6 8.6l2-3.5 2.6.7 2.1-1.2z M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0Z",
      power: "M18.4 5.6a9 9 0 1 1-12.8 0 M12 2v10",
      back: "M15 5l-7 7 7 7",
      home: "M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0Z",
      tasks: "M7 4h10q3 0 3 3v10q0 3-3 3H7q-3 0-3-3V7q0-3 3-3Z",
      phone: "M8 2h8q3 0 3 3v14q0 3-3 3H8q-3 0-3-3V5q0-3 3-3Z M11 18.5h2",
      wifi: "M2 8a16 16 0 0 1 20 0M5.5 12a10.5 10.5 0 0 1 13 0M9 16a5 5 0 0 1 6 0M12 20h.01",
      refresh: "M20 10a8.2 8.2 0 1 0-.8 6M20 4v6h-6",
      cast: "M3 7V5a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-5M3 10a9 9 0 0 1 9 9M3 14a5 5 0 0 1 5 5M3 18v1h1",
      stop: "M5 5h14v14H5z",
    };
    const icon = (name: keyof typeof paths) =>
      `<svg viewBox="0 0 24 24" class="icon" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
    const action = (id: string, label: string, name: keyof typeof paths) =>
      `<button type="button" class="icon-button" id="${id}" title="${label}" aria-label="${label}">${icon(name)}</button>`;
    return `<!DOCTYPE html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; img-src ${webview.cspSource} data:; script-src 'nonce-${nonce}';" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <style nonce="${nonce}">${css}</style>
    <title>Scrcpy Sidebar</title>
  </head>
  <body>
    <main id="playerPage" class="page active">
      <header>
        <img class="brand" src="${logoUri}" width="24" height="24" alt="" />
        <strong id="deviceLabel">Scrcpy</strong>
        <span id="statusChip" data-state="idle" role="status">未连接</span>
        ${action("connectBtn", "断开投屏", "stop")}
        ${action("settingsBtn", "投屏设置", "settings")}
      </header>
      <div class="screen-stage">
        <canvas id="screen" tabindex="0" aria-label="Android 设备画面" hidden></canvas>
        <div id="overlay">
          <div class="connection">
            <svg class="illustration" viewBox="0 0 260 156" fill="none" aria-hidden="true">
              <defs>
                <linearGradient id="sky" x2="1" y2="1">
                  <stop stop-color="#a0ffe0"/><stop offset=".56" stop-color="#42dbb0"/><stop offset="1" stop-color="#098995"/>
                </linearGradient>
                <linearGradient id="ridge" x2=".8" y2="1">
                  <stop stop-color="#19b8a0"/><stop offset="1" stop-color="#135468"/>
                </linearGradient>
                <pattern id="grid" width="12" height="12" patternUnits="userSpaceOnUse">
                  <circle cx="6" cy="6" r="1" fill="currentColor"/>
                </pattern>
                <radialGradient id="glow">
                  <stop stop-color="#44e5ae" stop-opacity=".22"/><stop offset="1" stop-color="#44e5ae" stop-opacity="0"/>
                </radialGradient>
                <g id="wallpaper">
                  <rect width="128" height="80" rx="5" fill="url(#sky)"/>
                  <circle cx="89" cy="24" r="12" fill="#e0ffe3"/>
                  <path d="M0 66Q33 18 59 35T128 26V75Q128 80 123 80H5Q0 80 0 75Z" fill="#23b89b"/>
                  <path d="M0 47Q26 29 62 53T128 43V75Q128 80 123 80H5Q0 80 0 75Z" fill="url(#ridge)"/>
                  <path d="M0 66Q33 80 67 59T128 53V75Q128 80 123 80H5Q0 80 0 75Z" fill="#0c4b58"/>
                </g>
              </defs>
              <rect width="260" height="156" fill="url(#glow)"/>
              <rect x="4" y="14" width="252" height="126" rx="56" fill="url(#grid)" opacity=".22"/>
              <g stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
                <path d="M35 38h10m-5-5v10m176 59h8m-4-4v8M65 120h6m-3-3v6"/>
                <path d="M128 110v18m20-18v18m-31 0h42" stroke-width="3"/>
                <rect x="68" y="20" width="140" height="92" rx="11" fill="#142933"/>
                <rect x="46" y="50" width="52" height="92" rx="10" fill="#142933"/>
              </g>
              <use href="#wallpaper" x="74" y="26"/>
              <rect x="47" y="51" width="50" height="90" rx="9" fill="#142933"/>
              <svg x="51" y="55" width="42" height="79" viewBox="50 0 48 80" preserveAspectRatio="none">
                <use href="#wallpaper"/>
              </svg>
              <path d="M65 137h14" stroke="#d0ffec" stroke-linecap="round" stroke-width="2"/>
              <circle cx="72" cy="59" r="2" fill="#142933"/>
              <circle cx="204" cy="34" r="19" fill="#122e2e" stroke="currentColor" stroke-width="1.5"/>
              <path d="${paths.wifi}" transform="translate(192 22)" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>
            </svg>
            <h1 id="overlayTitle">连接 Android 设备</h1>
            <div id="overlayDetail" role="status"></div>
            <form id="connectForm">
              <div class="segment">
                <button type="button" id="devicesTab" aria-pressed="true">${icon("phone")}设备列表</button>
                <button type="button" id="wirelessTab" aria-pressed="false">${icon("wifi")}无线连接</button>
              </div>
              <div id="deviceRow">
                <select id="deviceSelect" aria-label="选择设备"><option value="">正在查找设备…</option></select>
                ${action("refreshBtn", "刷新设备列表", "refresh")}
              </div>
              <input id="address" aria-label="无线调试地址" placeholder="IP 地址或 IP:端口" autocomplete="off" spellcheck="false" maxlength="21" required disabled hidden />
              <button id="overlayActionBtn" class="primary" disabled>${icon("cast")}开始投屏</button>
              <div id="connectHint" class="muted"></div>
            </form>
            <button id="cancelBtn" hidden>取消连接</button>
          </div>
        </div>
      </div>
      <footer id="controls" hidden>
        <div class="stream-info">
          <span id="deviceSub"></span>
          <span id="metrics"></span>
          <span id="screenChip" hidden></span>
        </div>
        <nav aria-label="设备控制">
          ${action("backBtn", "返回", "back")}
          ${action("homeBtn", "主页", "home")}
          ${action("tasksBtn", "最近任务", "tasks")}
          ${action("powerBtn", "电源", "power")}
        </nav>
      </footer>
    </main>

    <section id="settingsPage" class="page">
      <header>
        ${action("backToPlayerBtn", "返回投屏", "back")}
        <strong>投屏设置</strong>
        <button id="reconnectBtn" hidden>${icon("refresh")}重连</button>
      </header>
      <div class="settings-scroll">
        <div class="settings-panel">
          <h2>画质预设<small id="customQuality">自定义</small></h2>
          <div class="segment presets">
            <button class="preset-btn" data-preset="mobile">省流<small>960 px</small></button>
            <button class="preset-btn" data-preset="remote">均衡<small>1080 px</small></button>
            <button class="preset-btn" data-preset="lan">高清<small>1280 px</small></button>
          </div>
          <label class="switch">拥塞时自动降低画质<input id="adaptiveInput" type="checkbox" role="switch" checked /></label>
          <details>
            <summary>高级参数</summary>
            <div class="settings-grid">
              <label>帧率上限 (FPS)<input id="fpsInput" type="number" min="0" required value="30" /></label>
              <label>最长边 (px)<input id="sizeInput" type="number" min="0" required value="1280" /></label>
              <label>码率 (bps)<input id="bitrateInput" type="number" min="1000000" required value="4000000" /></label>
              <label>缓冲 (ms)<input id="videoBufferInput" type="number" min="0" required value="20" /></label>
              <label>视频编码
                <select id="codecInput">
                  <option value="h264">H.264</option><option value="h265">H.265</option><option value="av1">AV1</option>
                </select>
              </label>
              <label>控制权限
                <select id="rootModeInput">
                  <option value="auto">自动切换</option><option value="always">始终使用 SU</option><option value="never">禁用 SU</option>
                </select>
              </label>
            </div>
          </details>
          <h2>设备行为</h2>
          <label class="switch">投屏时关闭真机屏幕<input id="screenOffInput" type="checkbox" role="switch" checked /></label>
          <label class="switch">投屏时保持唤醒<input id="keepActiveInput" type="checkbox" role="switch" checked /></label>
          <label class="switch">断开后熄屏<input id="powerOffOnCloseInput" type="checkbox" role="switch" checked /></label>
          <label class="switch"><span>虚拟显示<small>连接时选择应用，画面适应侧栏</small></span><input id="flexDisplayInput" type="checkbox" role="switch" /></label>
          <label class="switch"><span>采集设备音频<small>实验功能，暂不支持播放</small></span><input id="audioEnabledInput" type="checkbox" role="switch" /></label>
        </div>
      </div>
      <footer class="settings-footer">
        <div id="saveStatus" class="muted" role="status"></div>
        <button id="applyBtn" class="primary">应用设置</button>
      </footer>
    </section>
    <script nonce="${nonce}" type="module" src="${scriptUri}"></script>
  </body>
</html>`;
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("Scrcpy Sidebar");
  const provider = new SidebarProvider(context, output);
  void provider.migrateLegacySettings();

  context.subscriptions.push(
    output,
    provider,
    vscode.window.registerWebviewViewProvider("scrcpySidebar.view", provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      void provider.handleConfigurationChange(event);
    }),
    vscode.commands.registerCommand("scrcpySidebar.selectDevice", async () => {
      await provider.selectDevice();
    }),
    vscode.commands.registerCommand("scrcpySidebar.disconnect", async () => {
      await provider.disconnect();
    }),
    vscode.commands.registerCommand("scrcpySidebar.reconnect", async () => {
      await provider.reconnect();
    }),
  );
}

export function deactivate(): void {}
