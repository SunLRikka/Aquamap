using Microsoft.ML.OnnxRuntime;
using OpenCvSharp;

internal sealed class OcrEngine : IDisposable
{
    private const int RecHeight = 48;
    private const int RecBaseWidth = 320;
    private const int RecMaxWidth = 3200;
    private const int RecBatch = 6;
    private readonly InferenceSession detector, recognizer;
    private readonly string[] alphabet;

    internal OcrEngine(string directory)
    {
        Cv2.SetNumThreads(1);
        // CTC 第 0 类为空白，末尾为空格，与 PaddleX BaseRecLabelDecode 一致。
        alphabet = ["", .. File.ReadAllLines(Path.Combine(directory, "ppocrv5_dict.txt")), " "];
        using var options = new SessionOptions
        {
            IntraOpNumThreads = 4,
            InterOpNumThreads = 1,
            GraphOptimizationLevel = GraphOptimizationLevel.ORT_ENABLE_ALL,
        };
        options.AddSessionConfigEntry("session.intra_op.allow_spinning", "0");
        detector = new InferenceSession(File.ReadAllBytes(Path.Combine(directory, "det.onnx")), options);
        try { recognizer = new InferenceSession(File.ReadAllBytes(Path.Combine(directory, "rec.onnx")), options); }
        catch { detector.Dispose(); throw; }
    }

    public void Dispose()
    {
        recognizer.Dispose();
        detector.Dispose();
    }

    internal IReadOnlyList<OcrLine> Read(Mat bgr, int originX, int originY, bool preferLeft)
    {
        if (bgr.Empty()) return [];
        double scale = preferLeft ? 3 : bgr.Width >= 1200 ? 0.7 : bgr.Width >= 700 ? 1.5 : 3;
        using var scaled = LanczosResize.Apply(bgr, (int)(bgr.Width * scale), (int)(bgr.Height * scale));
        // 旧 PIL.convert("RGB") -> ndarray；PaddleX 的 BGR reader 直接返回 ndarray。
        // 在填张量时倒序读取 OpenCV 的 BGR 字节，检测与识别保持相同的实际输入。
        var boxes = DbDetector.Read(detector, scaled);
        var crops = new List<(int Index, Mat Image)>();
        try
        {
            for (int i = 0; i < boxes.Count; i++)
            {
                var crop = Warp(scaled, boxes[i]);
                if (crop is not null) crops.Add((i, crop));
            }
            var result = new OcrLine?[boxes.Count];
            foreach (var batch in crops.OrderBy(c => (double)c.Image.Width / c.Image.Height).Chunk(RecBatch))
            {
                var reads = Recognize(batch.Select(c => c.Image).ToArray());
                for (int j = 0; j < batch.Length; j++)
                {
                    var (text, confidence) = reads[j];
                    if (text.Length == 0) continue;
                    var box = boxes[batch[j].Index].Select(p => new[]
                    {
                        originX + Math.Clamp((int)Math.Round(p.X * bgr.Width / (double)scaled.Width), 0, bgr.Width - 1),
                        originY + Math.Clamp((int)Math.Round(p.Y * bgr.Height / (double)scaled.Height), 0, bgr.Height - 1),
                    }).ToArray();
                    result[batch[j].Index] = new OcrLine(text, confidence, box);
                }
            }
            var lines = result.OfType<OcrLine>();
            if (preferLeft) lines = lines.OrderBy(line => line.Box.Min(point => point[0]));
            return lines.ToArray();
        }
        finally { foreach (var crop in crops) crop.Image.Dispose(); }
    }

    private static Mat? Warp(Mat image, Point2f[] points)
    {
        // PaddleX 先把 DB 映射得到的整数四点重新拟合为最小外接矩形，再透视裁剪。
        points = DbDetector.Corners(Cv2.MinAreaRect(points.Select(p => new Point((int)p.X, (int)p.Y))), out _);
        static float Distance(Point2f a, Point2f b)
        {
            float dx = a.X - b.X, dy = a.Y - b.Y;
            return MathF.Sqrt(dx * dx + dy * dy);
        }
        int width = (int)Math.Max(Distance(points[0], points[1]), Distance(points[2], points[3]));
        int height = (int)Math.Max(Distance(points[0], points[3]), Distance(points[1], points[2]));
        if (width == 0 || height == 0) return null;
        using var transform = Cv2.GetPerspectiveTransform(points,
            [new(0, 0), new(width, 0), new(width, height), new(0, height)]);
        var output = new Mat();
        try
        {
            Cv2.WarpPerspective(image, output, transform, new Size(width, height), InterpolationFlags.Cubic, BorderTypes.Replicate);
            if (height / (double)width >= 1.5) Cv2.Rotate(output, output, RotateFlags.Rotate90Counterclockwise);
            return output;
        }
        catch { output.Dispose(); throw; }
    }

    private (string Text, float Confidence)[] Recognize(Mat[] crops)
    {
        int[] widths = crops.Select(c => Math.Min(RecMaxWidth,
            Math.Max(RecBaseWidth, (int)(RecHeight * ((double)c.Width / c.Height))))).ToArray();
        int batchWidth = widths.Max();
        float[] data = new float[crops.Length * 3 * RecHeight * batchWidth];
        for (int i = 0; i < crops.Length; i++)
        {
            var crop = crops[i];
            int width = Math.Min(widths[i], (int)Math.Ceiling(RecHeight * ((double)crop.Width / crop.Height)));
            using var resized = new Mat();
            Cv2.Resize(crop, resized, new Size(width, RecHeight), interpolation: InterpolationFlags.Linear);
            FillTensor(resized, data, i * 3 * RecHeight * batchWidth, batchWidth, detection: false);
        }
        using var input = OrtValue.CreateTensorValueFromMemory(data, [crops.Length, 3, RecHeight, batchWidth]);
        using var options = new RunOptions();
        using var outputs = recognizer.Run(options, recognizer.InputNames, [input], recognizer.OutputNames);
        var output = outputs[0];
        var shape = output.GetTensorTypeAndShape().Shape;
        int steps = checked((int)shape[1]), classes = checked((int)shape[2]);
        if (shape.Length != 3 || shape[0] != crops.Length || classes != alphabet.Length)
            throw new InvalidDataException("unexpected CTC output shape or dictionary length");
        var scores = output.GetTensorDataAsSpan<float>();
        var result = new (string Text, float Confidence)[crops.Length];
        for (int i = 0; i < result.Length; i++)
        {
            var text = new System.Text.StringBuilder();
            int previous = -1, count = 0;
            float sum = 0;
            for (int step = 0; step < steps; step++)
            {
                var row = scores.Slice((i * steps + step) * classes, classes);
                int index = 0;
                for (int c = 1; c < classes; c++) if (row[c] > row[index]) index = c;
                if (index != 0 && index != previous)
                {
                    text.Append(alphabet[index]);
                    sum += row[index];
                    count++;
                }
                previous = index;
            }
            result[i] = (text.ToString().Trim(), count == 0 ? 0 : sum / count);
        }
        return result;
    }

    private static readonly float[][] Normalization = BuildNormalization();

    private static float[][] BuildNormalization()
    {
        double[] means = [0.485, 0.456, 0.406], stds = [0.229, 0.224, 0.225];
        var tables = new float[4][];
        for (int c = 0; c < tables.Length; c++)
        {
            tables[c] = new float[256];
            for (int v = 0; v < 256; v++) tables[c][v] = c == 3
                ? (v / 255f - 0.5f) / 0.5f : v * (float)(1.0 / 255 / stds[c]) + (float)(-means[c] / stds[c]);
        }
        return tables;
    }

    internal static unsafe void FillTensor(Mat image, float[] data, int offset, int stride, bool detection)
    {
        int width = image.Width, height = image.Height;
        long step = image.Step();
        int plane = height * stride;
        var red = Normalization[detection ? 0 : 3];
        var green = Normalization[detection ? 1 : 3];
        var blue = Normalization[detection ? 2 : 3];
        for (int y = 0; y < height; y++)
        {
            byte* pixel = image.DataPointer + y * step;
            int start = offset + y * stride;
            for (int x = 0; x < width; x++, pixel += 3)
            {
                int index = start + x;
                data[index] = red[pixel[2]];
                data[index + plane] = green[pixel[1]];
                data[index + 2 * plane] = blue[pixel[0]];
            }
        }
    }
}
