import {
  WebCodecsVideoDecoder,
  BitmapVideoFrameRenderer,
  WebGLVideoFrameRenderer,
} from "@yume-chan/scrcpy-decoder-webcodecs";
import type { ScrcpyMediaStreamPacket, ScrcpyVideoCodecId } from "@yume-chan/scrcpy";
import type {
  DeviceSummary,
  ExtensionToWebviewMessage,
  StreamStartPayload,
  VideoPacketPayload,
  WebviewToExtensionMessage,
} from "../types";

declare function acquireVsCodeApi(): {
  postMessage(message: WebviewToExtensionMessage): void;
};

const vscode = acquireVsCodeApi();

const deviceLabel = document.querySelector<HTMLSpanElement>("#deviceLabel")!;
const deviceSub = document.querySelector<HTMLSpanElement>("#deviceSub")!;
const overlay = document.querySelector<HTMLDivElement>("#overlay")!;
const controls = document.querySelector<HTMLElement>("#controls")!;
const connectForm = document.querySelector<HTMLFormElement>("#connectForm")!;
const deviceSelect = document.querySelector<HTMLSelectElement>("#deviceSelect")!;
const deviceRow = document.querySelector<HTMLDivElement>("#deviceRow")!;
const address = document.querySelector<HTMLInputElement>("#address")!;
const devicesTab = document.querySelector<HTMLButtonElement>("#devicesTab")!;
const wirelessTab = document.querySelector<HTMLButtonElement>("#wirelessTab")!;
const refreshBtn = document.querySelector<HTMLButtonElement>("#refreshBtn")!;
const cancelBtn = document.querySelector<HTMLButtonElement>("#cancelBtn")!;
const connectHint = document.querySelector<HTMLDivElement>("#connectHint")!;
const saveStatus = document.querySelector<HTMLDivElement>("#saveStatus")!;
const applyBtn = document.querySelector<HTMLButtonElement>("#applyBtn")!;
const reconnectBtn = document.querySelector<HTMLButtonElement>("#reconnectBtn")!;
const overlayTitle = document.querySelector<HTMLElement>("#overlayTitle")!;
const overlayDetail = document.querySelector<HTMLDivElement>("#overlayDetail")!;
const overlayActionBtn = document.querySelector<HTMLButtonElement>("#overlayActionBtn")!;
const metrics = document.querySelector<HTMLSpanElement>("#metrics")!;
const statusChip = document.querySelector<HTMLSpanElement>("#statusChip")!;
const screenChip = document.querySelector<HTMLSpanElement>("#screenChip")!;
const connectBtn = document.querySelector<HTMLButtonElement>("#connectBtn")!;
const canvas = document.querySelector<HTMLCanvasElement>("#screen")!;
const screenStage = document.querySelector<HTMLDivElement>(".screen-stage")!;
const playerPage = document.querySelector<HTMLElement>("#playerPage")!;
const settingsPage = document.querySelector<HTMLElement>("#settingsPage")!;

const fpsInput = document.querySelector<HTMLInputElement>("#fpsInput")!;
const sizeInput = document.querySelector<HTMLInputElement>("#sizeInput")!;
const bitrateInput = document.querySelector<HTMLInputElement>("#bitrateInput")!;
const videoBufferInput = document.querySelector<HTMLInputElement>("#videoBufferInput")!;
const codecInput = document.querySelector<HTMLSelectElement>("#codecInput")!;
const rootModeInput = document.querySelector<HTMLSelectElement>("#rootModeInput")!;
const screenOffInput = document.querySelector<HTMLInputElement>("#screenOffInput")!;
const keepActiveInput = document.querySelector<HTMLInputElement>("#keepActiveInput")!;
const flexDisplayInput = document.querySelector<HTMLInputElement>("#flexDisplayInput")!;
const powerOffOnCloseInput = document.querySelector<HTMLInputElement>("#powerOffOnCloseInput")!;
const audioEnabledInput = document.querySelector<HTMLInputElement>("#audioEnabledInput")!;
const adaptiveInput = document.querySelector<HTMLInputElement>("#adaptiveInput")!;
const presetButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".preset-btn"));

const qualityPresets: Record<string, { maxFps: number; maxSize: number; videoBitRate: number; videoBufferMs: number }> = {
  mobile: { maxFps: 24, maxSize: 960, videoBitRate: 1800000, videoBufferMs: 150 },
  remote: { maxFps: 30, maxSize: 1080, videoBitRate: 3000000, videoBufferMs: 80 },
  lan: { maxFps: 30, maxSize: 1280, videoBitRate: 6000000, videoBufferMs: 20 },
};

let decoder: WebCodecsVideoDecoder | undefined;
let currentStream: StreamStartPayload | undefined;
let lastRendered = 0;
let lastFpsTick = performance.now();
let activePointerId: number | undefined;
let decoderWriter: WritableStreamDefaultWriter<ScrcpyMediaStreamPacket> | undefined;
let decodeLoopRunning = false;
let droppedPackets = 0;
const packetQueue: VideoPacketPayload[] = [];
const maxQueuedPackets = 12;
let videoWidth = 0;
let videoHeight = 0;
let firstFrameNotified = false;
let videoBufferMs = 20;
let lastFlexResize = { width: 0, height: 0 };
let flexResizeTimer: number | undefined;
let firstQueuedPacketAt = 0;
let bufferTimer: number | undefined;
const wheelGestureGapMs = 140;
const wheelThresholdPx = 4;
const wheelPixelsPerStep = 100;
const maxWheelStepsPerFrame = 3;
let verticalWheelActive = false;
let lastWheelAt = 0;
let wheelX = 0;
let wheelY = 0;
let wheelFrame: number | undefined;
let swipeTimer: number | undefined;
let swipePoint: { x: number; y: number } | undefined;
let suppressHorizontalUntil = 0;

const specialKeyboardMap: Record<string, string> = {
  Enter: "Enter",
  Backspace: "Backspace",
  Delete: "Delete",
  Tab: "Tab",
  Escape: "Escape",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  Insert: "Insert",
  " ": "Space",
};

function post(message: WebviewToExtensionMessage): void {
  vscode.postMessage(message);
}

type UiStatus =
  | "idle"
  | "connecting"
  | "reconnecting"
  | "elevating"
  | "streaming"
  | "disconnected"
  | "error"
  | "decode-error";

const statusLabels: Record<UiStatus, string> = {
  idle: "未连接",
  connecting: "连接中",
  reconnecting: "重连中",
  elevating: "切换 Root",
  streaming: "投屏中",
  disconnected: "已断开",
  error: "连接失败",
  "decode-error": "解码失败",
};

let devices: DeviceSummary[] = [];

function updateConnectionForm(): void {
  const wireless = !address.hidden;
  const selected = devices.find((device) => device.serial === deviceSelect.value);
  deviceRow.hidden = wireless;
  address.disabled = !wireless;
  devicesTab.setAttribute("aria-pressed", String(!wireless));
  wirelessTab.setAttribute("aria-pressed", String(wireless));
  overlayActionBtn.disabled = !wireless && selected?.state !== "device";
  connectHint.textContent = wireless ? "输入已配对设备的调试地址，默认端口 5555" :
    selected?.state === "device" ? selected.serial :
    selected?.state === "unauthorized" ? "请在手机上允许 USB 调试，然后刷新列表" :
    "用 USB 连接设备，开启 USB 调试后刷新列表";
}

function setDevices(list: DeviceSummary[], currentSerial?: string): void {
  devices = list;
  const previous = deviceSelect.value;
  const options = devices.map(({ name, serial, state }) =>
    new Option(state === "unauthorized" ? `${name}（待授权）` : name, serial)
  );
  deviceSelect.replaceChildren(...(options.length ? options : [new Option("未发现设备", "")]));
  deviceSelect.value = devices.find((device) => device.serial === previous)?.serial ??
    devices.find((device) => device.serial === currentSerial)?.serial ??
    devices.find((device) => device.state === "device")?.serial ?? devices[0]?.serial ?? "";
  deviceSelect.disabled = !devices.length;
  refreshBtn.disabled = false;
  updateConnectionForm();
}

function setStatus(status: UiStatus, extra?: string, mode?: string): void {
  const streaming = status === "streaming" && !!currentStream;
  const busy = status === "connecting" || status === "reconnecting" || status === "elevating";
  const label = statusLabels[status];
  statusChip.textContent = streaming && mode === "root" ? "投屏中 · Root" : label;
  statusChip.dataset.state = streaming ? "streaming" : busy ? "busy" :
    status === "error" || status === "decode-error" ? "error" : "idle";
  statusChip.title = extra || label;
  deviceLabel.textContent = streaming ? currentStream!.deviceName : "Scrcpy";
  deviceLabel.title = streaming ? `${currentStream!.deviceName} · ${currentStream!.serial}` : "";
  overlay.hidden = streaming;
  canvas.hidden = !streaming;
  controls.hidden = !streaming;
  connectBtn.hidden = !streaming;
  reconnectBtn.hidden = !currentStream;
  connectForm.hidden = busy;
  cancelBtn.hidden = !busy;
  overlayTitle.textContent = status === "idle" ? "连接 Android 设备" : label;
  overlayDetail.textContent = status === "idle" ? "" : extra ?? "";
  overlay.classList.toggle("busy", busy);
  updateConnectionForm();
}

function setConfigInputs(config: StreamStartPayload["config"]): void {
  fpsInput.value = String(config.maxFps);
  sizeInput.value = String(config.maxSize);
  bitrateInput.value = String(config.videoBitRate);
  videoBufferInput.value = String(config.videoBufferMs);
  videoBufferMs = config.videoBufferMs;
  codecInput.value = config.videoCodec;
  rootModeInput.value = config.rootMode ?? "auto";
  screenOffInput.checked = config.screenOffOnStart ?? true;
  keepActiveInput.checked = config.keepActive ?? true;
  flexDisplayInput.checked = config.flexDisplay ?? false;
  powerOffOnCloseInput.checked = config.powerOffOnClose ?? true;
  audioEnabledInput.checked = config.audioEnabled ?? false;
  adaptiveInput.checked = config.adaptiveQuality ?? true;
  updatePresetHighlight();
}

function updatePresetHighlight(): void {
  let matched = false;
  for (const button of presetButtons) {
    const preset = qualityPresets[button.dataset.preset ?? ""];
    const active =
      !!preset &&
      Number(fpsInput.value) === preset.maxFps &&
      Number(sizeInput.value) === preset.maxSize &&
      Number(bitrateInput.value) === preset.videoBitRate &&
      Number(videoBufferInput.value) === preset.videoBufferMs;
    button.setAttribute("aria-pressed", String(active));
    matched ||= active;
  }
  document.querySelector<HTMLElement>("#customQuality")!.hidden = matched;
}

function setDeviceScreenState(state: "on" | "off" | "unknown"): void {
  screenChip.hidden = state === "unknown";
  screenChip.textContent = state === "on" ? "真机亮屏" : "真机熄屏";
}

function setPage(page: "player" | "settings"): void {
  playerPage.classList.toggle("active", page === "player");
  settingsPage.classList.toggle("active", page === "settings");
  if (page === "settings") {
    resetWheel();
    saveStatus.textContent = currentStream ? "修改画质或设备行为将自动重连" : "";
    document.querySelector<HTMLButtonElement>("#backToPlayerBtn")!.focus();
  } else {
    (canvas.hidden ? document.querySelector<HTMLButtonElement>("#settingsBtn")! : canvas).focus();
  }
}

function disposeDecoder(): void {
  decoderWriter?.releaseLock();
  decoderWriter = undefined;
  if (decoder) {
    decoder.dispose();
    canvas.width = canvas.height = 0;
  }
  decoder = undefined;
  currentStream = undefined;
  videoWidth = videoHeight = 0;
  lastRendered = 0;
  lastFpsTick = performance.now();
  metrics.textContent = "— FPS";
  deviceSub.textContent = "";
  activePointerId = undefined;
  resetWheel();
  packetQueue.length = 0;
  decodeLoopRunning = false;
  droppedPackets = 0;
  firstQueuedPacketAt = 0;
  if (bufferTimer !== undefined) {
    window.clearTimeout(bufferTimer);
    bufferTimer = undefined;
  }
  if (flexResizeTimer !== undefined) {
    window.clearTimeout(flexResizeTimer);
    flexResizeTimer = undefined;
  }
  firstFrameNotified = false;
  congestionTicks = 0;
  lastFlexResize = { width: 0, height: 0 };
}

function updateCanvasLayout(): void {
  if (!currentStream) {
    return;
  }
  const { width, height } = screenStage.getBoundingClientRect();
  if (!width || !height) {
    return;
  }
  if (!currentStream.config.flexDisplay) {
    const ratio = videoWidth && videoHeight ? videoWidth / videoHeight : 9 / 16;
    canvas.style.width = `${Math.floor(Math.min(width, height * ratio))}px`;
    canvas.style.height = `${Math.floor(Math.min(height, width / ratio))}px`;
    return;
  }

  canvas.style.width = "100%";
  canvas.style.height = "100%";
  const nextWidth = Math.min(65535, Math.floor(width));
  const nextHeight = Math.min(65535, Math.floor(height));
  if (lastFlexResize.width === nextWidth && lastFlexResize.height === nextHeight) {
    return;
  }

  lastFlexResize = { width: nextWidth, height: nextHeight };
  if (flexResizeTimer !== undefined) {
    window.clearTimeout(flexResizeTimer);
  }
  flexResizeTimer = window.setTimeout(() => {
    flexResizeTimer = undefined;
    post({ type: "resize-display", width: nextWidth, height: nextHeight });
  }, 80);
}

new ResizeObserver(updateCanvasLayout).observe(screenStage);

function packetToMediaPacket(packet: VideoPacketPayload): ScrcpyMediaStreamPacket {
  const binary = new Uint8Array(packet.data);
  if (packet.type === "configuration") {
    return {
      type: "configuration",
      data: binary,
    };
  }

  return {
    type: "data",
    data: binary,
    keyframe: packet.keyframe,
    pts: packet.pts ? BigInt(packet.pts) : undefined,
  };
}

function startStream(payload: StreamStartPayload): void {
  disposeDecoder();
  currentStream = payload;
  videoBufferMs = payload.config.videoBufferMs;

  try {
    const renderer = WebGLVideoFrameRenderer.isSupported
      ? new WebGLVideoFrameRenderer(canvas)
      : new BitmapVideoFrameRenderer(canvas);
    decoder = new WebCodecsVideoDecoder({
      codec: payload.codecId as ScrcpyVideoCodecId,
      renderer,
    });
    decoderWriter = decoder.writable.getWriter();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    disposeDecoder();
    setStatus("decode-error", detail);
    post({ type: "decoder-error", detail });
    return;
  }

  const resize = ({ width, height }: { width: number; height: number }) => {
    if (currentStream !== payload || (width === videoWidth && height === videoHeight)) {
      return;
    }
    resetWheel();
    videoWidth = width;
    videoHeight = height;
    deviceSub.textContent = `${width} × ${height}`;
    updateCanvasLayout();
  };
  decoder.sizeChanged(resize);
  setStatus("streaming", payload.serial, payload.controlMode);
  resize(payload);
}

async function pumpDecoder(): Promise<void> {
  const writer = decoderWriter;
  if (decodeLoopRunning || !writer || !decoder) {
    return;
  }
  decodeLoopRunning = true;
  try {
    while (packetQueue.length && writer === decoderWriter) {
      await writer.write(packetToMediaPacket(packetQueue.shift()!));
    }
  } catch (error) {
    if (writer === decoderWriter) {
      const detail = error instanceof Error ? error.message : String(error);
      disposeDecoder();
      setStatus("decode-error", detail);
      post({ type: "decoder-error", detail });
    }
  } finally {
    if (writer === decoderWriter) {
      decodeLoopRunning = false;
    }
  }
}

function enqueueVideo(packet: VideoPacketPayload): void {
  if (!decoder) {
    return;
  }

  if (packetQueue.length === 0) {
    firstQueuedPacketAt = performance.now();
  }

  // Delta frames reference each other: dropping one corrupts every frame until
  // the next keyframe (black screen with ghost regions on movement). The only
  // safe catch-up point is a keyframe, which resets the decoder references —
  // when one arrives on an overflowing queue, everything older can be skipped.
  // Without a keyframe the queue must keep all packets; the decoder skips
  // rendering (framesSkipped) to catch up instead.
  if (packetQueue.length >= maxQueuedPackets && packet.type === "data" && packet.keyframe) {
    for (let i = packetQueue.length - 1; i >= 0; i -= 1) {
      if (packetQueue[i]?.type === "data") {
        packetQueue.splice(i, 1);
        droppedPackets += 1;
      }
    }
  }

  packetQueue.push(packet);
  const bufferedFor = performance.now() - firstQueuedPacketAt;
  if (videoBufferMs > 0 && bufferedFor < videoBufferMs) {
    if (bufferTimer === undefined) {
      bufferTimer = window.setTimeout(() => {
        bufferTimer = undefined;
        void pumpDecoder();
      }, Math.max(0, videoBufferMs - bufferedFor));
    }
    return;
  }
  void pumpDecoder();
}

function mapClientPoint(clientX: number, clientY: number): { x: number; y: number } | undefined {
  if (!currentStream || canvas.width === 0 || canvas.height === 0) {
    return undefined;
  }

  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) {
    return undefined;
  }

  const x = ((clientX - rect.left) / rect.width) * canvas.width;
  const y = ((clientY - rect.top) / rect.height) * canvas.height;
  return { x, y };
}

function mapPoint(event: PointerEvent): { x: number; y: number } | undefined {
  return mapClientPoint(event.clientX, event.clientY);
}

function sendPointer(phase: "down" | "move" | "up", event: PointerEvent): void {
  const point = mapPoint(event);
  if (!point) {
    return;
  }

  post({
    type: "pointer",
    phase,
    pointerId: event.pointerId,
    x: point.x,
    y: point.y,
    width: canvas.width,
    height: canvas.height,
    pressure: event.pressure || (phase === "up" ? 0 : 1),
    buttons: event.buttons,
  });
}

function sendSyntheticPointer(phase: "down" | "move" | "up", point: { x: number; y: number }): void {
  post({
    type: "pointer",
    phase,
    pointerId: -20,
    x: point.x,
    y: point.y,
    width: canvas.width,
    height: canvas.height,
    pressure: phase === "up" ? 0 : 1,
    buttons: phase === "up" ? 0 : 1,
  });
}

function resetWheel(): void {
  if (wheelFrame !== undefined) {
    window.cancelAnimationFrame(wheelFrame);
    wheelFrame = undefined;
  }
  if (swipeTimer !== undefined) {
    window.clearTimeout(swipeTimer);
    swipeTimer = undefined;
  }
  if (swipePoint && currentStream) {
    sendSyntheticPointer("up", swipePoint);
  }
  swipePoint = undefined;
  suppressHorizontalUntil = 0;
  verticalWheelActive = false;
  wheelX = wheelY = 0;
}

function swipeHorizontally(point: { x: number; y: number }, direction: number): void {
  suppressHorizontalUntil = performance.now() + 850;
  const inset = Math.max(2, Math.round(canvas.width * 0.015));
  const distance = Math.min(canvas.width - inset * 2, Math.round(canvas.width * 0.6));
  const startX = direction > 0
    ? Math.min(canvas.width - inset, Math.max(point.x, inset + distance))
    : Math.max(inset, Math.min(point.x, canvas.width - inset - distance));
  const y = Math.max(canvas.height * 0.18, Math.min(canvas.height * 0.82, point.y));
  swipePoint = { x: startX, y };
  sendSyntheticPointer("down", swipePoint);

  const steps = [0.42, 0.82, 1];
  let index = 0;
  const step = () => {
    if (!swipePoint) {
      return;
    }
    if (index === steps.length) {
      sendSyntheticPointer("up", swipePoint);
      swipePoint = undefined;
      swipeTimer = undefined;
      return;
    }
    swipePoint = { x: startX - direction * distance * steps[index++], y };
    sendSyntheticPointer("move", swipePoint);
    swipeTimer = window.setTimeout(step, index === steps.length ? 10 : 8);
  };
  swipeTimer = window.setTimeout(step, 6);
}

function handleWheel(event: WheelEvent): void {
  if (event.ctrlKey || event.metaKey || !currentStream || canvas.hidden) {
    return;
  }
  event.preventDefault();
  if (activePointerId !== undefined || swipePoint) {
    return;
  }

  const { deltaMode, deltaX, deltaY } = event;
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY) || (!deltaX && !deltaY)) {
    return;
  }
  const point = mapClientPoint(event.clientX, event.clientY);
  if (!point) {
    return;
  }
  if (document.activeElement !== canvas) {
    canvas.focus({ preventScroll: true });
  }
  const now = performance.now();
  if (now - lastWheelAt > wheelGestureGapMs) {
    verticalWheelActive = false;
    wheelX = wheelY = 0;
  }
  lastWheelAt = now;

  // A trackpad gesture can carry noise on the other axis, including during momentum.
  if (now < suppressHorizontalUntil && Math.abs(deltaX) > Math.abs(deltaY) * 0.35) {
    return;
  }
  const scale = deltaMode === WheelEvent.DOM_DELTA_LINE ? wheelPixelsPerStep / 3 :
    deltaMode === WheelEvent.DOM_DELTA_PAGE ? wheelPixelsPerStep * maxWheelStepsPerFrame :
    deltaX === 0 && deltaY % 120 === 0 ? wheelPixelsPerStep / 120 : 1;
  wheelY += deltaY * scale;
  if (!verticalWheelActive) {
    wheelX += deltaX * scale;
    const absX = Math.abs(wheelX);
    const absY = Math.abs(wheelY);
    if (absX > absY * 1.25) {
      if (absX >= 48 && absY <= absX * 0.35) {
        swipeHorizontally(point, Math.sign(wheelX));
        wheelX = wheelY = 0;
      }
      return;
    }
  }

  if (wheelFrame !== undefined || Math.abs(wheelY) < wheelThresholdPx) {
    return;
  }
  verticalWheelActive = true;
  wheelFrame = window.requestAnimationFrame(() => {
    wheelFrame = undefined;
    const delta = wheelY;
    wheelY = 0;
    if (Math.abs(delta) < wheelThresholdPx || document.activeElement !== canvas) {
      return;
    }
    // Native scroll units are independent of the sidebar and video resolutions.
    const steps = -delta / wheelPixelsPerStep;
    post({
      type: "scroll",
      x: point.x,
      y: point.y,
      width: canvas.width,
      height: canvas.height,
      scrollX: 0,
      scrollY: Math.max(-maxWheelStepsPerFrame, Math.min(maxWheelStepsPerFrame, steps)),
    });
  });
}

canvas.addEventListener("pointerdown", (event) => {
  resetWheel();
  if (event.button === 2) {
    event.preventDefault();
    post({ type: "key", key: "back" });
    return;
  }
  event.preventDefault();
  canvas.focus();
  activePointerId = event.pointerId;
  canvas.setPointerCapture(event.pointerId);
  sendPointer("down", event);
});

canvas.addEventListener("pointermove", (event) => {
  if (activePointerId !== event.pointerId) {
    return;
  }
  event.preventDefault();
  sendPointer("move", event);
});

canvas.addEventListener("pointerup", (event) => {
  if (activePointerId !== event.pointerId) {
    return;
  }
  event.preventDefault();
  sendPointer("up", event);
  activePointerId = undefined;
});

canvas.addEventListener("pointercancel", (event) => {
  if (activePointerId !== event.pointerId) {
    return;
  }
  event.preventDefault();
  sendPointer("up", event);
  activePointerId = undefined;
});

canvas.addEventListener("contextmenu", (event) => {
  event.preventDefault();
});

canvas.addEventListener("wheel", handleWheel, { passive: false });
window.addEventListener("blur", resetWheel);

function handleKeyboardEvent(event: KeyboardEvent, action: "down" | "up"): void {
  if (!currentStream || !playerPage.classList.contains("active") || document.activeElement !== canvas) {
    return;
  }

  const target = event.target;
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    return;
  }

  // Paste host clipboard on Ctrl/Cmd+V or Shift+Insert; the extension sets the
  // device clipboard and pastes there, so the key itself must not go through.
  const primaryModifier = event.ctrlKey || event.metaKey;
  if (
    (primaryModifier && !event.altKey && !event.shiftKey && event.code === "KeyV") ||
    (event.shiftKey && !primaryModifier && !event.altKey && event.code === "Insert")
  ) {
    event.preventDefault();
    if (action === "down" && !event.repeat) {
      post({ type: "clipboard-paste" });
    }
    return;
  }

  const uhidEnabled = currentStream.config.uhidKeyboard !== false;
  const special = specialKeyboardMap[event.key];
  const isPlainText =
    !uhidEnabled &&
    action === "down" &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    event.key.length === 1 &&
    !special;

  if (isPlainText) {
    event.preventDefault();
    post({ type: "keyboard-text", text: event.key });
    return;
  }

  event.preventDefault();
  post({
    type: "keyboard-event",
    action,
    key: special ?? event.key,
    code: event.code,
    repeat: event.repeat,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
    shiftKey: event.shiftKey,
    metaKey: event.metaKey,
  });
}

canvas.addEventListener("keydown", (event) => {
  handleKeyboardEvent(event, "down");
});

canvas.addEventListener("keyup", (event) => {
  handleKeyboardEvent(event, "up");
});

// Release all UHID keys when focus leaves the canvas so nothing stays "held".
canvas.addEventListener("blur", () => {
  resetWheel();
  if (currentStream) {
    post({ type: "keyboard-reset" });
  }
});

document.querySelector<HTMLButtonElement>("#settingsBtn")!.addEventListener("click", () => {
  setPage("settings");
});

connectBtn.addEventListener("click", () => post({ type: "disconnect" }));
cancelBtn.addEventListener("click", () => post({ type: "disconnect" }));

devicesTab.addEventListener("click", () => {
  address.hidden = true;
  updateConnectionForm();
});

wirelessTab.addEventListener("click", () => {
  address.hidden = false;
  updateConnectionForm();
  address.focus();
});

deviceSelect.addEventListener("change", updateConnectionForm);
refreshBtn.addEventListener("click", () => {
  refreshBtn.disabled = true;
  setStatus("idle");
  post({ type: "refresh-devices" });
});

connectForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (overlayActionBtn.disabled) {
    return;
  }
  overlayActionBtn.disabled = true;
  if (address.hidden) {
    post({ type: "connect-device", serial: deviceSelect.value });
  } else {
    post({ type: "connect-address", address: address.value.trim() });
  }
});

document.querySelector<HTMLButtonElement>("#backToPlayerBtn")!.addEventListener("click", () => {
  setPage("player");
});

reconnectBtn.addEventListener("click", () => {
  setPage("player");
  post({ type: "reconnect" });
});

document.querySelector<HTMLButtonElement>("#backBtn")!.addEventListener("click", () => {
  post({ type: "key", key: "back" });
});

document.querySelector<HTMLButtonElement>("#homeBtn")!.addEventListener("click", () => {
  post({ type: "key", key: "home" });
});

document.querySelector<HTMLButtonElement>("#tasksBtn")!.addEventListener("click", () => {
  post({ type: "key", key: "appSwitch" });
});

document.querySelector<HTMLButtonElement>("#powerBtn")!.addEventListener("click", () => {
  post({ type: "key", key: "power" });
});

function applySettings(): void {
  for (const input of [fpsInput, sizeInput, bitrateInput, videoBufferInput]) {
    if (!input.validity.valid) {
      settingsPage.querySelector("details")!.open = true;
      input.reportValidity();
      return;
    }
  }
  applyBtn.disabled = true;
  saveStatus.textContent = "正在保存…";
  post({
    type: "apply-config",
    config: {
      maxFps: fpsInput.valueAsNumber,
      maxSize: sizeInput.valueAsNumber,
      videoBitRate: bitrateInput.valueAsNumber,
      videoBufferMs: videoBufferInput.valueAsNumber,
      videoCodec: codecInput.value as "h264" | "h265" | "av1",
      rootMode: rootModeInput.value as "auto" | "always" | "never",
      screenOffOnStart: screenOffInput.checked,
      keepActive: keepActiveInput.checked,
      flexDisplay: flexDisplayInput.checked,
      powerOffOnClose: powerOffOnCloseInput.checked,
      audioEnabled: audioEnabledInput.checked,
      adaptiveQuality: adaptiveInput.checked,
    },
  });
}

applyBtn.addEventListener("click", applySettings);
settingsPage.addEventListener("input", () => {
  updatePresetHighlight();
  saveStatus.textContent = "有未应用的更改";
});

for (const button of presetButtons) {
  button.addEventListener("click", () => {
    const preset = qualityPresets[button.dataset.preset ?? ""];
    if (!preset) {
      return;
    }
    fpsInput.value = String(preset.maxFps);
    sizeInput.value = String(preset.maxSize);
    bitrateInput.value = String(preset.videoBitRate);
    videoBufferInput.value = String(preset.videoBufferMs);
    updatePresetHighlight();
    saveStatus.textContent = "有未应用的更改";
  });
}

window.addEventListener("message", (event: MessageEvent<ExtensionToWebviewMessage>) => {
  const message = event.data;
  switch (message.type) {
    case "state":
      if (message.status in statusLabels && (message.status !== "streaming" || decoder)) {
        setStatus(message.status as UiStatus, message.detail, message.mode);
      }
      return;
    case "settings-saved":
      applyBtn.disabled = false;
      saveStatus.textContent = message.error ? `保存失败：${message.error}` : "已保存";
      return;
    case "config":
      setConfigInputs(message.config);
      return;
    case "stream-start":
      startStream(message.payload);
      return;
    case "stream-stop":
      disposeDecoder();
      setDeviceScreenState("unknown");
      setStatus("disconnected", message.detail);
      return;
    case "video":
      enqueueVideo(message.packet);
      return;
    case "video-batch":
      for (const packet of message.packets) {
        enqueueVideo(packet);
      }
      return;
    case "devices":
      setDevices(message.devices, message.currentSerial);
      return;
    case "device-screen":
      setDeviceScreenState(message.state);
      return;
    case "error":
      setStatus("error", message.message);
      return;
  }
});

// Report which codecs this webview's WebCodecs can decode so the extension can
// avoid starting the server with an undecodable codec (e.g. H.265 without HEVC support).
async function probeCodecSupport(): Promise<void> {
  const probe = async (codec: string): Promise<boolean> => {
    try {
      if (typeof VideoDecoder === "undefined") {
        return false;
      }
      const result = await VideoDecoder.isConfigSupported({
        codec,
        codedWidth: 1280,
        codedHeight: 720,
      });
      return result.supported === true;
    } catch {
      return false;
    }
  };
  const [h264, h265, av1] = await Promise.all([
    probe("avc1.42E01F"),
    probe("hev1.1.6.L120.90"),
    probe("av01.0.05M.08"),
  ]);
  post({ type: "codec-support", codecs: { h264, h265, av1 } });
}

// Sustained queue backlog means the transport or decoder cannot keep up with the
// current stream settings; report it so the extension can step quality down.
let congestionTicks = 0;
let lastCongestionReportAt = 0;
window.setInterval(() => {
  if (!decoder || !currentStream) {
    congestionTicks = 0;
    return;
  }
  const rendered = decoder.framesRendered;
  if (!firstFrameNotified && rendered > 0) {
    firstFrameNotified = true;
    post({ type: "video-ready" });
  }
  const tick = performance.now();
  const fps = Math.round(((rendered - lastRendered) * 1000) / (tick - lastFpsTick));
  metrics.textContent = `${fps} FPS`;
  metrics.title = `已显示 ${rendered} 帧 · 跳过 ${decoder.framesSkipped} 帧 · 丢弃 ${droppedPackets} 包`;
  lastFpsTick = tick;
  lastRendered = rendered;
  congestionTicks = packetQueue.length >= 8 ? congestionTicks + 1 : 0;
  if (congestionTicks < 3) {
    return;
  }
  congestionTicks = 0;
  const now = Date.now();
  if (now - lastCongestionReportAt < 30000) {
    return;
  }
  lastCongestionReportAt = now;
  post({
    type: "congestion",
    queuedPackets: packetQueue.length,
    bufferedMs: Math.round(performance.now() - firstQueuedPacketAt),
  });
}, 1000);

post({ type: "ready" });
void probeCodecSupport();
setStatus("idle");
setDeviceScreenState("unknown");
