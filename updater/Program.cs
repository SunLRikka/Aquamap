using System.Diagnostics;
using System.Text.Json;
using System.Text.RegularExpressions;

// 主进程先退出，再由用户数据目录里的独立副本替换安装文件。
const string rollbackPrefix = ".sunmap-update-rollback-";
try
{
    if (args.Length is 2 or 3 && args[0] == "--prune-legacy-empty-dirs")
        return PruneLegacyEmptyDirs(args[1], args.Length == 3 && args[2] == "--retire-ocr");
    return Run(args, rollbackPrefix);
}
catch (Exception e)
{
    Log("更新终止：" + e.Message);
    return 2;
}

static int Run(string[] args, string rollbackPrefix)
{
    if (args.Length != 2 || args[0] != "--plan") return 1;
    var planPath = Path.GetFullPath(args[1]);
    EnsureNoReparse(planPath);
    using var planFile = File.Open(planPath, FileMode.Open, FileAccess.Read, FileShare.Delete);
    var plan = JsonSerializer.Deserialize<Plan>(planFile,
        new JsonSerializerOptions { PropertyNameCaseInsensitive = true }) ?? throw new IOException("更新计划为空");
    var target = Path.TrimEndingDirectorySeparator(Path.GetFullPath(plan.TargetDir));
    var stage = Path.TrimEndingDirectorySeparator(Path.GetFullPath(plan.StagingDir));
    var keep = new HashSet<string>(plan.Keep, StringComparer.OrdinalIgnoreCase) { "SunMap_data", "Aquamap_data", "tarkov-offline-map-temp" };
    if (!Directory.Exists(stage) || !Directory.Exists(target) ||
        !string.Equals(Path.GetDirectoryName(planPath), Path.GetDirectoryName(stage), StringComparison.OrdinalIgnoreCase) ||
        !string.Equals(Path.GetFileName(planPath), "plan.json", StringComparison.OrdinalIgnoreCase) ||
        !string.Equals(Path.GetFileName(stage), "staging", StringComparison.OrdinalIgnoreCase) ||
        string.Equals(target, stage, StringComparison.OrdinalIgnoreCase) || IsChild(stage, target) ||
        (IsChild(target, stage) && !new[] { "SunMap_data", "Aquamap_data" }.Any(dir =>
            string.Equals(stage, Path.Combine(target, dir, "updates", "staging"), StringComparison.OrdinalIgnoreCase))))
        throw new IOException("暂存目录或计划位置不安全");
    EnsureNoReparse(stage);
    EnsureNoReparse(target);

    if (plan.WaitPid > 0)
    {
        Process? parent;
        try { parent = Process.GetProcessById(plan.WaitPid); }
        catch (ArgumentException) { parent = null; }
        using (parent)
            if (parent != null && !parent.WaitForExit(60_000)) throw new IOException("等待主进程退出超时");
    }

    // 先校验完整计划。执行器在主进程退出后复查，以免路径发生变化。
    string Destination(string rel) => SafeJoin(target, rel, keep, rollbackPrefix);
    var write = plan.Write.Select(rel => (Source: SafeJoin(stage, rel, keep, rollbackPrefix), Dest: Destination(rel))).ToList();
    var remove = plan.Remove.Select(Destination).ToList();
    var dirs = plan.RemoveDirs.Select(Destination).ToList();
    var resources = Path.Combine(target, "resources");
    var changedPaths = write.Select(file => file.Dest).Concat(remove).ToList();
    var launch = string.IsNullOrEmpty(plan.Launch) ? null : Destination(plan.Launch);
    if (write.Count == 0 || changedPaths.Distinct(StringComparer.OrdinalIgnoreCase).Count() != changedPaths.Count ||
        write.Any(file => !File.Exists(file.Source)) || dirs.Any(dir => !IsChild(resources, dir)) ||
        (launch != null && !write.Any(file => string.Equals(file.Dest, launch, StringComparison.OrdinalIgnoreCase))))
        throw new IOException("更新计划的文件或空目录不完整");

    Log($"开始更新 {plan.Version}，写入 {write.Count}，移除 {remove.Count}，清理空目录 {dirs.Count}");
    var rollback = Path.Combine(target, rollbackPrefix + Guid.NewGuid().ToString("N"));
    var copy = Path.Combine(rollback, "incoming");
    var undo = new List<(string Dest, string? Backup)>();
    var createdDirs = new List<string>();
    Directory.CreateDirectory(rollback);

    void Stash(string dest)
    {
        var backup = Path.Combine(rollback, "old", Path.GetRelativePath(target, dest));
        Directory.CreateDirectory(Path.GetDirectoryName(backup)!);
        File.Move(dest, backup);
        undo.Add((dest, backup));
    }

    void EnsureParent(string dir)
    {
        if (Directory.Exists(dir)) return;
        EnsureParent(Path.GetDirectoryName(dir)!);
        Directory.CreateDirectory(dir);
        createdDirs.Add(dir);
    }

    try
    {
        foreach (var file in write)
        {
            EnsureNoReparse(file.Source);
            EnsureNoReparse(file.Dest);
            // 先复制到安装盘，再移动到目标，避免写入失败时在旧路径上留下半份文件。
            File.Copy(file.Source, copy);
            EnsureParent(Path.GetDirectoryName(file.Dest)!);
            var hadOldFile = File.Exists(file.Dest);
            if (hadOldFile) Stash(file.Dest);
            File.Move(copy, file.Dest);
            if (!hadOldFile) undo.Add((file.Dest, null));
        }
        foreach (var dest in remove)
        {
            EnsureNoReparse(dest);
            if (File.Exists(dest)) Stash(dest);
        }
    }
    catch (Exception e)
    {
        Log("替换失败，尝试恢复旧文件：" + e.Message);
        var restored = true;
        for (int i = undo.Count - 1; i >= 0; i--)
        {
            var entry = undo[i];
            try
            {
                EnsureNoReparse(entry.Dest);
                File.Delete(entry.Dest);
                if (entry.Backup != null) File.Move(entry.Backup, entry.Dest);
            }
            catch (Exception error)
            {
                restored = false;
                Log($"恢复失败 {entry.Dest}，备份 {entry.Backup}：{error.Message}");
            }
        }
        for (int i = createdDirs.Count - 1; i >= 0; i--) PruneEmptyDir(createdDirs[i]);
        if (restored)
        {
            Cleanup(() => Directory.Delete(rollback, recursive: true));
            Relaunch(launch, target);
        }
        else Log("旧版恢复不完整，备份保留于 " + rollback);
        return 3;
    }

    foreach (var dir in dirs.OrderByDescending(dir => dir.Length)) PruneEmptyDir(dir);
    Cleanup(() => Directory.Delete(rollback, recursive: true));
    Cleanup(() => Directory.Delete(stage, recursive: true));
    Cleanup(() => File.Delete(planPath));
    Relaunch(launch, target);
    Log("更新完成");
    return 0;
}

static bool IsChild(string parent, string child)
{
    var prefix = Path.EndsInDirectorySeparator(parent) ? parent : parent + Path.DirectorySeparatorChar;
    return child.Length > prefix.Length && child.StartsWith(prefix, StringComparison.OrdinalIgnoreCase);
}

static string SafeJoin(string root, string rel, HashSet<string> keep, string rollbackPrefix)
{
    var parts = (rel ?? "").Replace('\\', '/').Split('/');
    if (parts.Any(part => part.Length == 0 || part.EndsWith('.') || part.EndsWith(' ') ||
        part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || part.IndexOfAny(":<>\"|?*".ToCharArray()) >= 0 ||
        Regex.IsMatch(part, @"^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)|~[0-9]+(?:\.|$)", RegexOptions.IgnoreCase)) ||
        keep.Contains(parts[0]) || parts[0].StartsWith(".aquamap-update-rollback-", StringComparison.OrdinalIgnoreCase) ||
        parts[0].StartsWith(".sunmap_data.import-", StringComparison.OrdinalIgnoreCase) || parts[0].StartsWith(rollbackPrefix, StringComparison.OrdinalIgnoreCase))
        throw new IOException("路径不安全或受保护：" + rel);
    var full = Path.GetFullPath(Path.Combine(root, Path.Combine(parts)));
    if (!IsChild(root, full)) throw new IOException("路径不在目标目录中：" + rel);
    EnsureNoReparse(full);
    return full;
}

static void EnsureNoReparse(string full)
{
    var parents = new Stack<string>();
    for (string? item = full; item != null; item = Path.GetDirectoryName(item)) parents.Push(item);
    foreach (var item in parents)
    {
        FileAttributes attributes;
        try { attributes = File.GetAttributes(item); }
        catch (FileNotFoundException) { continue; }
        catch (DirectoryNotFoundException) { continue; }
        if (attributes.HasFlag(FileAttributes.ReparsePoint)) throw new IOException("拒绝重解析点：" + item);
    }
}

// 旧执行器删过文件后还会留下空树。只清理固定的旧资源根，不跟进重解析点。
static int PruneLegacyEmptyDirs(string resourcesDir, bool retireLegacyOcr)
{
    var resources = Path.GetFullPath(resourcesDir);
    var removed = new List<string>();
    var errors = new List<string>();
    void Prune(string dir)
    {
        try
        {
            EnsureNoReparse(dir);
            if (!Directory.Exists(dir)) return;
            foreach (var child in Directory.EnumerateDirectories(dir)) Prune(child);
            if (Directory.EnumerateFileSystemEntries(dir).Any()) return;
            Directory.Delete(dir); // 非递归，若有新文件出现则保留目录。
            removed.Add(Path.GetRelativePath(resources, dir).Replace('\\', '/'));
        }
        catch (Exception e) { errors.Add(e.Message); }
    }
    Prune(Path.Combine(resources, "app.asar.unpacked", "data"));
    if (retireLegacyOcr)
    {
        Prune(Path.Combine(resources, "paddle_ocr"));
        Prune(Path.Combine(resources, "paddle_ocr_models"));
    }
    Console.Write(JsonSerializer.Serialize(new { removed, errors }));
    return 0;
}

static void PruneEmptyDir(string dir) => Cleanup(() =>
{
    EnsureNoReparse(dir);
    if (Directory.Exists(dir) && !Directory.EnumerateFileSystemEntries(dir).Any()) Directory.Delete(dir);
});

static void Cleanup(Action action)
{
    try { action(); }
    catch (Exception e) { Log("清理失败：" + e.Message); }
}

static void Relaunch(string? exe, string target)
{
    if (exe == null || !File.Exists(exe)) return;
    try
    {
        EnsureNoReparse(exe);
        var psi = new ProcessStartInfo(exe)
        {
            WorkingDirectory = target,
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden,
        };
        psi.Environment.Remove("ELECTRON_RUN_AS_NODE");
        using var child = Process.Start(psi);
        Log("已启动 pid=" + (child?.Id ?? -1));
    }
    catch (Exception e) { Log("启动失败：" + e.Message); }
}

static void Log(string msg)
{
    var line = DateTime.Now.ToString("HH:mm:ss.fff") + " " + msg + Environment.NewLine;
    try { File.AppendAllText(Path.Combine(AppContext.BaseDirectory, "updater.log"), line); } catch { }
    Console.Write(line);
}

sealed class Plan
{
    public string StagingDir { get; set; } = "";
    public string TargetDir { get; set; } = "";
    public List<string> Write { get; set; } = new();
    public List<string> Remove { get; set; } = new();
    public List<string> RemoveDirs { get; set; } = new();
    public List<string> Keep { get; set; } = new();
    public int WaitPid { get; set; }
    public string? Launch { get; set; }
    public string? Version { get; set; }
}
