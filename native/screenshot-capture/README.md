# ScreenshotCapture helper

Electron 截图的原生抓屏 helper。它只负责“抓一帧当前桌面”，不注册快捷键、不创建覆盖层、不保存文件。

## 协议

Electron 通过 stdin 发送二进制请求，helper 通过 stdout 返回 PNG：

请求：

```
magic "PWREQ001" (8 bytes)
int32 count
for each:
  int32 idLength
  utf8 id
  int32 x, y, width, height   // 物理像素
```

响应：

```
magic "PWIMG001" (8 bytes)
int32 count
for each:
  int32 idLength
  utf8 id
  int32 width, height
  int32 pngLength
  png bytes
```

helper 以 per-monitor DPI aware 运行；Electron 把 `display.bounds/size` 乘 `scaleFactor` 后传入。进程只抓请求里的矩形，不读取 Electron 状态。

## 构建

```powershell
npm run build:native
npm run test:native
```

生成 `bin/ScreenshotCapture.exe`，依赖 Windows 自带的 .NET Framework 4.8，不需要额外安装 .NET SDK。`test:native` 只抓 320×240 区域验证协议和 PNG，不依赖 Electron。

## 限制

- 使用 GDI `CopyFromScreen`，不是 Windows Graphics Capture；受保护内容/HDR/特殊合成窗口可能抓成黑色，失败时 Electron 会回退 `desktopCapturer`。
- 目前只验证单显示器 2560×1440；混合 DPI 多屏尚未验证。
- 不做窗口枚举；窗口高亮仍由 Electron 的 PowerShell 枚举补充，会晚于首帧显示。
- 仅 Windows x64。