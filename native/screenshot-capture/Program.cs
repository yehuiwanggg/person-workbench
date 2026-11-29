using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace PersonWorkbench.ScreenshotCapture
{
    /// <summary>
    /// 一个只做“抓当前桌面”的小 helper。
    ///
    /// Electron 通过 stdin 发二进制请求，helper 用 Windows GDI 抓指定物理像素区域，
    /// 再把 PNG 通过 stdout 返回。它不创建窗口、不注册快捷键、不保存临时文件；
    /// 快捷键、覆盖层、标注和剪贴板仍由 Electron 负责。
    /// </summary>
    internal static class Program
    {
        private static readonly byte[] RequestMagic = Encoding.ASCII.GetBytes("PWREQ001");
        private static readonly byte[] ResponseMagic = Encoding.ASCII.GetBytes("PWIMG001");

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [DllImport("shcore.dll")]
        private static extern int SetProcessDpiAwareness(int value);

        private static void Main()
        {
            // 先声明 per-monitor DPI 感知，再抓屏；否则混合缩放屏会拿到错误坐标系。
            try
            {
                if (SetProcessDpiAwareness(2) != 0) SetProcessDPIAware();
            }
            catch
            {
                SetProcessDPIAware();
            }

            try
            {
                using (Stream input = Console.OpenStandardInput())
                using (var reader = new BinaryReader(input, Encoding.UTF8))
                using (Stream output = Console.OpenStandardOutput())
                using (var writer = new BinaryWriter(output, Encoding.UTF8))
                {
                    byte[] magic = reader.ReadBytes(RequestMagic.Length);
                    if (!MagicEquals(magic, RequestMagic)) throw new InvalidDataException("bad request magic");
                    int count = reader.ReadInt32();
                    if (count <= 0 || count > 16) throw new InvalidDataException("invalid display count");

                    var captures = new CaptureResult[count];
                    for (int i = 0; i < count; i += 1)
                    {
                        int idLength = reader.ReadInt32();
                        if (idLength <= 0 || idLength > 256) throw new InvalidDataException("invalid display id");
                        string id = Encoding.UTF8.GetString(reader.ReadBytes(idLength));
                        int x = reader.ReadInt32();
                        int y = reader.ReadInt32();
                        int width = reader.ReadInt32();
                        int height = reader.ReadInt32();
                        if (width <= 0 || height <= 0 || width > 20000 || height > 20000)
                            throw new InvalidDataException("invalid capture rectangle");
                        captures[i] = Capture(id, x, y, width, height);
                    }

                    writer.Write(ResponseMagic);
                    writer.Write(captures.Length);
                    foreach (CaptureResult capture in captures)
                    {
                        byte[] id = Encoding.UTF8.GetBytes(capture.Id);
                        writer.Write(id.Length);
                        writer.Write(id);
                        writer.Write(capture.Width);
                        writer.Write(capture.Height);
                        writer.Write(capture.Png.Length);
                        writer.Write(capture.Png);
                    }
                    writer.Flush();
                }
            }
            catch (Exception error)
            {
                try
                {
                    Console.Error.WriteLine(error.Message);
                    Console.Error.Flush();
                }
                catch
                {
                    // stderr 不可用时仍返回非零退出码。
                }
                Environment.Exit(1);
            }
        }

        private static CaptureResult Capture(string id, int x, int y, int width, int height)
        {
            using (var bitmap = new Bitmap(width, height, PixelFormat.Format32bppArgb))
            {
                using (Graphics graphics = Graphics.FromImage(bitmap))
                {
                    // GDI 默认只抓屏幕 DC；先保证与桌面一致，CaptureBlt 在某些
                    // .NET Framework 版本会被判定为非法枚举值，失败时由 Electron
                    // 回退到 desktopCapturer。
                    graphics.CopyFromScreen(
                        x,
                        y,
                        0,
                        0,
                        new Size(width, height),
                        CopyPixelOperation.SourceCopy);
                }
                using (var png = new MemoryStream())
                {
                    bitmap.Save(png, ImageFormat.Png);
                    return new CaptureResult(id, width, height, png.ToArray());
                }
            }
        }

        private static bool MagicEquals(byte[] actual, byte[] expected)
        {
            if (actual.Length != expected.Length) return false;
            for (int i = 0; i < actual.Length; i += 1)
            {
                if (actual[i] != expected[i]) return false;
            }
            return true;
        }

        private sealed class CaptureResult
        {
            public CaptureResult(string id, int width, int height, byte[] png)
            {
                Id = id;
                Width = width;
                Height = height;
                Png = png;
            }

            public string Id { get; private set; }
            public int Width { get; private set; }
            public int Height { get; private set; }
            public byte[] Png { get; private set; }
        }
    }
}