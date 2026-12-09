using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;

namespace HaruEnglishPet;

public partial class SettingsWindow : Window
{
    private const int VK_LBUTTON = 0x01;

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int X;
        public int Y;
    }

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetCursorPos(out POINT lpPoint);

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int vKey);

    private readonly MainWindow _owner;
    private readonly CoreWebView2Environment _env;
    private readonly DispatcherTimer _dragTimer;

    private bool _initStarted = false;
    private bool _isReady = false;
    private bool _isSilentPrewarm = false;
    private bool _hasPositioned = false;
    private bool _isOnboardingMode = false;
    private bool _windowSizedForOnboarding = false;
    private bool _isMaximized = false;
    private bool _isDragging = false;
    private POINT _dragStartCursor;
    private double _dragStartLeft;
    private double _dragStartTop;
    private string _pendingTab = "overview";
    private string? _pendingSubTab = null;

    public bool AllowClose { get; set; } = false;
    public bool IsReady => _isReady;

    public IntPtr WindowHandle => new WindowInteropHelper(this).Handle;

    public SettingsWindow(MainWindow owner, CoreWebView2Environment env)
    {
        _owner = owner;
        _env = env;
        InitializeComponent();

        _dragTimer = new DispatcherTimer(DispatcherPriority.Input)
        {
            Interval = TimeSpan.FromMilliseconds(8)
        };
        _dragTimer.Tick += OnDragTimerTick;

        Closing += OnWindowClosing;
    }

    private void PositionCenteredInWorkArea(double targetW, double targetH)
    {
        var wa = SystemParameters.WorkArea;
        double w = Math.Min(targetW, wa.Width - 28);
        double h = Math.Min(targetH, wa.Height - 28);
        Width = w;
        Height = h;
        Left = wa.Left + Math.Round((wa.Width - w) / 2);
        Top = wa.Top + Math.Round((wa.Height - h) / 2);
    }

    private void EnsureInWorkAreaBounds()
    {
        var wa = SystemParameters.WorkArea;
        if (Left < wa.Left - 40 || Top < wa.Top - 40 || Left > wa.Right - 100 || Top > wa.Bottom - 80 || Width < 600 || Height < 400)
        {
            PositionCenteredInWorkArea(890, 590);
        }
    }

    public void PrewarmSilent()
    {
        if (_isReady || _initStarted) return;
        _isSilentPrewarm = true;
        ShowActivated = false;
        ShowInTaskbar = false;
        Left = -32000;
        Top = -32000;
        // CRITICAL: keep SettingsWebView Visible so Chromium actually finishes first paint in background!
        SettingsWebView.Visibility = Visibility.Visible;
        if (!IsVisible) Show();
        _ = EnsureInitializedAsync();
    }

    public void ShowTab(string tab = "overview", string? subTab = null)
    {
        _isSilentPrewarm = false;
        _pendingTab = string.IsNullOrWhiteSpace(tab) ? "overview" : tab;
        _pendingSubTab = subTab;
        bool needStandardSize = !_hasPositioned || _isOnboardingMode || _windowSizedForOnboarding || Width < 820 || Height < 540 || Left < -1000;
        _isOnboardingMode = false;
        _windowSizedForOnboarding = false;

        if (needStandardSize)
        {
            _hasPositioned = true;
            _isMaximized = false;
            PositionCenteredInWorkArea(890, 590);
        }
        else
        {
            EnsureInWorkAreaBounds();
        }

        // Keep WebView2 background 100% transparent (Alpha = 0) so CSS rounded corners render
        // smoothly with ZERO white corner pixels on Windows!
        SettingsWebView.DefaultBackgroundColor = System.Drawing.Color.Transparent;
        SettingsWebView.Visibility = Visibility.Visible;
        ShowActivated = true;
        Opacity = 1;

        if (!_isReady)
        {
            if (!IsVisible) Show();
            Activate();
            _ = EnsureInitializedAsync();
            return;
        }

        PushTabAndState(_pendingTab, _pendingSubTab, 0);
        if (!IsVisible) Show();
        Activate();
        _owner.NotifySettingsWindowState(true);
    }

    public void ShowOnboarding()
    {
        _isSilentPrewarm = false;
        _pendingTab = "onboarding";
        _pendingSubTab = null;
        _isOnboardingMode = true;
        _windowSizedForOnboarding = true;
        _isMaximized = false;
        _hasPositioned = true;

        PositionCenteredInWorkArea(720, 476);

        SettingsWebView.Visibility = Visibility.Visible;
        ShowActivated = true;
        Opacity = 1;

        if (!_isReady)
        {
            if (!IsVisible) Show();
            Activate();
            _ = EnsureInitializedAsync();
            return;
        }

        PushTabAndState("onboarding", null, 0);
        if (!IsVisible) Show();
        Activate();
        _owner.NotifySettingsWindowState(true);
    }

    private void CompleteViewReveal(int token)
    {
        if (IsVisible)
        {
            SettingsWebView.Visibility = Visibility.Visible;
            Opacity = 1;
            Activate();
        }
    }

    private System.Drawing.Color ResolveThemeBgColor()
    {
        try
        {
            var theme = _owner.GetUiTheme();
            if (string.Equals(theme, "dark", StringComparison.OrdinalIgnoreCase))
                return System.Drawing.Color.FromArgb(255, 15, 23, 42); // #0F172A
        }
        catch { }
        return System.Drawing.Color.FromArgb(255, 248, 250, 252); // #F8FAFC
    }

    public void HideWindow()
    {
        StopDrag();
        bool wasOnboarding = _isOnboardingMode;
        _isOnboardingMode = false;
        // Keep already-rendered Settings DOM intact in memory so next Show() pops up with ZERO flicker!
        if (wasOnboarding)
        {
            PostToWeb(new JsonObject { ["type"] = "settingsWillHide" });
        }
        if (IsVisible) Hide();
        _owner.NotifySettingsWindowState(false);
        if (wasOnboarding) _owner.OnOnboardingDismissed();
    }

    public void PostToWeb(JsonObject msg)
    {
        if (SettingsWebView.CoreWebView2 == null) return;
        Dispatcher.BeginInvoke(() =>
        {
            try
            {
                SettingsWebView.CoreWebView2?.PostWebMessageAsJson(msg.ToJsonString());
            }
            catch { }
        });
    }

    private async Task EnsureInitializedAsync()
    {
        if (_initStarted) return;
        _initStarted = true;
        try
        {
            _owner.LogFromSettings("EnsureInitializedAsync starting...");
            SettingsWebView.DefaultBackgroundColor = System.Drawing.Color.Transparent;
            await SettingsWebView.EnsureCoreWebView2Async(_env);
            SettingsWebView.DefaultBackgroundColor = System.Drawing.Color.Transparent;

            var core = SettingsWebView.CoreWebView2;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.AreDevToolsEnabled = true;

            var wwwroot = Path.Combine(AppContext.BaseDirectory, "wwwroot");
            core.SetVirtualHostNameToFolderMapping(
                "app.local",
                wwwroot,
                CoreWebView2HostResourceAccessKind.Allow);

            core.WebMessageReceived += OnWebMessageReceived;
            core.NavigationCompleted += (_, navArgs) =>
            {
                _owner.LogFromSettings($"NavigationCompleted ok={navArgs.IsSuccess} status={navArgs.WebErrorStatus}");
                if (!navArgs.IsSuccess)
                {
                    Opacity = 1;
                }
            };
            core.Navigate("https://app.local/index.html?view=settings");
        }
        catch (Exception ex)
        {
            _owner.LogFromSettings($"EnsureInitializedAsync EXCEPTION: {ex}");
            Debug.WriteLine($"SettingsWindow init error: {ex}");
            _initStarted = false;
            HideWindow();
        }
    }

    private void PushTabAndState(string tab, string? subTab, int revealToken = 0)
    {
        bool lightweight = !string.Equals(tab, "words", StringComparison.OrdinalIgnoreCase);
        var payload = _owner.BuildSettingsSyncMessage("openSettingsTab", lightweightPacks: lightweight);
        payload["tab"] = tab;
        if (!string.IsNullOrWhiteSpace(subTab))
            payload["subTab"] = subTab;
        payload["maximized"] = _isMaximized;
        payload["revealToken"] = revealToken;
        PostToWeb(payload);
    }

    private void ToggleMaximize(bool? desired = null)
    {
        _isMaximized = desired ?? !_isMaximized;
        var wa = SystemParameters.WorkArea;
        double targetW = _isMaximized ? Math.Min(1040, wa.Width - 28) : Math.Min(890, wa.Width - 28);
        double targetH = _isMaximized ? Math.Min(780, wa.Height - 28) : Math.Min(590, wa.Height - 28);
        double centerX = Left + Width / 2;
        double centerY = Top + Height / 2;

        Width = targetW;
        Height = targetH;
        Left = Math.Clamp(Math.Round(centerX - targetW / 2), wa.Left + 8, Math.Max(wa.Left + 8, wa.Right - targetW - 8));
        Top = Math.Clamp(Math.Round(centerY - targetH / 2), wa.Top + 8, Math.Max(wa.Top + 8, wa.Bottom - targetH - 8));

        PostToWeb(new JsonObject
        {
            ["type"] = "settingsMaximizedState",
            ["maximized"] = _isMaximized
        });
    }

    private void StartDrag()
    {
        if ((GetAsyncKeyState(VK_LBUTTON) & 0x8000) == 0) return;
        if (!GetCursorPos(out _dragStartCursor)) return;
        _dragStartLeft = Left;
        _dragStartTop = Top;
        _isDragging = true;
        _dragTimer.Start();
    }

    private void StopDrag()
    {
        _isDragging = false;
        _dragTimer.Stop();
    }

    private void OnDragTimerTick(object? sender, EventArgs e)
    {
        if (!_isDragging)
        {
            _dragTimer.Stop();
            return;
        }
        bool down = (GetAsyncKeyState(VK_LBUTTON) & 0x8000) != 0;
        if (!down)
        {
            StopDrag();
            return;
        }
        if (!GetCursorPos(out var pt)) return;
        var dpi = VisualTreeHelper.GetDpi(this);
        double dx = (pt.X - _dragStartCursor.X) / dpi.DpiScaleX;
        double dy = (pt.Y - _dragStartCursor.Y) / dpi.DpiScaleY;

        var wa = SystemParameters.WorkArea;
        double w = ActualWidth > 0 ? ActualWidth : Width;
        double h = ActualHeight > 0 ? ActualHeight : Height;
        double targetLeft = Math.Clamp(Math.Round(_dragStartLeft + dx), wa.Left - w + 120, wa.Right - 120);
        double targetTop = Math.Clamp(Math.Round(_dragStartTop + dy), wa.Top, Math.Max(wa.Top, wa.Bottom - 60));

        if (Math.Abs(targetLeft - Left) >= 0.5 || Math.Abs(targetTop - Top) >= 0.5)
        {
            Left = targetLeft;
            Top = targetTop;
        }
    }

    private async void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            var root = JsonNode.Parse(e.WebMessageAsJson)?.AsObject();
            if (root == null) return;
            var type = root["type"]?.ToString();

            switch (type)
            {
                case "settingsReady":
                    _isReady = true;
                    if (_isSilentPrewarm)
                    {
                        _isSilentPrewarm = false;
                        // Pre-render the default overview tab in background then hide cleanly
                        PushTabAndState("overview", null, 0);
                        if (IsVisible) Hide();
                        return;
                    }
                    PushTabAndState(_pendingTab, _pendingSubTab, 0);
                    SettingsWebView.Visibility = Visibility.Visible;
                    Opacity = 1;
                    if (!IsVisible) Show();
                    Activate();
                    _owner.NotifySettingsWindowState(true);
                    return;

                case "settingsViewReady":
                {
                    int token = root["token"]?.GetValue<int>() ?? 0;
                    CompleteViewReveal(token);
                    return;
                }

                case "settingsWinDragStart":
                    StartDrag();
                    return;

                case "settingsWinDragEnd":
                    StopDrag();
                    return;

                case "settingsWinToggleMax":
                    ToggleMaximize();
                    return;

                case "settingsWinClose":
                    HideWindow();
                    return;

                case "openOnboarding":
                    ShowOnboarding();
                    return;

                case "completeOnboarding":
                    HideWindow();
                    _owner.OnOnboardingCompleted();
                    return;

                case "livePetScale":
                {
                    double scale = root["scale"]?.GetValue<double>() ?? 1.0;
                    bool done = root["done"]?.GetValue<bool>() ?? false;
                    _owner.ForwardLivePetScale(scale, done);
                    return;
                }

                case "petAction":
                {
                    var action = root["action"]?.ToString() ?? "happy";
                    _owner.ForwardPetAction(action);
                    return;
                }

                case "startWeakQuiz":
                    HideWindow();
                    _owner.StartQuizBookFromSettings("weak");
                    return;

                case "startQuizBook":
                {
                    var bookId = root["bookId"]?.ToString() ?? "all";
                    HideWindow();
                    _owner.StartQuizBookFromSettings(bookId);
                    return;
                }

                case "startQuizSection":
                {
                    var bookId = root["bookId"]?.ToString() ?? "blender";
                    var uiSection = root["uiSection"]?.ToString() ?? "";
                    HideWindow();
                    _owner.StartQuizSectionFromSettings(bookId, uiSection);
                    return;
                }

                case "cancelTts":
                    _owner.CancelTtsFromSettings();
                    return;

                case "ttsPrewarm":
                    _owner.PrewarmTtsFromSettings(root["items"]?.AsArray());
                    return;

                case "log":
                    _owner.LogFromSettings(root["message"]?.ToString() ?? "");
                    return;

                case "rpc":
                {
                    var id = root["id"]?.ToString() ?? "";
                    var method = root["method"]?.ToString() ?? "";
                    var payload = root["payload"]?.AsObject() ?? new JsonObject();
                    JsonNode? result;
                    try
                    {
                        result = await _owner.HandleRpcFromSettingsAsync(method, payload);
                    }
                    catch (Exception rpcEx)
                    {
                        Debug.WriteLine($"SettingsWindow RPC '{method}' error: {rpcEx}");
                        result = new JsonObject { ["ok"] = false, ["error"] = rpcEx.Message };
                    }
                    PostToWeb(new JsonObject
                    {
                        ["type"] = "rpcResponse",
                        ["id"] = id,
                        ["data"] = result
                    });
                    return;
                }
            }
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"SettingsWindow WebMessage error: {ex}");
        }
    }

    private void OnWindowClosing(object? sender, CancelEventArgs e)
    {
        if (!AllowClose)
        {
            e.Cancel = true;
            HideWindow();
        }
        else
        {
            StopDrag();
        }
    }
}
