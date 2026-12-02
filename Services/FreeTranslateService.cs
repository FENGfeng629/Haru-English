using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace HaruEnglishPet.Services;

/// <summary>
/// Keyless multi-source sentence & batch translation service (server-side HttpClient, no CORS limits).
/// Priority:
/// 1. Microsoft Edge free web translator (direct in China, native batch array)
/// 2. Google free translate endpoint
/// 3. MyMemory public API
/// </summary>
public class FreeTranslateService
{
    private static readonly Regex CjkRegex = new(@"[\u4E00-\u9FFF]", RegexOptions.Compiled);

    private readonly HttpClient _http;
    private readonly SemaphoreSlim _tokenLock = new(1, 1);
    private string? _cachedEdgeToken;
    private DateTimeOffset _edgeTokenExpiry = DateTimeOffset.MinValue;
    private DateTimeOffset _edgeCooldownUntil = DateTimeOffset.MinValue;

    public FreeTranslateService()
    {
        _http = new HttpClient
        {
            Timeout = TimeSpan.FromSeconds(12)
        };
        _http.DefaultRequestHeaders.UserAgent.ParseAdd(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0");
    }

    public static bool ContainsChinese(string? text)
        => !string.IsNullOrEmpty(text) && CjkRegex.IsMatch(text);

    public async Task<JsonObject> TranslateBatchAsync(IReadOnlyList<string> rawTexts, string? targetLang = null)
    {
        var texts = rawTexts
            .Select(t => (t ?? "").Trim())
            .ToList();

        if (texts.Count == 0 || texts.All(string.IsNullOrEmpty))
        {
            return new JsonObject
            {
                ["ok"] = false,
                ["error"] = "没有需要翻译的内容"
            };
        }

        // Auto-detect target language if not explicitly specified (or "auto")
        string resolvedTarget = string.IsNullOrWhiteSpace(targetLang) || targetLang.Equals("auto", StringComparison.OrdinalIgnoreCase)
            ? (ContainsChinese(texts.FirstOrDefault(t => !string.IsNullOrEmpty(t))) ? "en" : "zh-Hans")
            : targetLang.Trim();

        // 1. Primary: Microsoft Edge free translator (supports native batch array)
        var edgeRes = await TryEdgeBatchAsync(texts, resolvedTarget);
        if (edgeRes != null)
        {
            return BuildSuccess("edge", resolvedTarget, edgeRes);
        }

        // 2. Fallback 1: Google free translate endpoint
        var googleRes = await TryGoogleBatchAsync(texts, resolvedTarget);
        if (googleRes != null)
        {
            return BuildSuccess("google", resolvedTarget, googleRes);
        }

        // 3. Fallback 2: MyMemory public API
        var myMemoryRes = await TryMyMemoryBatchAsync(texts, resolvedTarget);
        if (myMemoryRes != null)
        {
            return BuildSuccess("mymemory", resolvedTarget, myMemoryRes);
        }

        return new JsonObject
        {
            ["ok"] = false,
            ["error"] = "免费翻译服务暂时不可达，请检查网络连接后重试。"
        };
    }

    private static JsonObject BuildSuccess(string provider, string targetLang, List<string> translations)
    {
        var arr = new JsonArray();
        foreach (var t in translations) arr.Add(t);
        return new JsonObject
        {
            ["ok"] = true,
            ["provider"] = provider,
            ["targetLang"] = targetLang,
            ["translations"] = arr
        };
    }

    private async Task<string?> GetEdgeAuthTokenAsync(bool forceRefresh = false)
    {
        if (!forceRefresh && DateTimeOffset.UtcNow < _edgeCooldownUntil)
        {
            return null;
        }
        if (!forceRefresh && !string.IsNullOrEmpty(_cachedEdgeToken) && DateTimeOffset.UtcNow < _edgeTokenExpiry)
        {
            return _cachedEdgeToken;
        }

        await _tokenLock.WaitAsync();
        try
        {
            if (!forceRefresh && DateTimeOffset.UtcNow < _edgeCooldownUntil)
            {
                return null;
            }
            if (!forceRefresh && !string.IsNullOrEmpty(_cachedEdgeToken) && DateTimeOffset.UtcNow < _edgeTokenExpiry)
            {
                return _cachedEdgeToken;
            }

            using var resp = await _http.GetAsync("https://edge.microsoft.com/translate/auth");
            if (!resp.IsSuccessStatusCode)
            {
                // Avoid wasting time on repeated 404s for 10 minutes
                _edgeCooldownUntil = DateTimeOffset.UtcNow.AddMinutes(10);
                return null;
            }
            var token = (await resp.Content.ReadAsStringAsync()).Trim();
            if (string.IsNullOrEmpty(token)) return null;

            _cachedEdgeToken = token;
            _edgeTokenExpiry = DateTimeOffset.UtcNow.AddMinutes(7);
            return token;
        }
        catch
        {
            _edgeCooldownUntil = DateTimeOffset.UtcNow.AddMinutes(2);
            return null;
        }
        finally
        {
            _tokenLock.Release();
        }
    }

    private async Task<List<string>?> TryEdgeBatchAsync(List<string> texts, string targetLang)
    {
        var edgeTo = targetLang.StartsWith("zh", StringComparison.OrdinalIgnoreCase) ? "zh-Hans" : targetLang;

        for (int attempt = 0; attempt < 2; attempt++)
        {
            var token = await GetEdgeAuthTokenAsync(forceRefresh: attempt > 0);
            if (string.IsNullOrEmpty(token)) return null;

            try
            {
                // Chunk in batches of 25 items to respect payload limits
                var allResults = new List<string>(texts.Count);
                for (int offset = 0; offset < texts.Count; offset += 25)
                {
                    var chunk = texts.Skip(offset).Take(25).ToList();
                    var bodyArr = new JsonArray();
                    foreach (var s in chunk)
                    {
                        bodyArr.Add(new JsonObject { ["Text"] = s });
                    }

                    var url = $"https://api-edge.cognitive.microsofttranslator.com/translate?api-version=3.0&to={Uri.EscapeDataString(edgeTo)}";
                    using var req = new HttpRequestMessage(HttpMethod.Post, url);
                    req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
                    req.Content = new StringContent(bodyArr.ToJsonString(), Encoding.UTF8, "application/json");

                    using var resp = await _http.SendAsync(req);
                    if ((int)resp.StatusCode is 401 or 403 && attempt == 0)
                    {
                        allResults.Clear();
                        break; // retry with refreshed token
                    }
                    if (!resp.IsSuccessStatusCode) return null;

                    var json = await resp.Content.ReadAsStringAsync();
                    var parsed = JsonNode.Parse(json)?.AsArray();
                    if (parsed == null || parsed.Count != chunk.Count) return null;

                    foreach (var item in parsed)
                    {
                        var translated = item?["translations"]?[0]?["text"]?.ToString() ?? "";
                        allResults.Add(translated);
                    }
                }

                if (allResults.Count == texts.Count) return allResults;
            }
            catch
            {
                return null;
            }
        }
        return null;
    }

    private async Task<List<string>?> TryGoogleBatchAsync(List<string> texts, string targetLang)
    {
        var googleTo = targetLang.StartsWith("zh", StringComparison.OrdinalIgnoreCase) ? "zh-CN" : targetLang;
        try
        {
            // For small batches, translate in parallel (capped concurrency); for 1 item, direct call
            var results = new string[texts.Count];
            using var sem = new SemaphoreSlim(4);
            var tasks = texts.Select(async (text, idx) =>
            {
                if (string.IsNullOrEmpty(text))
                {
                    results[idx] = "";
                    return true;
                }
                await sem.WaitAsync();
                try
                {
                    // 2a. Try Google translate_a/single (gtx)
                    var url = $"https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl={Uri.EscapeDataString(googleTo)}&dt=t&q={Uri.EscapeDataString(text)}";
                    using var resp = await _http.GetAsync(url);
                    if (resp.IsSuccessStatusCode)
                    {
                        var raw = await resp.Content.ReadAsStringAsync();
                        var root = JsonNode.Parse(raw)?.AsArray();
                        var segments = root?[0]?.AsArray();
                        if (segments != null)
                        {
                            var sb = new StringBuilder();
                            foreach (var seg in segments)
                            {
                                sb.Append(seg?[0]?.ToString() ?? "");
                            }
                            results[idx] = sb.ToString().Trim();
                            if (!string.IsNullOrEmpty(results[idx])) return true;
                        }
                    }

                    // 2b. Fallback to Google clients5 (dict-chrome-ex) when gtx is rate-limited
                    var urlC5 = $"https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl={Uri.EscapeDataString(googleTo)}&q={Uri.EscapeDataString(text)}";
                    using var respC5 = await _http.GetAsync(urlC5);
                    if (!respC5.IsSuccessStatusCode) return false;
                    var rawC5 = await respC5.Content.ReadAsStringAsync();
                    var parsedC5 = JsonNode.Parse(rawC5);
                    string? trC5 = null;
                    if (parsedC5 is JsonArray arrC5 && arrC5.Count > 0)
                    {
                        trC5 = arrC5[0] is JsonArray inner ? inner[0]?.ToString() : arrC5[0]?.ToString();
                    }
                    results[idx] = (trC5 ?? "").Trim();
                    return !string.IsNullOrEmpty(results[idx]);
                }
                catch
                {
                    return false;
                }
                finally
                {
                    sem.Release();
                }
            }).ToList();

            var outcomes = await Task.WhenAll(tasks);
            return outcomes.Any(ok => ok) ? results.ToList() : null;
        }
        catch
        {
            return null;
        }
    }

    private async Task<List<string>?> TryMyMemoryBatchAsync(List<string> texts, string targetLang)
    {
        var toCode = targetLang.StartsWith("zh", StringComparison.OrdinalIgnoreCase) ? "zh-CN" : "en";
        var fromCode = toCode == "en" ? "zh-CN" : "en";
        try
        {
            var results = new string[texts.Count];
            using var sem = new SemaphoreSlim(3);
            var tasks = texts.Select(async (text, idx) =>
            {
                if (string.IsNullOrEmpty(text))
                {
                    results[idx] = "";
                    return true;
                }
                await sem.WaitAsync();
                try
                {
                    var url = $"https://api.mymemory.translated.net/get?q={Uri.EscapeDataString(text)}&langpair={fromCode}|{toCode}";
                    using var resp = await _http.GetAsync(url);
                    if (!resp.IsSuccessStatusCode) return false;
                    var raw = await resp.Content.ReadAsStringAsync();
                    var root = JsonNode.Parse(raw);
                    var translated = root?["responseData"]?["translatedText"]?.ToString()?.Trim() ?? "";
                    if (string.IsNullOrEmpty(translated) || translated.StartsWith("MYMEMORY WARNING", StringComparison.OrdinalIgnoreCase))
                        return false;
                    results[idx] = translated;
                    return true;
                }
                catch
                {
                    return false;
                }
                finally
                {
                    sem.Release();
                }
            }).ToList();

            var outcomes = await Task.WhenAll(tasks);
            return outcomes.Any(ok => ok) ? results.ToList() : null;
        }
        catch
        {
            return null;
        }
    }
}
