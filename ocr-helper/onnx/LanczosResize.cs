using OpenCvSharp;

// Pillow 的 Image.LANCZOS 为三瓣、可分离的重采样。缩小时按比例扩大滤波范围。
// 逐方向使用 22 位定点权重、舍入与截断，保留旧路径的 8 位中间结果。
internal static class LanczosResize
{
    private const int Precision = 22;
    private const int Half = 1 << (Precision - 1);
    private readonly record struct Kernel(int Start, int[] Weights);

    internal static Mat Apply(Mat input, int width, int height)
    {
        using var horizontal = input.Width == width ? null : Pass(input, width, false);
        var intermediate = horizontal ?? input;
        return intermediate.Height == height ? intermediate.Clone() : Pass(intermediate, height, true);
    }

    private static Kernel[] BuildKernels(int input, int output)
    {
        double scale = (double)input / output, filterScale = Math.Max(1, scale);
        double support = 3 * filterScale, inverse = 1 / filterScale;
        var kernels = new Kernel[output];
        for (int i = 0; i < output; i++)
        {
            double center = (i + 0.5) * scale;
            int start = Math.Max(0, (int)(center - support + 0.5));
            int end = Math.Min(input, (int)(center + support + 0.5));
            var weights = new double[end - start];
            double sum = 0;
            for (int j = 0; j < weights.Length; j++)
            {
                double x = (start + j - center + 0.5) * inverse;
                weights[j] = x >= -3 && x < 3 ? Sinc(x) * Sinc(x / 3) : 0;
                sum += weights[j];
            }
            kernels[i] = new Kernel(start, weights.Select(w => (int)Math.Round(w / sum * (1 << Precision),
                MidpointRounding.AwayFromZero)).ToArray());
        }
        return kernels;
    }

    private static double Sinc(double x)
    {
        if (x == 0) return 1;
        double angle = x * Math.PI;
        return Math.Sin(angle) / angle;
    }

    private static unsafe Mat Pass(Mat input, int size, bool vertical)
    {
        int width = vertical ? input.Width : size;
        int height = vertical ? size : input.Height;
        var kernels = BuildKernels(vertical ? input.Height : input.Width, size);
        var output = new Mat(height, width, MatType.CV_8UC3);
        try
        {
            long step = input.Step();
            byte* source = input.DataPointer;
            for (int y = 0; y < height; y++)
            {
                byte* target = output.DataPointer + y * output.Step();
                for (int x = 0; x < width; x++)
                {
                    var kernel = kernels[vertical ? y : x];
                    byte* pixel = source + (vertical ? kernel.Start * step + x * 3 : y * step + kernel.Start * 3);
                    long stride = vertical ? step : 3;
                    int a = Half, b = Half, c = Half;
                    foreach (int weight in kernel.Weights)
                    {
                        a += pixel[0] * weight;
                        b += pixel[1] * weight;
                        c += pixel[2] * weight;
                        pixel += stride;
                    }
                    *target++ = Clip(a);
                    *target++ = Clip(b);
                    *target++ = Clip(c);
                }
            }
            return output;
        }
        catch { output.Dispose(); throw; }
    }

    private static byte Clip(int value) => (byte)Math.Clamp(value >> Precision, 0, 255);
}
