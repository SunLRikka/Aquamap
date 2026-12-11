using Clipper2Lib;
using Microsoft.ML.OnnxRuntime;
using OpenCvSharp;

internal static class DbDetector
{
    private const int MinSide = 64;
    private const int MaxSide = 4000;
    private const int MaxCandidates = 1000;
    private const float PixelThreshold = 0.3f;
    private const double BoxThreshold = 0.6;
    private const double UnclipRatio = 1.5;

    internal static List<Point2f[]> Read(InferenceSession session, Mat image)
    {
        using var padded = new Mat();
        Mat source = image;
        if (image.Height + image.Width < 64)
        {
            Cv2.CopyMakeBorder(image, padded, 0, Math.Max(0, 32 - image.Height),
                0, Math.Max(0, 32 - image.Width), BorderTypes.Constant);
            source = padded;
        }
        double scale = Math.Max(1, MinSide / (double)Math.Min(source.Height, source.Width));
        int height = (int)(source.Height * scale), width = (int)(source.Width * scale);
        if (Math.Max(width, height) > MaxSide)
        {
            scale = MaxSide / (double)Math.Max(width, height);
            height = (int)(height * scale);
            width = (int)(width * scale);
        }
        height = Math.Max(32, (int)Math.Round(height / 32d) * 32);
        width = Math.Max(32, (int)Math.Round(width / 32d) * 32);
        using var resized = new Mat();
        Cv2.Resize(source, resized, new Size(width, height), interpolation: InterpolationFlags.Linear);
        float[] data = new float[3 * height * width];
        OcrEngine.FillTensor(resized, data, 0, width, detection: true);
        using var input = OrtValue.CreateTensorValueFromMemory(data, [1, 3, height, width]);
        using var options = new RunOptions();
        using var outputs = session.Run(options, session.InputNames, [input], session.OutputNames);
        var output = outputs.First();
        var shape = output.GetTensorTypeAndShape().Shape;
        if (shape.Length != 4 || shape[0] != 1 || shape[1] != 1)
            throw new InvalidDataException("unexpected DB output shape");
        return PostProcess(output.GetTensorDataAsSpan<float>(), (int)shape[3], (int)shape[2], image.Size());
    }

    private static unsafe List<Point2f[]> PostProcess(ReadOnlySpan<float> values, int width, int height, Size original)
    {
        using var binary = new Mat(height, width, MatType.CV_8UC1);
        byte* pixels = binary.DataPointer;
        for (int i = 0; i < values.Length; i++) pixels[i] = values[i] > PixelThreshold ? (byte)255 : (byte)0;
        Cv2.FindContours(binary, out Point[][] contours, out _, RetrievalModes.List, ContourApproximationModes.ApproxSimple);
        var boxes = new List<Point2f[]>();
        double xScale = original.Width / (double)width, yScale = original.Height / (double)height;
        fixed (float* ptr = values)
        {
            using var map = Mat.FromPixelData(height, width, MatType.CV_32FC1, (nint)ptr);
            foreach (var contour in contours.Take(MaxCandidates))
            {
                var box = Corners(Cv2.MinAreaRect(contour), out float shortSide);
                if (shortSide < 3 || Score(map, box) < BoxThreshold) continue;
                var expanded = Unclip(box);
                if (expanded.Length < 3) continue;
                box = Corners(Cv2.MinAreaRect(expanded), out shortSide);
                if (shortSide < 5) continue;
                for (int i = 0; i < box.Length; i++)
                {
                    box[i].X = Math.Clamp((int)Math.Round(box[i].X * xScale), 0, original.Width);
                    box[i].Y = Math.Clamp((int)Math.Round(box[i].Y * yScale), 0, original.Height);
                }
                boxes.Add(box);
            }
        }
        // PaddleX SortQuadBoxes：先按第一点 (y, x)，同一行按 x 局部换序。
        boxes = boxes.OrderBy(box => box[0].Y).ThenBy(box => box[0].X).ToList();
        for (int i = 1; i < boxes.Count; i++)
        {
            for (int j = i; j > 0; j--)
            {
                var next = boxes[j];
                var prev = boxes[j - 1];
                if (Math.Abs(next[0].Y - prev[0].Y) >= 10 || next[0].X >= prev[0].X) break;
                (boxes[j - 1], boxes[j]) = (next, prev);
            }
        }
        return boxes;
    }

    internal static Point2f[] Corners(RotatedRect rectangle, out float shortSide)
    {
        shortSide = Math.Min(rectangle.Size.Width, rectangle.Size.Height);
        var points = rectangle.Points().OrderBy(p => p.X).ToArray();
        var (topLeft, bottomLeft) = points[1].Y > points[0].Y ? (points[0], points[1]) : (points[1], points[0]);
        var (topRight, bottomRight) = points[3].Y > points[2].Y ? (points[2], points[3]) : (points[3], points[2]);
        return [topLeft, topRight, bottomRight, bottomLeft];
    }

    private static Point2f[] Unclip(Point2f[] box)
    {
        double perimeter = Cv2.ArcLength(box, true);
        if (perimeter <= 0) return [];
        double distance = Cv2.ContourArea(box) * UnclipRatio / perimeter;
        var path = new Path64(box.Select(p => new Point64((long)p.X, (long)p.Y)));
        var offset = new ClipperOffset(arcTolerance: 0.25);
        offset.AddPath(path, JoinType.Round, EndType.Polygon);
        var result = new Paths64();
        offset.Execute(distance, result);
        return result.SelectMany(p => p).Select(p => new Point2f(p.X, p.Y)).ToArray();
    }

    private static double Score(Mat map, Point2f[] box)
    {
        int left = Math.Clamp((int)Math.Floor(box.Min(p => p.X)), 0, map.Width - 1);
        int right = Math.Clamp((int)Math.Ceiling(box.Max(p => p.X)), 0, map.Width - 1);
        int top = Math.Clamp((int)Math.Floor(box.Min(p => p.Y)), 0, map.Height - 1);
        int bottom = Math.Clamp((int)Math.Ceiling(box.Max(p => p.Y)), 0, map.Height - 1);
        using var mask = new Mat(bottom - top + 1, right - left + 1, MatType.CV_8UC1, Scalar.All(0));
        Point[] polygon = box.Select(p => new Point((int)(p.X - left), (int)(p.Y - top))).ToArray();
        Cv2.FillPoly(mask, [polygon], Scalar.All(1));
        using var region = new Mat(map, new Rect(left, top, mask.Width, mask.Height));
        return Cv2.Mean(region, mask).Val0;
    }
}
