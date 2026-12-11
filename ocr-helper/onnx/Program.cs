using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using OpenCvSharp;

Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
const string EndMark = "__OCR_END__";

OcrEngine engine;
try
{
    engine = new OcrEngine(AppContext.BaseDirectory);
}
catch (Exception ex)
{
    Console.Error.WriteLine($"MODEL_LOAD_FAIL: {ex.GetType().Name}: {ex.Message}");
    Emit("OCR_ERROR: model load failed", args.Length == 0);
    return 1;
}

using (engine)
{
    if (args.Length > 0)
    {
        var command = args[0].Equals("f", StringComparison.OrdinalIgnoreCase) ||
            args[0].Equals("file", StringComparison.OrdinalIgnoreCase)
            ? (args.Length >= 2 ? $"f \"{args[1]}\" {string.Join(' ', args.Skip(2))}" : "f")
            : string.Join(' ', args);
        Emit(Handle(command.Trim()), false);
        return 0;
    }

    Console.Error.WriteLine("ready");
    Console.Error.Flush();
    while (Console.ReadLine() is { } input)
    {
        var command = input.Trim();
        if (command.Length == 0) continue;
        if (command.Equals("quit", StringComparison.OrdinalIgnoreCase) ||
            command.Equals("exit", StringComparison.OrdinalIgnoreCase) ||
            command.Equals("q", StringComparison.OrdinalIgnoreCase)) break;
        Emit(Handle(command), true);
    }
}
return 0;

void Emit(string text, bool framed)
{
    Console.Out.WriteLine(text);
    if (framed) Console.Out.WriteLine(EndMark);
    Console.Out.Flush();
}

string Handle(string command)
{
    // JSON 单行请求：{"file":"…","box":[x,y,w,h]} 或 {"screen":[x,y,w,h]}。
    // 输出仍以同一个哨兵结束。文件结果的四点坐标相对于裁剪前的图片。
    bool json = command.StartsWith('{');
    try
    {
        string? file = null;
        int[]? box = null;
        bool screen;
        if (json)
        {
            using var document = JsonDocument.Parse(command);
            var root = document.RootElement;
            if (root.TryGetProperty("raidScreen", out var raidRegion))
            {
                var bounds = ParseJsonBox(raidRegion);
                if (bounds.Any(n => n < 0 || n > 10_000) || bounds[0] + bounds[2] > 10_000 ||
                    bounds[1] + bounds[3] > 10_000 || bounds[2] < 100 || bounds[3] < 100)
                    throw new ArgumentException("Invalid raid screen region");
                var captureFile = root.GetProperty("captureFile").GetString();
                if (string.IsNullOrEmpty(captureFile)) throw new ArgumentException("Missing raid crop output path");
                using var crop = ScreenCapture.ReadRaidRegion(bounds);
                if (!Cv2.ImEncode(".png", crop, out var data)) throw new InvalidOperationException("Could not encode raid crop");
                using (var output = new FileStream(captureFile, FileMode.CreateNew, FileAccess.Write)) output.Write(data);
                var rows = engine.Read(crop, 0, 0, false);
                return JsonSerializer.Serialize(new OcrReply(string.Join('\n', rows.Select(row => row.Text)), rows), OcrJson.Default.OcrReply);
            }
            bool hasFile = root.TryGetProperty("file", out var fileNode);
            screen = root.TryGetProperty("screen", out var screenNode);
            if (hasFile == screen) throw new ArgumentException("need exactly one of file or screen");
            if (screen) box = ParseJsonBox(screenNode);
            else
            {
                file = fileNode.GetString();
                if (string.IsNullOrEmpty(file)) throw new ArgumentException("need file path");
                if (root.TryGetProperty("box", out var boxNode)) box = ParseJsonBox(boxNode);
            }
        }
        else
        {
            var words = Regex.Split(command, @"\s+");
            screen = words[0].ToLowerInvariant() is not ("f" or "file");
            if (screen)
            {
                if (words.Length < 4) throw new ArgumentException("need x y w h");
                if (!TryParseBox(words.Take(4), out box)) throw new ArgumentException("bad args");
            }
            else
            {
                var rest = command[words[0].Length..].Trim();
                var tail = Regex.Match(rest, @"^(?<path>.+?)\s+(?<n>-?[0-9]+)\s+(?<n>-?[0-9]+)\s+(?<n>-?[0-9]+)\s+(?<n>-?[0-9]+)$");
                if (tail.Success && TryParseBox(tail.Groups["n"].Captures.Select(c => c.Value), out box))
                    rest = tail.Groups["path"].Value;
                file = rest.Trim().Trim('"');
                if (file.Length == 0) throw new ArgumentException("need file path");
            }
        }

        using var image = screen
            ? ScreenCapture.Read(box![0], box[1], Math.Max(8, box[2]), Math.Max(8, box[3]))
            : Cv2.ImDecode(File.ReadAllBytes(file!), ImreadModes.Color | ImreadModes.IgnoreOrientation);
        if (image.Empty()) throw new InvalidDataException("image decode failed");
        int originX = screen ? box![0] : 0, originY = screen ? box![1] : 0;
        using var region = screen || box is null ? null : CropFile(image, box, out originX, out originY);
        var lines = engine.Read(region ?? image, originX, originY, screen);
        string text = string.Join('\n', lines.Select(line => line.Text));
        return json ? JsonSerializer.Serialize(new OcrReply(text, lines), OcrJson.Default.OcrReply) : text;
    }
    catch (Exception ex)
    {
        string message = ex.Message.Replace('\r', ' ').Replace('\n', ' ');
        return json ? JsonSerializer.Serialize(new OcrFailure(message), OcrJson.Default.OcrFailure)
            : $"OCR_ERROR: {ex.GetType().Name}: {message}";
    }
}

static Mat CropFile(Mat image, int[] box, out int x, out int y)
{
    x = Math.Max(0, box[0]);
    y = Math.Max(0, box[1]);
    if (x > image.Width || y > image.Height) throw new ArgumentException("crop is outside image");
    int width = Math.Min(image.Width - x, Math.Max(1, box[2]));
    int height = Math.Min(image.Height - y, Math.Max(1, box[3]));
    return width == 0 || height == 0 ? new Mat() : new Mat(image, new Rect(x, y, width, height));
}

static int[] ParseJsonBox(JsonElement value)
{
    if (value.ValueKind != JsonValueKind.Array || value.GetArrayLength() != 4)
        throw new ArgumentException("box must be [x,y,w,h]");
    return value.EnumerateArray().Select(n => n.GetInt32()).ToArray();
}

static bool TryParseBox(IEnumerable<string> values, out int[]? box)
{
    box = new int[4];
    int i = 0;
    foreach (string value in values)
    {
        if (int.TryParse(value, out box[i++])) continue;
        box = null;
        return false;
    }
    return true;
}

internal sealed record OcrLine(string Text, float Confidence, int[][] Box);
internal sealed record OcrReply(string Text, IReadOnlyList<OcrLine> Lines);
internal sealed record OcrFailure(string Error);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(OcrReply))]
[JsonSerializable(typeof(OcrFailure))]
internal partial class OcrJson : JsonSerializerContext;
