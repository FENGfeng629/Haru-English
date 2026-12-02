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

    private sealed class OcrParagraph
    {
        public double Left { get; set; }
        public double Right { get; set; }
        public double Top { get; set; }
        public double Bottom { get; set; }
        public double AvgLineHeight { get; set; }
        public int LineCount { get; set; } = 1;
        public int WordCount { get; set; }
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
            var lineBoxes = new List<OcrParagraph>();

            foreach (var line in ocrResult.Lines)
            {
                var words = line.Words;
                if (words == null || words.Count == 0) continue;

                // Split a single OCR line only when there is a clear multi-column gap (> 2.2x line height)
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

                    if (gap > avgH * 2.2)
                    {
                        AddLineBox(currentTokens, lineBoxes);
                        currentTokens.Clear();
                    }
                    currentTokens.Add(w);
                }

                if (currentTokens.Count > 0)
                {
                    AddLineBox(currentTokens, lineBoxes);
                }
            }

            // Sort top-to-bottom (bucketed by 10px bands) then left-to-right
            lineBoxes.Sort((a, b) =>
            {
                int rowA = (int)Math.Round(a.Top / 10.0);
                int rowB = (int)Math.Round(b.Top / 10.0);
                int cmp = rowA.CompareTo(rowB);
                return cmp != 0 ? cmp : a.Left.CompareTo(b.Left);
            });

            // Cluster consecutive visual lines into natural paragraphs by BoundingRect overlap & line spacing
            var paragraphs = new List<OcrParagraph>();
            foreach (var seg in lineBoxes)
            {
                // Find the closest preceding paragraph in the same horizontal column
                OcrParagraph? target = null;
                double bestDy = double.MaxValue;
                for (int i = paragraphs.Count - 1; i >= 0; i--)
                {
                    var cand = paragraphs[i];
                    double avgH = (cand.AvgLineHeight + seg.AvgLineHeight) * 0.5;
                    double dy = seg.Top - cand.Bottom;
                    if (dy > avgH * 1.6) break; // too far below, no need to scan much older blocks

                    if (CanClusterIntoParagraph(cand, seg, out double verticalGap) && verticalGap < bestDy)
                    {
                        bestDy = verticalGap;
                        target = cand;
                    }
                }

                if (target != null)
                {
                    // Handle hyphenated word wrap cleanly (e.g. "inter-" + "face" -> "interface")
                    if (target.Text.EndsWith('-') && !target.Text.EndsWith(" -") && seg.Text.Length > 0 && char.IsLower(seg.Text[0]))
                    {
                        target.Text = target.Text[..^1] + seg.Text;
                    }
                    else
                    {
                        target.Text = $"{target.Text} {seg.Text}".Trim();
                    }
                    target.Left = Math.Min(target.Left, seg.Left);
                    target.Right = Math.Max(target.Right, seg.Right);
                    target.Bottom = Math.Max(target.Bottom, seg.Bottom);
                    target.AvgLineHeight = (target.AvgLineHeight * target.LineCount + seg.AvgLineHeight) / (target.LineCount + 1);
                    target.LineCount++;
                    target.WordCount += seg.WordCount;
                }
                else
                {
                    paragraphs.Add(seg);
                }
            }

            // Re-sort final paragraphs top-to-bottom, left-to-right
            paragraphs.Sort((a, b) =>
            {
                int rowA = (int)Math.Round(a.Top / 16.0);
                int rowB = (int)Math.Round(b.Top / 16.0);
                int cmp = rowA.CompareTo(rowB);
                return cmp != 0 ? cmp : a.Left.CompareTo(b.Left);
            });

            var arr = new JsonArray();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var p in paragraphs)
            {
                var clean = CleanText(p.Text);
                if (clean.Length < 2 || clean.Length > 1200) continue;
                if (PureNoiseRegex.IsMatch(clean)) continue;
                if (!EnglishLetterRegex.IsMatch(clean)) continue;
                if (!seen.Add(clean)) continue;

                arr.Add(new JsonObject
                {
                    ["text"] = clean,
                    ["x"] = Math.Round(p.Left),
                    ["y"] = Math.Round(p.Top),
                    ["lines"] = p.LineCount
                });
                if (arr.Count >= 40) break;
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

    private static bool CanClusterIntoParagraph(OcrParagraph prev, OcrParagraph curr, out double dy)
    {
        double avgH = Math.Max(8.0, (prev.AvgLineHeight + curr.AvgLineHeight) * 0.5);
        dy = curr.Top - prev.Bottom;

        // 1. Vertical spacing check: must be consecutive lines within 0.85 * avgLineHeight
        if (dy < -avgH * 0.45 || dy > avgH * 0.85) return false;

        // 2. Same-column check: horizontal X ranges must overlap
        double overlap = Math.Min(prev.Right, curr.Right) - Math.Max(prev.Left, curr.Left);
        if (overlap <= 0) return false;

        // Also avoid merging two columns that barely graze edges while having completely different left alignments
        double leftDiff = Math.Abs(curr.Left - prev.Left);
        double minWidth = Math.Max(1.0, Math.Min(prev.Right - prev.Left, curr.Right - curr.Left));
        if (leftDiff > avgH * 3.5 && overlap < minWidth * 0.35) return false;

        // 3. Exclude noticeably larger-font standalone short headings from merging with body text
        bool prevIsLargeHeading = prev.LineCount == 1 && prev.WordCount <= 8 && prev.AvgLineHeight > curr.AvgLineHeight * 1.28;
        bool currIsLargeHeading = curr.WordCount <= 8 && curr.AvgLineHeight > prev.AvgLineHeight * 1.28;
        if (prevIsLargeHeading || currIsLargeHeading) return false;

        // 4. Cap single paragraph length to keep cards readable
        if (prev.Text.Length + curr.Text.Length > 1150) return false;

        return true;
    }

    private static void AddLineBox(List<OcrWord> tokens, List<OcrParagraph> output)
    {
        var joined = CleanText(string.Join(" ", tokens.Select(t => t.Text.Trim()).Where(s => !string.IsNullOrEmpty(s))));
        if (joined.Length < 2) return;
        if (PureNoiseRegex.IsMatch(joined)) return;
        if (!EnglishLetterRegex.IsMatch(joined)) return;

        double minX = tokens.Min(t => t.BoundingRect.X);
        double maxX = tokens.Max(t => t.BoundingRect.X + t.BoundingRect.Width);
        double minY = tokens.Min(t => t.BoundingRect.Y);
        double maxY = tokens.Max(t => t.BoundingRect.Y + t.BoundingRect.Height);
        double lineH = Math.Max(8.0, maxY - minY);

        output.Add(new OcrParagraph
        {
            Left = minX,
            Right = maxX,
            Top = minY,
            Bottom = maxY,
            AvgLineHeight = lineH,
            LineCount = 1,
            WordCount = joined.Split(' ', StringSplitOptions.RemoveEmptyEntries).Length,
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
