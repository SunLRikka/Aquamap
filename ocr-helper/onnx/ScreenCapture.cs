using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using OpenCvSharp;

internal static class ScreenCapture
{
    internal static Mat Read(int x, int y, int width, int height)
    {
        // Electron 传入物理像素。切到线程级 PMv2，仅在截屏期间关闭 DPI 坐标虚拟化。
        nint previousDpi = SetThreadDpiAwarenessContext(-4);
        try { return ReadPhysical(x, y, width, height); }
        finally { if (previousDpi != 0) SetThreadDpiAwarenessContext(previousDpi); }
    }

    private static GameClient PhysicalGameClient()
    {
        nint window = GetForegroundWindow();
        if (window == 0 || GetWindowThreadProcessId(window, out uint processId) == 0)
            throw new InvalidOperationException("No foreground game window");
        using var process = Process.GetProcessById((int)processId);
        if (!process.ProcessName.Equals("EscapeFromTarkov", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Game is not in the foreground");
        var origin = new ScreenPoint();
        if (!GetClientRect(window, out var client) || !ClientToScreen(window, ref origin) ||
            client.Right < 320 || client.Bottom < 240 || GetForegroundWindow() != window)
            throw new InvalidOperationException("Game client region is unavailable");
        return new GameClient(origin.X, origin.Y, client.Right, client.Bottom);
    }

    internal static GameClient GetGameClient()
    {
        nint previousDpi = SetThreadDpiAwarenessContext(-4);
        try { return PhysicalGameClient(); }
        finally { if (previousDpi != 0) SetThreadDpiAwarenessContext(previousDpi); }
    }

    internal static Mat ReadRaidRegion(Func<int, int, Rect> bounds, int referenceHeight = 0)
    {
        nint previousDpi = SetThreadDpiAwarenessContext(-4);
        try
        {
            var client = PhysicalGameClient();
            var box = bounds(client.Width, client.Height);
            var crop = ReadPhysical(client.X + box.X, client.Y + box.Y, box.Width, box.Height);
            if (referenceHeight == 0 || referenceHeight == client.Height) return crop;
            using (crop)
            {
                // Scale against the original client height, never the cropped panel height.
                var normalized = bounds(ScaleRaidDimension(client.Width, referenceHeight, client.Height), referenceHeight);
                return ResizeRaidHud(crop, normalized);
            }
        }
        finally { if (previousDpi != 0) SetThreadDpiAwarenessContext(previousDpi); }
    }

    internal static Mat ResizeRaidHud(Mat crop, Rect normalized)
    {
        if (crop.Width == normalized.Width && crop.Height == normalized.Height) return crop.Clone();
        var resized = new Mat();
        Cv2.Resize(crop, resized, new Size(normalized.Width, normalized.Height),
            interpolation: crop.Height > normalized.Height ? InterpolationFlags.Area : InterpolationFlags.Linear);
        return resized;
    }

    internal static int ScaleRaidDimension(int length, int height, int referenceHeight) =>
        Math.Max(1, (int)Math.Round((double)length * height / referenceHeight, MidpointRounding.AwayFromZero));

    private static Mat ReadPhysical(int x, int y, int width, int height)
    {
        var left = GetSystemMetrics(76); // SM_XVIRTUALSCREEN
        var top = GetSystemMetrics(77);
        var right = left + GetSystemMetrics(78);
        var bottom = top + GetSystemMetrics(79);
        int sx = Math.Max(x, left), sy = Math.Max(y, top);
        int w = (int)Math.Max(0, Math.Min((long)x + width, right) - sx);
        int h = (int)Math.Max(0, Math.Min((long)y + height, bottom) - sy);
        if ((long)width * height > 100_000_000) throw new ArgumentException("screen region too large");
        if (w == 0 || h == 0) return new Mat(height, width, MatType.CV_8UC3, Scalar.All(0));

        nint desktop = GetDC(0), memory = 0, bitmap = 0, previous = 0;
        if (desktop == 0) throw new Win32Exception();
        try
        {
            memory = CreateCompatibleDC(desktop);
            if (memory == 0) throw new Win32Exception();
            var info = new BitmapInfoHeader { Size = 40, Width = w, Height = -h, Planes = 1, BitCount = 32 };
            bitmap = CreateDIBSection(desktop, ref info, 0, out var pixels, 0, 0);
            if (bitmap == 0) throw new Win32Exception();
            previous = SelectObject(memory, bitmap);
            if (previous == 0 || previous == -1 || !BitBlt(memory, 0, 0, w, h, desktop, sx, sy, 0x00CC0020))
                throw new Win32Exception();
            GdiFlush();
            using var source = Mat.FromPixelData(h, w, MatType.CV_8UC4, pixels, w * 4L);
            using var bgr = new Mat();
            Cv2.CvtColor(source, bgr, ColorConversionCodes.BGRA2BGR);
            var output = new Mat();
            try
            {
                int dx = sx - x, dy = sy - y;
                Cv2.CopyMakeBorder(bgr, output, dy, height - dy - h, dx, width - dx - w, BorderTypes.Constant);
                return output;
            }
            catch { output.Dispose(); throw; }
        }
        finally
        {
            if (previous != 0 && previous != -1) SelectObject(memory, previous);
            if (bitmap != 0) DeleteObject(bitmap);
            if (memory != 0) DeleteDC(memory);
            ReleaseDC(0, desktop);
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct BitmapInfoHeader
    {
        public uint Size;
        public int Width, Height;
        public ushort Planes, BitCount;
        public uint Compression, SizeImage;
        public int XPelsPerMeter, YPelsPerMeter;
        public uint ClrUsed, ClrImportant;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ScreenPoint { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    private struct ClientRect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] private static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(nint window, out uint processId);
    [DllImport("user32.dll")] private static extern bool GetClientRect(nint window, out ClientRect rect);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(nint window, ref ScreenPoint point);
    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] private static extern nint SetThreadDpiAwarenessContext(nint context);
    [DllImport("user32.dll", SetLastError = true)] private static extern nint GetDC(nint window);
    [DllImport("user32.dll")] private static extern int ReleaseDC(nint window, nint dc);
    [DllImport("gdi32.dll", SetLastError = true)] private static extern nint CreateCompatibleDC(nint dc);
    [DllImport("gdi32.dll", SetLastError = true)] private static extern nint CreateDIBSection(nint dc, ref BitmapInfoHeader info, uint usage, out nint pixels, nint section, uint offset);
    [DllImport("gdi32.dll", SetLastError = true)] private static extern nint SelectObject(nint dc, nint obj);
    [DllImport("gdi32.dll", SetLastError = true)] private static extern bool BitBlt(nint target, int x, int y, int width, int height, nint source, int sx, int sy, uint rasterOperation);
    [DllImport("gdi32.dll")] private static extern bool GdiFlush();
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(nint obj);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(nint dc);
}
