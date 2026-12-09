using System.IO;
using System.Text.Json;
using HaruEnglishPet.Models;

namespace HaruEnglishPet.Services;

public class StorageService
{
    public const int CurrentVocabVersion = 8;

    public static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        WriteIndented = true
    };

    public string DataDir { get; }
    public string KnowledgeDir { get; }

    private string SettingsPath => Path.Combine(DataDir, "settings.json");
    private string WeakWordsPath => Path.Combine(DataDir, "weak_words.json");
    private string StatsPath => Path.Combine(DataDir, "study_stats.json");
    private string VocabProgressPath => Path.Combine(DataDir, "vocab_progress.json");

    public StorageService()
    {
        DataDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
            "HaruEnglishPet"
        );
        KnowledgeDir = Path.Combine(DataDir, "knowledge_packs");
        Directory.CreateDirectory(DataDir);
        Directory.CreateDirectory(KnowledgeDir);
        RunVocabMigrationIfNeeded();
        EnsureBuiltInVocabBooks();
    }

    private readonly object _ioLock = new();

    private string ReadFileLocked(string path)
    {
        lock (_ioLock)
        {
            return File.ReadAllText(path);
        }
    }

    private void WriteAtomicLocked(string path, string content)
    {
        lock (_ioLock)
        {
            var tmp = $"{path}.{Environment.CurrentManagedThreadId}.tmp";
            File.WriteAllText(tmp, content);
            File.Move(tmp, path, overwrite: true);
        }
    }

    public AppSettings LoadSettings()
    {
        if (!File.Exists(SettingsPath))
        {
            var defaults = new AppSettings { VocabVersion = CurrentVocabVersion };
            SaveSettings(defaults);
            return defaults;
        }
        try
        {
            var json = ReadFileLocked(SettingsPath);
            return JsonSerializer.Deserialize<AppSettings>(json, JsonOptions)
                ?? new AppSettings { VocabVersion = CurrentVocabVersion };
        }
        catch
        {
            return new AppSettings { VocabVersion = CurrentVocabVersion };
        }
    }

    public void SaveSettings(AppSettings settings)
    {
        if (settings.VocabVersion < CurrentVocabVersion)
            settings.VocabVersion = CurrentVocabVersion;
        WriteAtomicLocked(SettingsPath, JsonSerializer.Serialize(settings, JsonOptions));
    }

    public List<WeakWord> LoadWeakWords()
    {
        if (!File.Exists(WeakWordsPath)) return new List<WeakWord>();
        try
        {
            var json = ReadFileLocked(WeakWordsPath);
            return JsonSerializer.Deserialize<List<WeakWord>>(json, JsonOptions) ?? new List<WeakWord>();
        }
        catch
        {
            return new List<WeakWord>();
        }
    }

    public void SaveWeakWords(List<WeakWord> words)
    {
        WriteAtomicLocked(WeakWordsPath, JsonSerializer.Serialize(words, JsonOptions));
    }

    public StudyStats LoadStats()
    {
        if (!File.Exists(StatsPath))
        {
            var stats = new StudyStats { TodayDate = DateTime.Now.ToString("yyyy-MM-dd") };
            SaveStats(stats);
            return stats;
        }
        try
        {
            var json = ReadFileLocked(StatsPath);
            var stats = JsonSerializer.Deserialize<StudyStats>(json, JsonOptions) ?? new StudyStats();
            var today = DateTime.Now.ToString("yyyy-MM-dd");
            if (stats.TodayDate != today)
            {
                stats.TodayDate = today;
                stats.TodayStudySeconds = 0;
                SaveStats(stats);
            }
            return stats;
        }
        catch
        {
            return new StudyStats();
        }
    }

    public void SaveStats(StudyStats stats)
    {
        WriteAtomicLocked(StatsPath, JsonSerializer.Serialize(stats, JsonOptions));
    }

    public VocabProgressStore LoadVocabProgress()
    {
        if (!File.Exists(VocabProgressPath))
        {
            return new VocabProgressStore { DailyDate = DateTime.Now.ToString("yyyy-MM-dd") };
        }
        try
        {
            var json = ReadFileLocked(VocabProgressPath);
            var store = JsonSerializer.Deserialize<VocabProgressStore>(json, JsonOptions) ?? new VocabProgressStore();
            store.DailyQueue ??= new List<string>();
            var itemsCi = new Dictionary<string, WordProgress>(StringComparer.OrdinalIgnoreCase);
            if (store.Items != null)
            {
                foreach (var kv in store.Items)
                    itemsCi[kv.Key] = kv.Value;
            }
            store.Items = itemsCi;
            var logsCi = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);
            if (store.DailyStudyLogs != null)
            {
                foreach (var kv in store.DailyStudyLogs)
                    logsCi[kv.Key] = kv.Value;
            }
            store.DailyStudyLogs = logsCi;
            return store;
        }
        catch
        {
            return new VocabProgressStore { DailyDate = DateTime.Now.ToString("yyyy-MM-dd") };
        }
    }

    public void SaveVocabProgress(VocabProgressStore store)
    {
        store.DailyQueue ??= new List<string>();
        store.Items ??= new Dictionary<string, WordProgress>(StringComparer.OrdinalIgnoreCase);
        store.DailyStudyLogs ??= new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);
        WriteAtomicLocked(VocabProgressPath, JsonSerializer.Serialize(store, JsonOptions));
    }

    private sealed record BuiltInBookMeta(
        string BookId,
        string FileName,
        string Name,
        string Description,
        string Level,
        string Category,
        int KnownCount,
        int Order);

    private static readonly BuiltInBookMeta[] BuiltInCatalog =
    {
        new("primary", "primary.json", "小学核心词", "人教版小学英语全阶段核心词汇（开源词库清洗）", "Primary", "basic", 819, 1),
        new("junior", "junior.json", "初中核心词", "初中英语核心大纲词库（开源词库清洗）", "Junior", "basic", 1987, 2),
        new("senior", "senior.json", "高中核心词", "高中英语核心大纲词库（开源词库清洗）", "Senior", "basic", 3743, 3),
        new("cet4", "cet4.json", "大学四级 CET-4", "大学英语四级核心高频词库（开源词库清洗）", "CET-4", "college", 4544, 4),
        new("cet6", "cet6.json", "大学六级 CET-6", "大学英语六级核心高频词库（开源词库清洗）", "CET-6", "college", 3991, 5),
        new("kaoyan", "kaoyan.json", "考研核心词", "全国硕士研究生入学考试英语大纲词库（开源词库清洗）", "Kaoyan", "college", 5047, 6),
        new("toefl", "toefl.json", "托福 TOEFL", "托福 iBT 全量核心高频词库，含音标、词性、学科分类与双语例句。", "TOEFL", "abroad", 4264, 7),
        new("ielts", "ielts.json", "雅思 IELTS", "雅思学术与高频核心词库（开源词库清洗）", "IELTS", "abroad", 3427, 8),
        new("blender", "blender.json", "Blender 3D 界面与操作", "Blender 3D 建模/材质/渲染常用菜单、操作与快捷键图鉴。", "Blender", "software", 380, 9),
        new("antigravity", "antigravity.json", "Antigravity 界面与命令", "Antigravity 编程工作流、斜杠命令与面板术语图鉴。", "Antigravity", "software", 164, 10),
        new("dev_compiler", "dev_compiler.json", "编程与编译高频词", "编译器报错、终端命令行、Git 与调试高频工程术语。", "Dev", "software", 181, 11)
    };

    private static readonly Dictionary<string, BuiltInBookMeta> BuiltInCatalogMap =
        BuiltInCatalog.ToDictionary(m => m.BookId, StringComparer.OrdinalIgnoreCase);

    public List<KnowledgePack> LoadAllKnowledgePacks()
    {
        var packs = new List<KnowledgePack>();
        foreach (var file in Directory.GetFiles(KnowledgeDir, "*.json"))
        {
            try
            {
                var json = File.ReadAllText(file);
                var pack = JsonSerializer.Deserialize<KnowledgePack>(json, JsonOptions);
                if (pack != null)
                {
                    if (BuiltInCatalogMap.ContainsKey(pack.Id) || BuiltInCatalogMap.ContainsKey(pack.BookId))
                        pack.BuiltIn = true;
                    NormalizePack(pack);
                    pack.EntryCount = pack.Entries.Count;
                    pack.LazyUnloaded = false;
                    packs.Add(pack);
                }
            }
            catch
            {
                // Skip invalid files gracefully
            }
        }
        return SortPacks(packs);
    }

    /// <summary>
    /// Ultra-fast metadata-only pack summaries (<3KB, 0 built-in file I/O) for instant Settings startup.
    /// Full word entries are loaded asynchronously only when the user enters Vocab Hub.
    /// </summary>
    public List<KnowledgePack> LoadKnowledgePackSummaries(IEnumerable<string>? enabledBookIds)
    {
        var enabledSet = new HashSet<string>(
            (enabledBookIds ?? Array.Empty<string>())
                .Where(id => !string.IsNullOrWhiteSpace(id))
                .Select(id => id.Trim()),
            StringComparer.OrdinalIgnoreCase);

        var packs = new List<KnowledgePack>();
        var handledIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var meta in BuiltInCatalog)
        {
            handledIds.Add(meta.BookId);
            packs.Add(new KnowledgePack
            {
                Id = meta.BookId,
                BookId = meta.BookId,
                Name = meta.Name,
                Description = meta.Description,
                Level = meta.Level,
                Category = meta.Category,
                BuiltIn = true,
                Enabled = enabledSet.Contains(meta.BookId),
                EntryCount = meta.KnownCount,
                LazyUnloaded = true,
                Entries = new List<KnowledgeEntry>()
            });
        }

        // Include custom packs (small user files)
        foreach (var file in Directory.GetFiles(KnowledgeDir, "*.json"))
        {
            var stem = Path.GetFileNameWithoutExtension(file);
            if (handledIds.Contains(stem)) continue;
            try
            {
                var json = File.ReadAllText(file);
                var pack = JsonSerializer.Deserialize<KnowledgePack>(json, JsonOptions);
                if (pack != null)
                {
                    NormalizePack(pack);
                    pack.EntryCount = pack.Entries.Count;
                    pack.LazyUnloaded = false;
                    packs.Add(pack);
                }
            }
            catch { }
        }

        return SortPacks(packs);
    }

    /// <summary>
    /// Lazy-loading pack loader: only deserializes full entries for enabled built-in books (and custom packs).
    /// Disabled built-in books return lightweight metadata stubs with 0 entry memory.
    /// </summary>
    public List<KnowledgePack> LoadKnowledgePacksLazy(IEnumerable<string>? enabledBookIds)
    {
        var enabledSet = new HashSet<string>(
            (enabledBookIds ?? Array.Empty<string>())
                .Where(id => !string.IsNullOrWhiteSpace(id))
                .Select(id => id.Trim()),
            StringComparer.OrdinalIgnoreCase);

        var packs = new List<KnowledgePack>();
        var handledIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var meta in BuiltInCatalog)
        {
            handledIds.Add(meta.BookId);
            if (enabledSet.Contains(meta.BookId))
            {
                var loaded = LoadSingleKnowledgePack(meta.BookId);
                if (loaded != null)
                {
                    loaded.Enabled = true;
                    packs.Add(loaded);
                    continue;
                }
            }

            // Unenabled built-in book: metadata-only stub (0 entry memory, no file read)
            packs.Add(new KnowledgePack
            {
                Id = meta.BookId,
                BookId = meta.BookId,
                Name = meta.Name,
                Description = meta.Description,
                Level = meta.Level,
                Category = meta.Category,
                BuiltIn = true,
                Enabled = false,
                EntryCount = meta.KnownCount,
                LazyUnloaded = true,
                Entries = new List<KnowledgeEntry>()
            });
        }

        // Load any user custom packs (non-built-in)
        foreach (var file in Directory.GetFiles(KnowledgeDir, "*.json"))
        {
            var stem = Path.GetFileNameWithoutExtension(file);
            if (handledIds.Contains(stem)) continue;
            try
            {
                var json = File.ReadAllText(file);
                var pack = JsonSerializer.Deserialize<KnowledgePack>(json, JsonOptions);
                if (pack != null)
                {
                    NormalizePack(pack);
                    pack.EntryCount = pack.Entries.Count;
                    pack.LazyUnloaded = false;
                    packs.Add(pack);
                }
            }
            catch
            {
                // Skip invalid files gracefully
            }
        }

        return SortPacks(packs);
    }

    public KnowledgePack? LoadSingleKnowledgePack(string bookId)
    {
        if (string.IsNullOrWhiteSpace(bookId)) return null;
        var safeId = SanitizeId(bookId.Trim());
        var path = Path.Combine(KnowledgeDir, $"{safeId}.json");
        if (!File.Exists(path) && BuiltInCatalogMap.TryGetValue(safeId, out var metaFallback))
        {
            var srcPath = Path.Combine(AppContext.BaseDirectory, "src", "data", "vocab", metaFallback.FileName);
            if (File.Exists(srcPath))
            {
                try { File.Copy(srcPath, path, overwrite: false); } catch { }
                path = File.Exists(path) ? path : srcPath;
            }
        }
        if (!File.Exists(path)) return null;

        try
        {
            var json = File.ReadAllText(path);
            var pack = JsonSerializer.Deserialize<KnowledgePack>(json, JsonOptions);
            if (pack == null) return null;
            if (BuiltInCatalogMap.TryGetValue(safeId, out var meta))
            {
                pack.Id = meta.BookId;
                pack.BookId = meta.BookId;
                pack.BuiltIn = true;
                if (string.IsNullOrWhiteSpace(pack.Name)) pack.Name = meta.Name;
                if (string.IsNullOrWhiteSpace(pack.Description)) pack.Description = meta.Description;
                if (string.IsNullOrWhiteSpace(pack.Level)) pack.Level = meta.Level;
                pack.Category = meta.Category;
            }
            NormalizePack(pack);
            pack.EntryCount = pack.Entries.Count;
            pack.LazyUnloaded = false;
            return pack;
        }
        catch
        {
            return null;
        }
    }

    private static List<KnowledgePack> SortPacks(List<KnowledgePack> packs)
    {
        return packs
            .OrderBy(p => BuiltInCatalogMap.TryGetValue(p.Id, out var m) ? m.Order : 999)
            .ThenByDescending(p => p.BuiltIn)
            .ThenBy(p => p.Name)
            .ToList();
    }

    public void SaveKnowledgePack(KnowledgePack pack)
    {
        if (string.IsNullOrWhiteSpace(pack.Id))
            pack.Id = Guid.NewGuid().ToString("N")[..10];
        if (string.IsNullOrWhiteSpace(pack.BookId))
            pack.BookId = pack.Id;
        pack.UpdatedAt = DateTime.UtcNow.ToString("o");
        NormalizePack(pack);
        var safeId = SanitizeId(pack.Id);
        var path = Path.Combine(KnowledgeDir, $"{safeId}.json");
        File.WriteAllText(path, JsonSerializer.Serialize(pack, JsonOptions));
    }

    public (int Added, int Total, KnowledgePack TargetPack) ImportVocabEntries(
        string targetBookId,
        string? newPackName,
        string? newPackDesc,
        string? newPackLevel,
        List<KnowledgeEntry> incoming)
    {
        var all = LoadAllKnowledgePacks();
        KnowledgePack? target = null;

        if (!string.IsNullOrWhiteSpace(targetBookId) &&
            !string.Equals(targetBookId, "new", StringComparison.OrdinalIgnoreCase))
        {
            target = all.FirstOrDefault(p =>
                string.Equals(p.Id, targetBookId, StringComparison.OrdinalIgnoreCase) ||
                string.Equals(p.BookId, targetBookId, StringComparison.OrdinalIgnoreCase));
        }

        if (target == null)
        {
            var id = $"custom_{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds():x}";
            target = new KnowledgePack
            {
                Id = id,
                BookId = id,
                Name = string.IsNullOrWhiteSpace(newPackName) ? "自定义词库" : newPackName.Trim(),
                Description = string.IsNullOrWhiteSpace(newPackDesc) ? "用户导入的 JSON 词库" : newPackDesc.Trim(),
                Level = string.IsNullOrWhiteSpace(newPackLevel) ? "TOEFL" : newPackLevel.Trim(),
                Category = "custom",
                BuiltIn = false,
                Enabled = true,
                Entries = new List<KnowledgeEntry>()
            };
        }

        var existingKeys = new HashSet<string>(
            target.Entries
                .Where(e => !string.IsNullOrWhiteSpace(e.Word))
                .Select(e => e.Word.Trim().ToLowerInvariant()));

        int added = 0;
        int seq = target.Entries.Count + 1;
        foreach (var raw in incoming)
        {
            if (raw == null || string.IsNullOrWhiteSpace(raw.Word)) continue;
            var word = raw.Word.Trim();
            var key = word.ToLowerInvariant();
            if (!existingKeys.Add(key)) continue;

            var pos = !string.IsNullOrWhiteSpace(raw.Pos) ? raw.Pos.Trim() : (raw.PartOfSpeech?.Trim() ?? "");
            var entry = new KnowledgeEntry
            {
                Id = string.IsNullOrWhiteSpace(raw.Id) ? $"{target.Id}_{seq:D4}" : raw.Id.Trim(),
                BookId = target.BookId,
                Word = word,
                Phonetic = raw.Phonetic?.Trim() ?? "",
                Pos = pos,
                PartOfSpeech = pos,
                Meaning = raw.Meaning?.Trim() ?? "",
                Category = string.IsNullOrWhiteSpace(raw.Category)
                    ? (target.Id == "blender" ? "Blender · 自定义"
                        : target.Id == "antigravity" ? "Antigravity · 自定义"
                        : target.Id == "dev_compiler" ? "编程与编译 · 自定义"
                        : "导入词条")
                    : raw.Category.Trim(),
                UiLocation = raw.UiLocation?.Trim() ?? "",
                Shortcut = raw.Shortcut?.Trim() ?? "",
                Example = raw.Example?.Trim() ?? "",
                ExampleZh = raw.ExampleZh?.Trim() ?? "",
                Level = string.IsNullOrWhiteSpace(raw.Level) ? target.Level : raw.Level.Trim(),
                Tags = raw.Tags ?? new List<string>()
            };
            target.Entries.Add(entry);
            seq++;
            added++;
        }

        SaveKnowledgePack(target);
        return (added, target.Entries.Count, target);
    }

    public bool DeleteKnowledgePack(string id)
    {
        var safeId = SanitizeId(id);
        var path = Path.Combine(KnowledgeDir, $"{safeId}.json");
        if (File.Exists(path))
        {
            File.Delete(path);
            return true;
        }
        return false;
    }

    public SyncPayload BuildSyncPayload()
    {
        var settings = LoadSettings();
        var packs = LoadAllKnowledgePacks().Where(p => !p.BuiltIn).ToList();
        return new SyncPayload
        {
            SchemaVersion = CurrentVocabVersion,
            UpdatedAt = DateTime.UtcNow.ToString("o"),
            EnglishLevel = settings.EnglishLevel,
            Stats = LoadStats(),
            WeakWords = LoadWeakWords(),
            CustomPacks = packs
        };
    }

    public void ApplyMergedSyncPayload(SyncPayload remote)
    {
        var localSettings = LoadSettings();
        if (!string.IsNullOrWhiteSpace(remote.EnglishLevel))
        {
            localSettings.EnglishLevel = remote.EnglishLevel;
            SaveSettings(localSettings);
        }

        // Merge stats safely (take max cumulative progress)
        if (remote.Stats != null)
        {
            var localStats = LoadStats();
            localStats.TotalStudySeconds = Math.Max(localStats.TotalStudySeconds, remote.Stats.TotalStudySeconds);
            localStats.LastHourMilestone = Math.Max(localStats.LastHourMilestone, remote.Stats.LastHourMilestone);
            localStats.QuizzesCompleted = Math.Max(localStats.QuizzesCompleted, remote.Stats.QuizzesCompleted);
            localStats.TotalQuizCorrect = Math.Max(localStats.TotalQuizCorrect, remote.Stats.TotalQuizCorrect);
            localStats.TotalQuizWrong = Math.Max(localStats.TotalQuizWrong, remote.Stats.TotalQuizWrong);
            localStats.MessagesSent = Math.Max(localStats.MessagesSent, remote.Stats.MessagesSent);
            localStats.TranslationsDone = Math.Max(localStats.TranslationsDone, remote.Stats.TranslationsDone);
            if (string.Compare(remote.Stats.LastStudyDate, localStats.LastStudyDate, StringComparison.Ordinal) > 0)
                localStats.LastStudyDate = remote.Stats.LastStudyDate;
            localStats.StreakDays = Math.Max(localStats.StreakDays, remote.Stats.StreakDays);
            SaveStats(localStats);
        }

        // Merge weak words by lowercase word (tolerant of duplicates or null entries)
        if (remote.WeakWords != null)
        {
            var localWords = LoadWeakWords();
            var map = new Dictionary<string, WeakWord>(StringComparer.OrdinalIgnoreCase);
            foreach (var lw in localWords)
            {
                var key = lw?.Word?.Trim().ToLowerInvariant() ?? "";
                if (string.IsNullOrEmpty(key)) continue;
                map[key] = lw!;
            }
            foreach (var rw in remote.WeakWords)
            {
                var key = rw?.Word?.Trim().ToLowerInvariant() ?? "";
                if (string.IsNullOrEmpty(key)) continue;
                if (map.TryGetValue(key, out var existing))
                {
                    existing.WrongCount = Math.Max(existing.WrongCount, rw!.WrongCount);
                    existing.CorrectCount = Math.Max(existing.CorrectCount, rw.CorrectCount);
                    existing.Mastered = existing.Mastered || rw.Mastered;
                    if (string.IsNullOrWhiteSpace(existing.Meaning)) existing.Meaning = rw.Meaning;
                    if (string.IsNullOrWhiteSpace(existing.Phonetic)) existing.Phonetic = rw.Phonetic;
                    if (string.IsNullOrWhiteSpace(existing.Example)) existing.Example = rw.Example;
                    if (string.IsNullOrWhiteSpace(existing.Category)) existing.Category = rw.Category;
                    if (string.IsNullOrWhiteSpace(existing.UiLocation)) existing.UiLocation = rw.UiLocation;
                    if (string.IsNullOrWhiteSpace(existing.Shortcut)) existing.Shortcut = rw.Shortcut;
                }
                else
                {
                    map[key] = rw!;
                }
            }
            SaveWeakWords(map.Values.OrderBy(w => w.Mastered).ThenByDescending(w => w.WrongCount).ToList());
        }

        // Merge custom knowledge packs
        if (remote.CustomPacks != null)
        {
            foreach (var rp in remote.CustomPacks)
            {
                if (rp == null) continue;
                rp.BuiltIn = false;
                SaveKnowledgePack(rp);
            }
        }
    }

    /// <summary>
    /// Version-gated migration (vocabVersion = 3):
    /// Purges all legacy seed knowledge packs, old weak words, and old word stats
    /// for the TOEFL + Blender 3D + Antigravity tri-vocab system,
    /// while strictly preserving user API keys, voice config, appearance, hotkeys, and pet position.
    /// </summary>
    private void RunVocabMigrationIfNeeded()
    {
        AppSettings settings;
        bool hadSettingsFile = File.Exists(SettingsPath);
        if (hadSettingsFile)
        {
            try
            {
                var json = File.ReadAllText(SettingsPath);
                settings = JsonSerializer.Deserialize<AppSettings>(json, JsonOptions) ?? new AppSettings();
            }
            catch
            {
                settings = new AppSettings();
            }
        }
        else
        {
            settings = new AppSettings();
        }

        if (settings.VocabVersion >= CurrentVocabVersion)
            return;

        // 1. Delete all legacy knowledge_packs/*.json files
        try
        {
            foreach (var file in Directory.GetFiles(KnowledgeDir, "*.json"))
            {
                try { File.Delete(file); } catch { }
            }
        }
        catch { }

        // 2. Clear legacy weak_words.json
        SaveWeakWords(new List<WeakWord>());

        // 3. Reset legacy word/quiz statistics & SRS progress for the new tri-vocab system
        SaveStats(new StudyStats { TodayDate = DateTime.Now.ToString("yyyy-MM-dd") });
        SaveVocabProgress(new VocabProgressStore { DailyDate = DateTime.Now.ToString("yyyy-MM-dd") });

        // 4. Preserve ALL user settings (API, Voice, Appearance, Hotkeys, Position, CloudSync),
        //    only migrating/resetting stale QuizPackId and bumping VocabVersion = 4
        if (settings.QuizPackId == "toefl_core") settings.QuizPackId = "toefl";
        else if (settings.QuizPackId == "blender_3d") settings.QuizPackId = "blender";
        if (settings.QuizPackId is not ("all" or "weak" or "toefl" or "blender" or "antigravity" or "dev_compiler"))
        {
            settings.QuizPackId = "all";
        }
        settings.VocabVersion = CurrentVocabVersion;
        File.WriteAllText(SettingsPath, JsonSerializer.Serialize(settings, JsonOptions));
    }

    private void EnsureBuiltInVocabBooks()
    {
        var vocabDir = Path.Combine(AppContext.BaseDirectory, "src", "data", "vocab");
        foreach (var meta in BuiltInCatalog)
        {
            var destPath = Path.Combine(KnowledgeDir, $"{meta.BookId}.json");
            if (File.Exists(destPath)) continue;

            var srcPath = Path.Combine(vocabDir, meta.FileName);
            if (!File.Exists(srcPath)) continue;

            try
            {
                // Zero-deserialization fast copy so unenabled packs consume 0 RAM at startup
                File.Copy(srcPath, destPath, overwrite: false);
            }
            catch
            {
                // Ignore copy errors gracefully
            }
        }
    }

    private static readonly HashSet<string> GeneralExamBookIds = new(StringComparer.OrdinalIgnoreCase)
    {
        "primary", "junior", "senior", "cet4", "cet6", "kaoyan", "toefl", "ielts"
    };

    private static bool IsMeaninglessSingleLetterWord(string? rawWord)
    {
        if (string.IsNullOrWhiteSpace(rawWord)) return true;
        var w = rawWord.Trim();
        // Filter out single-character meaningless tokens like "a", "I", single punctuation/digits
        return w.Length <= 1;
    }

    private static List<KnowledgeEntry> InterleaveIfAlphabeticallyClustered(string bookId, List<KnowledgeEntry> entries)
    {
        if (entries.Count < 30 || !GeneralExamBookIds.Contains(bookId))
            return entries;

        // Detect A-Z clustering (e.g., senior/cet4/cet6/junior starting with 20+ consecutive "ab-" words)
        int sampleN = Math.Min(30, entries.Count);
        int sameFirstLetterRun = 0;
        for (int i = 0; i < sampleN; i++)
        {
            var w = entries[i].Word?.Trim() ?? "";
            if (w.Length > 0 && char.ToLowerInvariant(w[0]) == 'a')
                sameFirstLetterRun++;
        }
        if (sameFirstLetterRun < 12)
            return entries;

        // Deterministic round-robin interleaving across initial-letter buckets (A..Z)
        // so every 20-word unit has diverse initial letters and zero "ab-" pileups, while staying 100% stable across restarts.
        var buckets = new Dictionary<char, Queue<KnowledgeEntry>>();
        var bucketOrder = new List<char>();
        foreach (var e in entries)
        {
            var w = e.Word?.Trim() ?? "";
            char ch = w.Length > 0 ? char.ToLowerInvariant(w[0]) : '#';
            if (!buckets.TryGetValue(ch, out var q))
            {
                q = new Queue<KnowledgeEntry>();
                buckets[ch] = q;
                bucketOrder.Add(ch);
            }
            q.Enqueue(e);
        }

        // Order buckets by descending size (ties broken by char) so larger letters distribute evenly throughout
        bucketOrder.Sort((a, b) =>
        {
            int cmp = buckets[b].Count.CompareTo(buckets[a].Count);
            return cmp != 0 ? cmp : a.CompareTo(b);
        });

        var result = new List<KnowledgeEntry>(entries.Count);
        bool anyLeft = true;
        while (anyLeft)
        {
            anyLeft = false;
            foreach (var ch in bucketOrder)
            {
                var q = buckets[ch];
                if (q.Count > 0)
                {
                    result.Add(q.Dequeue());
                    if (q.Count > 0) anyLeft = true;
                }
            }
        }
        return result;
    }

    private static void NormalizePack(KnowledgePack pack)
    {
        if (string.IsNullOrWhiteSpace(pack.BookId))
            pack.BookId = pack.Id;
        if (pack.Entries == null)
        {
            pack.Entries = new List<KnowledgeEntry>();
            return;
        }
        var cleaned = new List<KnowledgeEntry>(pack.Entries.Count);
        for (int i = 0; i < pack.Entries.Count; i++)
        {
            var e = pack.Entries[i];
            if (e == null || IsMeaninglessSingleLetterWord(e.Word)) continue;
            if (string.IsNullOrWhiteSpace(e.Id))
                e.Id = $"{pack.BookId}_{i + 1:D4}";
            if (string.IsNullOrWhiteSpace(e.BookId))
                e.BookId = pack.BookId;
            if (string.IsNullOrWhiteSpace(e.Pos) && !string.IsNullOrWhiteSpace(e.PartOfSpeech))
                e.Pos = e.PartOfSpeech;
            if (string.IsNullOrWhiteSpace(e.PartOfSpeech) && !string.IsNullOrWhiteSpace(e.Pos))
                e.PartOfSpeech = e.Pos;
            cleaned.Add(e);
        }
        pack.Entries = InterleaveIfAlphabeticallyClustered(pack.BookId, cleaned);
    }

    private static string SanitizeId(string id)
    {
        var safeId = string.Concat(id.Where(c => char.IsLetterOrDigit(c) || c == '-' || c == '_'));
        return string.IsNullOrWhiteSpace(safeId) ? Guid.NewGuid().ToString("N")[..10] : safeId;
    }
}
