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
            var extracted = new List<(double Y, double X, string Text)>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            foreach (var line in ocrResult.Lines)
            {
                var words = line.Words;
                if (words == null || words.Count == 0) continue;

                // Group words on the same line by horizontal gap so separate UI columns stay distinct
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

                    // Split into a new UI label if horizontal gap is noticeably wide (> 1.45x char height)
                    if (gap > avgH * 1.45)
                    {
                        FlushTokens(currentTokens, extracted, seen);
                        currentTokens.Clear();
                    }
                    currentTokens.Add(w);
                }

                if (currentTokens.Count > 0)
                {
                    FlushTokens(currentTokens, extracted, seen);
                }
            }

            // Sort top-to-bottom (bucketed by 12px rows) then left-to-right
            extracted.Sort((a, b) =>
            {
                int rowA = (int)Math.Round(a.Y / 12.0);
                int rowB = (int)Math.Round(b.Y / 12.0);
                int cmp = rowA.CompareTo(rowB);
                return cmp != 0 ? cmp : a.X.CompareTo(b.X);
            });

            var arr = new JsonArray();
            foreach (var item in extracted.Take(60))
            {
                arr.Add(new JsonObject
                {
                    ["text"] = item.Text,
                    ["x"] = Math.Round(item.X),
                    ["y"] = Math.Round(item.Y)
                });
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

    private static void FlushTokens(
        List<OcrWord> tokens,
        List<(double Y, double X, string Text)> output,
        HashSet<string> seen)
    {
        var joined = string.Join(" ", tokens.Select(t => t.Text.Trim()).Where(s => !string.IsNullOrEmpty(s)));
        joined = Regex.Replace(joined, @"\s+", " ").Trim();
        joined = joined.Trim('|', '·', '•', '›', '»', '>', '<', '[', ']').Trim();

        if (joined.Length < 2 || joined.Length > 72) return;
        if (PureNoiseRegex.IsMatch(joined)) return;
        if (!EnglishLetterRegex.IsMatch(joined)) return;
        if (!seen.Add(joined)) return;

        var firstRect = tokens[0].BoundingRect;
        output.Add((firstRect.Y, firstRect.X, joined));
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
