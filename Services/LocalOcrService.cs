using System.IO;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Windows.Globalization;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;

namespace HaruEnglishPet.Services;

public class LocalOcrService
{
    private static readonly Regex EnglishLetterRegex = new(@"[A-Za-z]{2,}", RegexOptions.Compiled);
    private static readonly Regex PureNoiseRegex = new(@"^[\d\s\p{P}\p{S}]+$", RegexOptions.Compiled);

    private sealed class OcrSegment
    {
        public double X { get; set; }
        public double Y { get; set; }
        public double Height { get; set; }
        public double Bottom => Y + Height;
        public string Text { get; set; } = "";
    }

    public async Task<JsonObject> ExtractUiPhrasesAsync(string imageDataUrl)
    {
        try
        {
            var bytes = DecodeDataUrl(imageDataUrl);
            if (bytes == null || bytes.Length == 0)
            {
                return new JsonObject
                {
                    ["ok"] = false,
                    ["error"] = "无效的图片数据，无法执行本地离线 OCR。"
                };
            }

            OcrEngine? engine = null;
            var enLang = new Language("en-US");
            if (OcrEngine.IsLanguageSupported(enLang))
            {
                engine = OcrEngine.TryCreateFromLanguage(enLang);
            }
            engine ??= OcrEngine.TryCreateFromUserProfileLanguages();

            if (engine == null)
            {
                return new JsonObject
                {
                    ["ok"] = false,
                    ["error"] = "当前系统未安装 Windows OCR 语言包（建议在 Windows 设置中启用英文语言包）。"
                };
            }

            using var ras = new InMemoryRandomAccessStream();
            using (var writer = new DataWriter(ras.GetOutputStreamAt(0)))
            {
                writer.WriteBytes(bytes);
                await writer.StoreAsync();
                await writer.FlushAsync();
                writer.DetachStream();
            }
            ras.Seek(0);

            var decoder = await BitmapDecoder.CreateAsync(ras);
            using var softwareBitmap = await decoder.GetSoftwareBitmapAsync(
                BitmapPixelFormat.Bgra8,
                BitmapAlphaMode.Premultiplied);

            var ocrResult = await engine.RecognizeAsync(softwareBitmap);
            var rawSegments = new List<OcrSegment>();

            foreach (var line in ocrResult.Lines)
            {
                var words = line.Words;
                if (words == null || words.Count == 0) continue;

                // Group words on the same line by horizontal gap:
                // keep normal sentence spacing intact while splitting genuinely distinct UI columns
                var currentTokens = new List<OcrWord>();
                for (int i = 0; i < words.Count; i++)
                {
                    var w = words[i];
                    if (currentTokens.Count == 0)
                    {
                        currentTokens.Add(w);
                        continue;
                    }

                    var prev = currentTokens[^1].BoundingRect;
                    var curr = w.BoundingRect;
                    double gap = curr.X - (prev.X + prev.Width);
                    double avgH = Math.Max(8.0, (prev.Height + curr.Height) * 0.5);

                    if (gap > avgH * 1.9)
                    {
                        AddSegment(currentTokens, rawSegments);
                        currentTokens.Clear();
                    }
                    currentTokens.Add(w);
                }

                if (currentTokens.Count > 0)
                {
                    AddSegment(currentTokens, rawSegments);
                }
            }

            // Sort top-to-bottom (bucketed by 12px rows) then left-to-right
            rawSegments.Sort((a, b) =>
            {
                int rowA = (int)Math.Round(a.Y / 12.0);
                int rowB = (int)Math.Round(b.Y / 12.0);
                int cmp = rowA.CompareTo(rowB);
                return cmp != 0 ? cmp : a.X.CompareTo(b.X);
            });

            // Merge wrapped multi-line English sentences/paragraphs that share left margin & font size
            var merged = new List<OcrSegment>();
            foreach (var seg in rawSegments)
            {
                if (merged.Count > 0 && ShouldMergeWrappedLine(merged[^1], seg))
                {
                    merged[^1].Text = $"{merged[^1].Text} {seg.Text}".Trim();
                    merged[^1].Height = Math.Max(merged[^1].Height, seg.Bottom - merged[^1].Y);
                }
                else
                {
                    merged.Add(seg);
                }
            }

            var arr = new JsonArray();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var seg in merged)
            {
                var clean = CleanText(seg.Text);
                if (clean.Length < 2 || clean.Length > 360) continue;
                if (PureNoiseRegex.IsMatch(clean)) continue;
                if (!EnglishLetterRegex.IsMatch(clean)) continue;
                if (!seen.Add(clean)) continue;

                arr.Add(new JsonObject
                {
                    ["text"] = clean,
                    ["x"] = Math.Round(seg.X),
                    ["y"] = Math.Round(seg.Y)
                });
                if (arr.Count >= 60) break;
            }

            return new JsonObject
            {
                ["ok"] = true,
                ["engine"] = "local_ocr",
                ["language"] = engine.RecognizerLanguage.LanguageTag,
                ["rawLineCount"] = ocrResult.Lines.Count,
                ["phrases"] = arr
            };
        }
        catch (Exception ex)
        {
            return new JsonObject
            {
                ["ok"] = false,
                ["error"] = $"Windows 本地离线 OCR 执行失败：{ex.Message}"
            };
        }
    }

    private static bool ShouldMergeWrappedLine(OcrSegment prev, OcrSegment curr)
    {
        // Same paragraph column (left X within 24px), close vertical spacing, and prev looks like an unfinished sentence
        double dx = Math.Abs(curr.X - prev.X);
        if (dx > 24) return false;

        double dy = curr.Y - prev.Bottom;
        double lineH = Math.Max(10.0, Math.Min(prev.Height, curr.Height));
        if (dy < -4 || dy > lineH * 1.4) return false;

        // Avoid merging short 1-2 word menu buttons stacked vertically (e.g., "File" / "Edit" / "View")
        int prevWords = prev.Text.Split(' ', StringSplitOptions.RemoveEmptyEntries).Length;
        if (prevWords < 4) return false;

        // If previous line ends with terminal sentence punctuation, start a new entry
        var trimmed = prev.Text.TrimEnd();
        if (trimmed.EndsWith('.') || trimmed.EndsWith('!') || trimmed.EndsWith('?') || trimmed.EndsWith(':'))
            return false;

        return prev.Text.Length + curr.Text.Length < 340;
    }

    private static void AddSegment(List<OcrWord> tokens, List<OcrSegment> output)
    {
        var joined = CleanText(string.Join(" ", tokens.Select(t => t.Text.Trim()).Where(s => !string.IsNullOrEmpty(s))));
        if (joined.Length < 2) return;
        if (PureNoiseRegex.IsMatch(joined)) return;
        if (!EnglishLetterRegex.IsMatch(joined)) return;

        var first = tokens[0].BoundingRect;
        double maxH = tokens.Max(t => t.BoundingRect.Height);
        output.Add(new OcrSegment
        {
            X = first.X,
            Y = first.Y,
            Height = Math.Max(8.0, maxH),
            Text = joined
        });
    }

    private static string CleanText(string s)
    {
        s = Regex.Replace(s, @"\s+", " ").Trim();
        return s.Trim('|', '·', '•', '›', '»', '>', '<').Trim();
    }

    private static byte[]? DecodeDataUrl(string dataUrl)
    {
        if (string.IsNullOrWhiteSpace(dataUrl)) return null;
        var commaIdx = dataUrl.IndexOf(',');
        var base64 = commaIdx >= 0 ? dataUrl[(commaIdx + 1)..] : dataUrl;
        try
        {
            return Convert.FromBase64String(base64.Trim());
        }
        catch
        {
            return null;
        }
    }
}
