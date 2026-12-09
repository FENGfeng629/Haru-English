using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using HaruEnglishPet.Models;
using HaruEnglishPet.Services;
using Microsoft.Web.WebView2.Core;
using Forms = System.Windows.Forms;

namespace HaruEnglishPet;

public partial class MainWindow : Window
{
    private const int GWL_STYLE = -16;
    private const int GWL_EXSTYLE = -20;
    private const long WS_CAPTION = 0x00C00000;
    private static readonly IntPtr HWND_TOPMOST = new(-1);
    private const int WS_EX_TRANSPARENT = 0x00000020;
    private const int WS_EX_TOOLWINDOW = 0x00000080;
    private const int WS_EX_APPWINDOW = 0x00040000;
    private const int WS_EX_LAYERED = 0x00080000;
    private const int WS_EX_NOACTIVATE = 0x08000000;
    private const int VK_LBUTTON = 0x01;
    private const int WM_NCHITTEST = 0x0084;
    private const int WM_MOUSEACTIVATE = 0x0021;
    private const int WM_HOTKEY = 0x0312;
    private const int HOTKEY_ID_TALK = 0x4101;
    private const int HOTKEY_ID_QUIZ = 0x4102;
    private const int HOTKEY_ID_TOGGLE_PET = 0x4103;
    private const int HOTKEY_ID_REVIEW = 0x4104;
    private const int HOTKEY_ID_SCAN = 0x4105;
    private const uint MOD_ALT = 0x0001;
    private const uint MOD_CONTROL = 0x0002;
    private const uint MOD_SHIFT = 0x0004;
    private const uint MOD_WIN = 0x0008;
    private const uint MOD_NOREPEAT = 0x4000;
    private const int HTTRANSPARENT = -1;
    private const int MA_NOACTIVATEANDEAT = 4;
    private const uint SWP_NOSIZE = 0x0001;
    private const uint SWP_NOMOVE = 0x0002;
    private const uint SWP_NOZORDER = 0x0004;
    private const uint SWP_NOACTIVATE = 0x0010;
    private const uint SWP_FRAMECHANGED = 0x0020;

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll", EntryPoint = "GetWindowLong")]
    private static extern int GetWindowLong32(IntPtr hwnd, int index);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr")]
    private static extern IntPtr GetWindowLongPtr64(IntPtr hwnd, int index);

    [DllImport("user32.dll", EntryPoint = "SetWindowLong")]
    private static extern int SetWindowLong32(IntPtr hwnd, int index, int newStyle);

    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtr")]
    private static extern IntPtr SetWindowLongPtr64(IntPtr hwnd, int index, IntPtr newStyle);

    private static long GetWindowStyle(IntPtr hwnd) =>
        IntPtr.Size == 8 ? GetWindowLongPtr64(hwnd, GWL_STYLE).ToInt64() : GetWindowLong32(hwnd, GWL_STYLE);

    private static long GetWindowExStyle(IntPtr hwnd) =>
        IntPtr.Size == 8 ? GetWindowLongPtr64(hwnd, GWL_EXSTYLE).ToInt64() : GetWindowLong32(hwnd, GWL_EXSTYLE);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsZoomed(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    private static void SetWindowExStyle(IntPtr hwnd, long style)
    {
        if (IntPtr.Size == 8)
            SetWindowLongPtr64(hwnd, GWL_EXSTYLE, new IntPtr(style));
        else
            SetWindowLong32(hwnd, GWL_EXSTYLE, (int)style);
    }

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool EnumChildWindows(IntPtr hWndParent, EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetCursorPos(out POINT lpPoint);

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int vKey);

    [DllImport("user32.dll")]
    private static extern bool DestroyIcon(IntPtr hIcon);

    [DllImport("gdi32.dll")]
    private static extern bool DeleteObject(IntPtr hObject);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    [DllImport("shell32.dll")]
    private static extern int SHQueryUserNotificationState(out int pquns);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hWnd, System.Text.StringBuilder lpClassName, int nMaxCount);

    private record HitRect(double X, double Y, double W, double H);

    private readonly StorageService _storage;
    private readonly AiApiService _ai = new();
    private readonly LocalOcrService _localOcr = new();
    private readonly FreeTranslateService _freeTranslate = new();
    private readonly TtsService _tts;
    private readonly CloudSyncService _cloud = new();

    private IntPtr _hwnd;
    private Rect _workArea;
    private bool _isClickThrough = false;
    private bool _isDraggingPet = false;
    private bool _dragKeepWindowFixed = false;
    private bool _dragMoved = false;
    private POINT _dragStartCursor;
    private POINT _lastDragCursor;
    private double _dragStartWinLeft;
    private double _dragStartWinTop;
    private double _dragPetOffsetX;
    private double _dragPetW;
    private double _dragDockW;
    private bool _dragFlipLeft;
    private bool _dragCanFlip;
    private double _dragOrigPetDeskLeft;
    private bool _wasLeftButtonDown = false;
    private bool _leftDownLock = false;
    private enum BoundsMaskStage { Idle, WaitingOverlayPaint, WaitingWindowHide, WaitingReveal, WaitingOverlayHide }

    private bool _petVisible = true;
    private int _boundsRevealToken = 0;
    private DispatcherTimer? _revealFallbackTimer;
    private (double Left, double Top, double Width, double Height, int Token)? _pendingBounds;
    private bool _pendingBoundsHooked = false;
    private int _pendingBoundsTicks = 0;
    private BoundsMaskStage _maskStage = BoundsMaskStage.Idle;
    private Window? _freezeOverlay;
    private System.Windows.Controls.Image? _freezeOverlayImage;
    private CoreWebView2Environment? _webViewEnv;
    private SettingsWindow? _settingsWindow;
    private DispatcherTimer? _restoreFadeTimer;
    private DispatcherTimer? _fullscreenTimer;
    private bool _fullscreenDndEnabled = true;
    private bool _hiddenByFullscreen = false;
    private bool _isFullscreenActive = false;
    private bool _blackboardTaskbarActive = false;
    private bool _isOnboardingActive = false;
    private int _fullscreenConfirmCount = 0;
    private int _visibilitySeq = 0;
    private List<HitRect> _hitRects = new();
    private readonly object _rectLock = new();
    private readonly object _ttsLock = new();
    private CancellationTokenSource? _ttsCts;
    private readonly DispatcherTimer _cursorTimer;
    private POINT _lastReportedCursor;
    private int _cursorReportTick = 0;

    private Forms.NotifyIcon? _trayIcon;
    private Icon? _generatedIcon;

    public MainWindow()
    {
        _storage = new StorageService();
        _tts = new TtsService(_storage.DataDir);
        InitializeComponent();

        // Size MainWindow COMPACTLY around Haru + Side Dock ONLY (~330x480 DIP when idle)
        // NEVER cover the whole desktop so 92%+ of desktop icons & apps are natively clickable!
        _workArea = SystemParameters.WorkArea;
        var settings = _storage.LoadSettings();
        Topmost = settings.AlwaysOnTop;

        double scale = Math.Clamp(settings.PetScale, 0.45, 1.65);
        double petW = Math.Round(260 * scale);
        double petH = Math.Round(460 * scale);
        double petX = settings.PetX;
        double petY = settings.PetY;
        if (petX < 0 || petY < 0 || petX > _workArea.Width - 80 || petY > _workArea.Height - 80)
        {
            petX = Math.Max(16, _workArea.Width - petW - 76);
            petY = Math.Max(20, _workArea.Height - petH - 18);
        }
        bool dockLeft = (_workArea.Width - (petX + petW)) < 74;
        double minX = Math.Max(0, (dockLeft ? petX - 70 : petX) - 14);
        double maxX = Math.Min(_workArea.Width, (dockLeft ? petX + petW : petX + petW + 70) + 14);
        double minY = Math.Max(0, Math.Min(petY, petY + petH - 345) - 14);
        double maxY = Math.Min(_workArea.Height, petY + petH + 14);

        Left = _workArea.Left + minX;
        Top = _workArea.Top + minY;
        Width = Math.Max(240, maxX - minX);
        Height = Math.Max(240, maxY - minY);

        if (!settings.HasCompletedOnboarding)
        {
            _isOnboardingActive = true;
            _petVisible = false;
            Opacity = 0;
        }

        SourceInitialized += OnSourceInitialized;
        Loaded += OnLoaded;

        _cursorTimer = new DispatcherTimer(DispatcherPriority.Input)
        {
            Interval = TimeSpan.FromMilliseconds(32)
        };
        _cursorTimer.Tick += OnCursorTimerTick;
    }

    private bool _loggedFirstHitRect = false;

    private void DebugLog(string message)
    {
        try
        {
            var logPath = Path.Combine(_storage.DataDir, "startup_debug.log");
            File.AppendAllText(logPath, $"[{DateTime.Now:HH:mm:ss.fff}] {message}{Environment.NewLine}");
        }
        catch { }
    }

    private void OnSourceInitialized(object? sender, EventArgs e)
    {
        _hwnd = new WindowInteropHelper(this).Handle;

        // Hook Win32 messages for defense-in-depth click-through
        HwndSource.FromHwnd(_hwnd)?.AddHook(WndProc);

        // Start click-through immediately so desktop icons/apps remain clickable even while WebView2 loads
        SetClickThrough(true, force: true);

        var s = _storage.LoadSettings();
        _fullscreenDndEnabled = s.FullscreenDnd;
        ApplyGlobalHotkeys(s.Hotkeys);
        StartFullscreenWatcher();

        DebugLog($"SourceInitialized hwnd=0x{_hwnd.ToInt64():X} win={Left},{Top},{Width}x{Height} workArea={_workArea.Left},{_workArea.Top},{_workArea.Width}x{_workArea.Height} exStyle=0x{GetWindowExStyle(_hwnd):X}");
    }

    private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg == WM_HOTKEY)
        {
            int id = wParam.ToInt32();
            handled = true;
            if (id == HOTKEY_ID_TALK)
            {
                SendTrayCommand("openTalk");
            }
            else if (id == HOTKEY_ID_QUIZ)
            {
                SendTrayCommand("startQuiz");
            }
            else if (id == HOTKEY_ID_REVIEW)
            {
                SendTrayCommand("startReviewMode");
            }
            else if (id == HOTKEY_ID_SCAN)
            {
                SendTrayCommand("openUiScan");
            }
            else if (id == HOTKEY_ID_TOGGLE_PET)
            {
                _hiddenByFullscreen = false;
                TogglePetVisibility();
            }
            return IntPtr.Zero;
        }
        if (_isClickThrough)
        {
            if (msg == WM_NCHITTEST)
            {
                handled = true;
                return new IntPtr(HTTRANSPARENT);
            }
            if (msg == WM_MOUSEACTIVATE)
            {
                handled = true;
                return new IntPtr(MA_NOACTIVATEANDEAT);
            }
        }
        return IntPtr.Zero;
    }

    private void ApplyGlobalHotkeys(HotkeyConfig? cfg)
    {
        if (_hwnd == IntPtr.Zero) return;
        UnregisterAllHotkeys();
        if (cfg == null) return;
        TryRegisterHotkeyCombo(HOTKEY_ID_TALK, cfg.Talk);
        TryRegisterHotkeyCombo(HOTKEY_ID_QUIZ, cfg.Quiz);
        TryRegisterHotkeyCombo(HOTKEY_ID_REVIEW, cfg.Review);
        TryRegisterHotkeyCombo(HOTKEY_ID_SCAN, cfg.ScanUi);
        TryRegisterHotkeyCombo(HOTKEY_ID_TOGGLE_PET, cfg.TogglePet);
    }

    private void UnregisterAllHotkeys()
    {
        if (_hwnd == IntPtr.Zero) return;
        try { UnregisterHotKey(_hwnd, HOTKEY_ID_TALK); } catch { }
        try { UnregisterHotKey(_hwnd, HOTKEY_ID_QUIZ); } catch { }
        try { UnregisterHotKey(_hwnd, HOTKEY_ID_REVIEW); } catch { }
        try { UnregisterHotKey(_hwnd, HOTKEY_ID_SCAN); } catch { }
        try { UnregisterHotKey(_hwnd, HOTKEY_ID_TOGGLE_PET); } catch { }
    }

    private void TryRegisterHotkeyCombo(int id, string? combo)
    {
        if (string.IsNullOrWhiteSpace(combo)) return;
        uint mods = MOD_NOREPEAT;
        uint vk = 0;
        var parts = combo.Split('+', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        foreach (var raw in parts)
        {
            var p = raw.ToUpperInvariant();
            if (p is "CTRL" or "CONTROL") mods |= MOD_CONTROL;
            else if (p == "ALT") mods |= MOD_ALT;
            else if (p == "SHIFT") mods |= MOD_SHIFT;
            else if (p is "WIN" or "META") mods |= MOD_WIN;
            else if (p.Length == 1 && ((p[0] >= 'A' && p[0] <= 'Z') || (p[0] >= '0' && p[0] <= '9')))
            {
                vk = p[0];
            }
            else if (p.StartsWith("F") && int.TryParse(p[1..], out int fn) && fn >= 1 && fn <= 12)
            {
                vk = (uint)(0x70 + fn - 1);
            }
            else if (p == "SPACE")
            {
                vk = 0x20;
            }
        }
        if (vk != 0 && (mods & ~MOD_NOREPEAT) != 0)
        {
            RegisterHotKey(_hwnd, id, mods, vk);
        }
    }

    private void StartFullscreenWatcher()
    {
        if (_fullscreenTimer != null) return;
        _fullscreenTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(2) };
        _fullscreenTimer.Tick += (_, _) => CheckFullscreenFocusMode();
        _fullscreenTimer.Start();
    }

    private void CheckFullscreenFocusMode()
    {
        if (!_fullscreenDndEnabled)
        {
            _fullscreenConfirmCount = 0;
            if (_hiddenByFullscreen)
            {
                _hiddenByFullscreen = false;
                _isFullscreenActive = false;
                SetPetVisibility(true);
                PostToWeb(new JsonObject { ["type"] = "fullscreenDnd", ["active"] = false });
            }
            return;
        }

        bool fullNow = IsAnotherAppFullscreen();
        if (fullNow)
        {
            // Require 2 consecutive detections before hiding so transient focus shifts / app clicks never flicker-hide Haru
            _fullscreenConfirmCount++;
            if (_fullscreenConfirmCount < 2) return;
        }
        else
        {
            _fullscreenConfirmCount = 0;
        }

        if (fullNow == _isFullscreenActive)
        {
            // While visible & not fullscreen, periodically reinforce Topmost if another app tried to cover our toolwindow
            if (!fullNow && _petVisible && Topmost && _hwnd != IntPtr.Zero && IsVisible)
            {
                SetWindowPos(_hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
            }
            return;
        }

        _isFullscreenActive = fullNow;
        PostToWeb(new JsonObject { ["type"] = "fullscreenDnd", ["active"] = fullNow });

        if (fullNow && _petVisible)
        {
            _hiddenByFullscreen = true;
            SetPetVisibility(false);
        }
        else if (!fullNow && _hiddenByFullscreen)
        {
            _hiddenByFullscreen = false;
            SetPetVisibility(true);
        }
    }

    private bool IsAnotherAppFullscreen()
    {
        try
        {
            IntPtr fg = GetForegroundWindow();
            if (fg == IntPtr.Zero || fg == _hwnd) return false;
            if (_freezeOverlay != null && new WindowInteropHelper(_freezeOverlay).Handle == fg) return false;
            if (_settingsWindow != null && _settingsWindow.WindowHandle == fg) return false;

            // Never treat our own process windows (WebView2 child / Settings / dialogs) as fullscreen
            GetWindowThreadProcessId(fg, out uint fgPid);
            if (fgPid == (uint)Environment.ProcessId) return false;

            var cls = new System.Text.StringBuilder(64);
            GetClassName(fg, cls, cls.Capacity);
            var clsName = cls.ToString();
            if (clsName is "Progman" or "WorkerW" or "Shell_TrayWnd" or "Shell_SecondaryTrayWnd"
                or "NotifyIconOverflowWindow" or "TaskListThumbnailWnd" or "Windows.UI.Core.CoreWindow")
                return false;

            // Only trust true D3D exclusive fullscreen (3) or presentation mode (4).
            // Do NOT treat QUNS_BUSY (2) as fullscreen because normal apps/launchers trigger it!
            if (SHQueryUserNotificationState(out int state) == 0 && (state == 3 || state == 4))
            {
                return true;
            }

            if (GetWindowRect(fg, out var r))
            {
                var scr = Forms.Screen.FromHandle(fg);
                var bounds = scr.Bounds;
                var work = scr.WorkingArea;
                long style = GetWindowStyle(fg);
                bool hasCaption = (style & WS_CAPTION) == WS_CAPTION;

                // A normal maximized desktop app (browser, IDE, Explorer, chat app) is NOT a fullscreen game/video!
                if (IsZoomed(fg) && hasCaption)
                    return false;

                bool coversFullMonitor =
                    r.Left <= bounds.Left + 1 &&
                    r.Top <= bounds.Top + 1 &&
                    r.Right >= bounds.Right - 1 &&
                    r.Bottom >= bounds.Bottom - 1;

                if (!coversFullMonitor) return false;

                // Must either be borderless (no title bar) OR genuinely cover the taskbar area
                bool taskbarExists = bounds.Height > work.Height || bounds.Width > work.Width;
                if (!hasCaption) return true;
                if (taskbarExists && r.Bottom >= bounds.Bottom - 1 && work.Bottom < bounds.Bottom)
                    return true;
            }
        }
        catch { }
        return false;
    }

    private async void OnLoaded(object sender, RoutedEventArgs e)
    {
        InitSystemTray();
        _cursorTimer.Start();
        // Pre-sync Bing server clock immediately in background so first Edge TTS never suffers 403 retry delay
        _ = _tts.WarmupClockAsync();
        await InitWebViewAsync();
        UpdateClickThroughFromCursor(force: true);
    }

    private async Task InitWebViewAsync()
    {
        try
        {
            var userDataFolder = Path.Combine(_storage.DataDir, "WebView2Cache");
            var envOptions = new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required");
            var env = await CoreWebView2Environment.CreateAsync(null, userDataFolder, envOptions);
            _webViewEnv = env;

            WebView.DefaultBackgroundColor = System.Drawing.Color.Transparent;
            await WebView.EnsureCoreWebView2Async(env);
            WebView.DefaultBackgroundColor = System.Drawing.Color.Transparent;

            var core = WebView.CoreWebView2;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.AreDevToolsEnabled = true;

            // Auto-allow microphone for Speech-to-Text
            core.PermissionRequested += (_, args) =>
            {
                if (args.PermissionKind == CoreWebView2PermissionKind.Microphone)
                {
                    args.State = CoreWebView2PermissionState.Allow;
                }
            };

            // Map local wwwroot to secure virtual HTTPS host
            var wwwroot = Path.Combine(AppContext.BaseDirectory, "wwwroot");
            core.SetVirtualHostNameToFolderMapping(
                "app.local",
                wwwroot,
                CoreWebView2HostResourceAccessKind.Allow
            );

            core.WebMessageReceived += OnWebMessageReceived;
            core.NavigationCompleted += (_, navArgs) =>
            {
                DebugLog($"NavigationCompleted ok={navArgs.IsSuccess} status={navArgs.WebErrorStatus}");
            };
            core.ProcessFailed += (_, pfArgs) =>
            {
                DebugLog($"ProcessFailed kind={pfArgs.ProcessFailedKind} reason={pfArgs.Reason}");
            };
            DebugLog($"Navigating to https://app.local/index.html (wwwroot={wwwroot}, exists={Directory.Exists(wwwroot)})");
            core.Navigate("https://app.local/index.html");

            var initSettings = _storage.LoadSettings();
            if (!initSettings.HasCompletedOnboarding && initSettings.LaunchAtStartup && !IsStartupEnabled())
            {
                ApplyStartupSetting(true);
            }
            if (!initSettings.HasCompletedOnboarding)
            {
                _ = Dispatcher.BeginInvoke(() => OpenOnboardingWindow());
            }
            else
            {
                // Background silent prewarm of SettingsWindow 1s after startup (offscreen -32000, ShowActivated=false,
                // SettingsWebView stays Visible so Chromium genuinely renders in background -> <50ms instant open!)
                _ = Task.Delay(1000).ContinueWith(_ =>
                {
                    Dispatcher.BeginInvoke(() =>
                    {
                        if (_webViewEnv == null || _settingsWindow != null) return;
                        _settingsWindow = new SettingsWindow(this, _webViewEnv);
                        _settingsWindow.PrewarmSilent();
                    });
                });
            }
        }
        catch (Exception ex)
        {
            DebugLog($"InitWebViewAsync EXCEPTION: {ex}");
            System.Windows.MessageBox.Show(
                $"初始化 WebView2 失败：{ex.Message}\n请确认已安装 Microsoft Edge WebView2 Runtime。",
                "HaruMate",
                MessageBoxButton.OK,
                MessageBoxImage.Error);
            System.Windows.Application.Current.Shutdown();
        }
    }

    private void OnCursorTimerTick(object? sender, EventArgs e)
    {
        if (_hwnd == IntPtr.Zero || !_petVisible) return;
        if (!TryGetCursorCssCoords(out var pt, out double cssX, out double cssY, out bool inWindow)) return;

        // Hardware left mouse button state
        bool leftButtonDown = (GetAsyncKeyState(VK_LBUTTON) & 0x8000) != 0;
        bool hitRectNow = inWindow && IsPointInHitRects(cssX, cssY);

        // Instant zero-latency press lock: if left button was pressed inside a pet hit-rect,
        // keep click-through disabled until physical button release so fast flicks NEVER drop the drag!
        if (leftButtonDown && !_wasLeftButtonDown)
        {
            _leftDownLock = hitRectNow;
        }
        else if (!leftButtonDown)
        {
            _leftDownLock = false;
            if (_isDraggingPet)
            {
                FinishNativeDrag();
            }
        }
        _wasLeftButtonDown = leftButtonDown;

        bool hit = _isDraggingPet || _leftDownLock || (!leftButtonDown && hitRectNow);
        SetClickThrough(!hit);

        // High-frequency (125Hz) dragging:
        // - When no modal is open: move tight window natively so Haru glides with zero resize/lag.
        // - When Settings/Words modal is open: keep window stationary so modal never moves, stream cursor to JS!
        if (_isDraggingPet && leftButtonDown)
        {
            var dpi = VisualTreeHelper.GetDpi(this);
            double dx = (pt.X - _dragStartCursor.X) / dpi.DpiScaleX;
            double dy = (pt.Y - _dragStartCursor.Y) / dpi.DpiScaleY;
            if (!_dragMoved && Math.Sqrt(dx * dx + dy * dy) > 4.0)
            {
                _dragMoved = true;
                PostToWeb(new JsonObject { ["type"] = "dragStarted" });
            }
            if (_dragMoved)
            {
                if (_dragKeepWindowFixed)
                {
                    if (pt.X != _lastDragCursor.X || pt.Y != _lastDragCursor.Y)
                    {
                        _lastDragCursor = pt;
                        PostToWeb(new JsonObject
                        {
                            ["type"] = "dragMove",
                            ["dx"] = Math.Round(dx, 1),
                            ["dy"] = Math.Round(dy, 1)
                        });
                    }
                }
                else
                {
                    _workArea = GetCurrentMonitorWorkArea();
                    double curW = ActualWidth > 0 ? ActualWidth : Width;
                    double curH = ActualHeight > 0 ? ActualHeight : Height;

                    // Mid-drag seamless edge flip: Haru's body gets edge priority so one single drag
                    // reaches the far-left or far-right desktop edge without the side dock blocking!
                    double unclampedLeft = _dragStartWinLeft + dx;
                    if (_dragCanFlip && _dragDockW > 0 && _dragPetW > 0)
                    {
                        double petDeskLeft = unclampedLeft + _dragPetOffsetX;
                        double petDeskRight = petDeskLeft + _dragPetW;

                        if (!_dragFlipLeft &&
                            petDeskRight >= _workArea.Right - _dragDockW - 24 &&
                            petDeskLeft >= _workArea.Left + _dragDockW + 16)
                        {
                            double shift = Math.Min(_dragDockW, Math.Max(0, curW - (_dragPetOffsetX + _dragPetW) - 14));
                            _dragFlipLeft = true;
                            if (shift > 0)
                            {
                                _dragStartWinLeft -= shift;
                                _dragPetOffsetX += shift;
                                unclampedLeft = _dragStartWinLeft + dx;
                            }
                            PostToWeb(new JsonObject
                            {
                                ["type"] = "dragEdgeFlip",
                                ["flipLeft"] = true,
                                ["shiftX"] = Math.Round(shift)
                            });
                        }
                        else if (_dragFlipLeft &&
                                 petDeskLeft <= _workArea.Left + _dragDockW + 24 &&
                                 petDeskRight <= _workArea.Right - _dragDockW - 16)
                        {
                            double shift = Math.Min(_dragDockW, Math.Max(0, _dragPetOffsetX - 14));
                            _dragFlipLeft = false;
                            if (shift > 0)
                            {
                                _dragStartWinLeft += shift;
                                _dragPetOffsetX -= shift;
                                unclampedLeft = _dragStartWinLeft + dx;
                            }
                            PostToWeb(new JsonObject
                            {
                                ["type"] = "dragEdgeFlip",
                                ["flipLeft"] = false,
                                ["shiftX"] = -Math.Round(shift)
                            });
                        }
                    }

                    double targetLeft = Math.Clamp(unclampedLeft, _workArea.Left, Math.Max(_workArea.Left, _workArea.Right - curW));
                    double targetTop = Math.Clamp(_dragStartWinTop + dy, _workArea.Top, Math.Max(_workArea.Top, _workArea.Bottom - curH));
                    if (Math.Abs(targetLeft - Left) >= 0.5 || Math.Abs(targetTop - Top) >= 0.5)
                    {
                        Left = targetLeft;
                        Top = targetTop;
                    }
                }
            }
            return;
        }

        // Forward cursor coordinates (window-local DIPs) to Haru for smooth desktop eye-tracking (~15Hz)
        _cursorReportTick++;
        if (_cursorReportTick % 4 == 0 &&
            (Math.Abs(pt.X - _lastReportedCursor.X) > 3 || Math.Abs(pt.Y - _lastReportedCursor.Y) > 3))
        {
            _lastReportedCursor = pt;
            PostToWeb(new JsonObject
            {
                ["type"] = "globalCursor",
                ["x"] = Math.Round(cssX, 1),
                ["y"] = Math.Round(cssY, 1)
            });
        }
    }

    private void FinishNativeDrag()
    {
        double releaseCssX = 0;
        double releaseCssY = 0;
        bool wasMoved = _dragMoved;
        if (TryGetCursorCssCoords(out var pt, out double cssX, out double cssY, out _))
        {
            releaseCssX = Math.Round(cssX, 1);
            releaseCssY = Math.Round(cssY, 1);
            var dpi = VisualTreeHelper.GetDpi(this);
            double finalDx = (pt.X - _dragStartCursor.X) / dpi.DpiScaleX;
            double finalDy = (pt.Y - _dragStartCursor.Y) / dpi.DpiScaleY;
            if (Math.Sqrt(finalDx * finalDx + finalDy * finalDy) > 4.0)
                wasMoved = true;
        }
        bool wasFixed = _dragKeepWindowFixed;
        double appliedDx = wasFixed
            ? 0
            : Math.Round((Left + _dragPetOffsetX) - _dragOrigPetDeskLeft);
        double appliedDy = Math.Round(Top - _dragStartWinTop);
        if (Math.Abs(appliedDx) > 2 || Math.Abs(appliedDy) > 2)
            wasMoved = true;
        double winX = Math.Round(Left - _workArea.Left);
        double winY = Math.Round(Top - _workArea.Top);

        _isDraggingPet = false;
        _dragKeepWindowFixed = false;
        _dragMoved = false;
        _dragCanFlip = false;
        SetCursorTimerHighSpeed(false);
        UpdateClickThroughFromCursor();

        PostToWeb(new JsonObject
        {
            ["type"] = "dragFinished",
            ["moved"] = wasMoved,
            ["keepWindowFixed"] = wasFixed,
            ["dx"] = appliedDx,
            ["dy"] = appliedDy,
            ["winX"] = winX,
            ["winY"] = winY,
            ["clickX"] = releaseCssX,
            ["clickY"] = releaseCssY
        });
    }

    private Rect GetCurrentMonitorWorkArea()
    {
        try
        {
            if (_hwnd != IntPtr.Zero)
            {
                var scr = Forms.Screen.FromHandle(_hwnd);
                var waPx = scr.WorkingArea;
                var dpi = VisualTreeHelper.GetDpi(this);
                double sx = dpi.DpiScaleX > 0 ? dpi.DpiScaleX : 1.0;
                double sy = dpi.DpiScaleY > 0 ? dpi.DpiScaleY : 1.0;
                return new Rect(waPx.Left / sx, waPx.Top / sy, waPx.Width / sx, waPx.Height / sy);
            }
        }
        catch { }
        return SystemParameters.WorkArea;
    }

    private void ApplyWindowBounds(double relX, double relY, double w, double h, int token = 0, Rect? freezeRect = null)
    {
        if (_isDraggingPet) return;
        _workArea = GetCurrentMonitorWorkArea();

        double targetW = Math.Clamp(Math.Round(w), 180, _workArea.Width);
        double targetH = Math.Clamp(Math.Round(h), 180, _workArea.Height);
        double targetRelX = Math.Clamp(Math.Round(relX), 0, Math.Max(0, _workArea.Width - targetW));
        double targetRelY = Math.Clamp(Math.Round(relY), 0, Math.Max(0, _workArea.Height - targetH));

        double targetLeft = _workArea.Left + targetRelX;
        double targetTop = _workArea.Top + targetRelY;

        bool originMoved = Math.Abs(Left - targetLeft) >= 2 || Math.Abs(Top - targetTop) >= 2;
        bool sizeChanged = Math.Abs(Width - targetW) >= 2 || Math.Abs(Height - targetH) >= 2;

        // Zero-blink & zero-ghost transition:
        // 1. Capture live screen pixels of [Haru + Side Dock] into a click-through topmost freeze overlay
        //    so Haru and the Side Dock stay 100% motionless without blinking!
        // 2. Hide MainWindow (Opacity = 0) behind the freeze overlay, move/resize HWND invisibly (zero top-left ghost!),
        //    let Chromium paint the final layout, reveal MainWindow (Opacity = 1), then hide the freeze overlay!
        bool maskTransition = token > 0 && originMoved && (sizeChanged || targetLeft < Left - 4 || targetTop < Top - 4);
        if (maskTransition)
        {
            bool froze = _petVisible && freezeRect.HasValue && TryShowFreezeOverlay(freezeRect.Value);
            if (froze)
            {
                _boundsRevealToken = token;
                _pendingBounds = (targetLeft, targetTop, targetW, targetH, token);
                BeginAnimation(OpacityProperty, null);
                _maskStage = BoundsMaskStage.WaitingOverlayPaint;
                _pendingBoundsTicks = 1;
                StartRevealFallbackTimer();
                HookMaskCompositionTick();
                return;
            }
            // Never blank Opacity = 0 without a freeze overlay — apply bounds directly so clicking Haru never flashes invisible!
            ApplyWindowBoundsDirect(targetLeft, targetTop, targetW, targetH);
            if (!_isOnboardingActive && Opacity < 1)
            {
                BeginAnimation(OpacityProperty, null);
                Opacity = 1;
            }
            PostToWeb(new JsonObject
            {
                ["type"] = "windowBoundsApplied",
                ["token"] = token
            });
            return;
        }

        ApplyWindowBoundsDirect(targetLeft, targetTop, targetW, targetH);
    }

    private void HookMaskCompositionTick()
    {
        if (!_pendingBoundsHooked)
        {
            _pendingBoundsHooked = true;
            CompositionTarget.Rendering += OnPendingBoundsCompositionTick;
        }
    }

    private void UnhookMaskCompositionTick()
    {
        if (_pendingBoundsHooked)
        {
            _pendingBoundsHooked = false;
            CompositionTarget.Rendering -= OnPendingBoundsCompositionTick;
        }
    }

    private void OnPendingBoundsCompositionTick(object? sender, EventArgs e)
    {
        if (--_pendingBoundsTicks > 0) return;

        if (_maskStage == BoundsMaskStage.WaitingOverlayPaint)
        {
            // Freeze overlay is now painted on DWM; safely hide MainWindow behind it with ZERO blink!
            BeginAnimation(OpacityProperty, null);
            Opacity = 0;
            _maskStage = BoundsMaskStage.WaitingWindowHide;
            _pendingBoundsTicks = 2;
            return;
        }

        if (_maskStage == BoundsMaskStage.WaitingWindowHide)
        {
            UnhookMaskCompositionTick();
            var pending = _pendingBounds;
            _pendingBounds = null;
            if (pending == null || _isDraggingPet)
            {
                RevealWindowNow(immediate: true);
                return;
            }

            ApplyWindowBoundsDirect(pending.Value.Left, pending.Value.Top, pending.Value.Width, pending.Value.Height);
            _maskStage = BoundsMaskStage.WaitingReveal;
            PostToWeb(new JsonObject
            {
                ["type"] = "windowBoundsApplied",
                ["token"] = pending.Value.Token
            });
            return;
        }

        if (_maskStage == BoundsMaskStage.WaitingOverlayHide)
        {
            UnhookMaskCompositionTick();
            HideFreezeOverlay();
            _maskStage = BoundsMaskStage.Idle;
            return;
        }

        UnhookMaskCompositionTick();
        _maskStage = BoundsMaskStage.Idle;
    }

    private bool TryShowFreezeOverlay(Rect relRect)
    {
        try
        {
            double dipLeft = _workArea.Left + Math.Clamp(Math.Round(relRect.X), 0, Math.Max(0, _workArea.Width - 20));
            double dipTop = _workArea.Top + Math.Clamp(Math.Round(relRect.Y), 0, Math.Max(0, _workArea.Height - 20));
            double dipW = Math.Clamp(Math.Round(relRect.Width), 20, Math.Max(20, _workArea.Right - dipLeft));
            double dipH = Math.Clamp(Math.Round(relRect.Height), 20, Math.Max(20, _workArea.Bottom - dipTop));

            var dpi = VisualTreeHelper.GetDpi(this);
            int pxLeft = (int)Math.Round(dipLeft * dpi.DpiScaleX);
            int pxTop = (int)Math.Round(dipTop * dpi.DpiScaleY);
            int pxW = Math.Max(1, (int)Math.Round(dipW * dpi.DpiScaleX));
            int pxH = Math.Max(1, (int)Math.Round(dipH * dpi.DpiScaleY));

            using var bmp = new Bitmap(pxW, pxH, System.Drawing.Imaging.PixelFormat.Format32bppArgb);
            using (var g = Graphics.FromImage(bmp))
            {
                g.CopyFromScreen(pxLeft, pxTop, 0, 0, new System.Drawing.Size(pxW, pxH), CopyPixelOperation.SourceCopy);
            }

            IntPtr hBitmap = bmp.GetHbitmap();
            BitmapSource src;
            try
            {
                src = Imaging.CreateBitmapSourceFromHBitmap(
                    hBitmap,
                    IntPtr.Zero,
                    Int32Rect.Empty,
                    BitmapSizeOptions.FromEmptyOptions());
                src.Freeze();
            }
            finally
            {
                DeleteObject(hBitmap);
            }

            EnsureFreezeOverlay();
            if (_freezeOverlay == null || _freezeOverlayImage == null) return false;

            _freezeOverlayImage.Source = src;
            _freezeOverlay.Left = dipLeft;
            _freezeOverlay.Top = dipTop;
            _freezeOverlay.Width = dipW;
            _freezeOverlay.Height = dipH;
            _freezeOverlay.Topmost = Topmost;
            if (!_freezeOverlay.IsVisible)
            {
                _freezeOverlay.Show();
            }
            return true;
        }
        catch
        {
            return false;
        }
    }

    private void EnsureFreezeOverlay()
    {
        if (_freezeOverlay != null) return;
        _freezeOverlayImage = new System.Windows.Controls.Image
        {
            Stretch = Stretch.Fill,
            IsHitTestVisible = false
        };
        _freezeOverlay = new Window
        {
            WindowStyle = WindowStyle.None,
            AllowsTransparency = false,
            ResizeMode = ResizeMode.NoResize,
            ShowInTaskbar = false,
            ShowActivated = false,
            Topmost = true,
            IsHitTestVisible = false,
            Content = _freezeOverlayImage
        };
        _freezeOverlay.SourceInitialized += (_, _) =>
        {
            var hwnd = new WindowInteropHelper(_freezeOverlay).Handle;
            if (hwnd != IntPtr.Zero)
            {
                long ex = GetWindowExStyle(hwnd);
                SetWindowExStyle(hwnd, ex | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE);
            }
        };
    }

    private void HideFreezeOverlay()
    {
        if (_freezeOverlay != null && _freezeOverlay.IsVisible)
        {
            _freezeOverlay.Hide();
        }
        if (_freezeOverlayImage != null)
        {
            _freezeOverlayImage.Source = null;
        }
    }

    private void ApplyWindowBoundsDirect(double targetLeft, double targetTop, double targetW, double targetH)
    {
        if (_hwnd != IntPtr.Zero)
        {
            // Single atomic Win32 move+resize avoids 4 separate WPF Left/Top/Width/Height WM_WINDOWPOSCHANGED frames
            var dpi = VisualTreeHelper.GetDpi(this);
            int pxLeft = (int)Math.Round(targetLeft * dpi.DpiScaleX);
            int pxTop = (int)Math.Round(targetTop * dpi.DpiScaleY);
            int pxW = Math.Max(180, (int)Math.Round(targetW * dpi.DpiScaleX));
            int pxH = Math.Max(180, (int)Math.Round(targetH * dpi.DpiScaleY));
            SetWindowPos(_hwnd, IntPtr.Zero, pxLeft, pxTop, pxW, pxH, SWP_NOZORDER | SWP_NOACTIVATE);
        }
        else
        {
            if (Math.Abs(Left - targetLeft) >= 1) Left = targetLeft;
            if (Math.Abs(Top - targetTop) >= 1) Top = targetTop;
            if (Math.Abs(Width - targetW) >= 1) Width = targetW;
            if (Math.Abs(Height - targetH) >= 1) Height = targetH;
        }

        UpdateClickThroughFromCursor();
    }

    private void StartRevealFallbackTimer()
    {
        if (_revealFallbackTimer == null)
        {
            _revealFallbackTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(220) };
            _revealFallbackTimer.Tick += (_, _) => RevealWindowNow(immediate: true);
        }
        _revealFallbackTimer.Stop();
        _revealFallbackTimer.Start();
    }

    private void RevealWindowNow(bool immediate = false)
    {
        _revealFallbackTimer?.Stop();
        if (_isOnboardingActive) return;
        BeginAnimation(OpacityProperty, null);
        if (Opacity < 1) Opacity = 1;

        if (!immediate && _freezeOverlay != null && _freezeOverlay.IsVisible)
        {
            // Keep freeze overlay 1 tick longer until MainWindow (Opacity = 1) is painted on DWM
            _maskStage = BoundsMaskStage.WaitingOverlayHide;
            _pendingBoundsTicks = 1;
            HookMaskCompositionTick();
        }
        else
        {
            UnhookMaskCompositionTick();
            HideFreezeOverlay();
            _maskStage = BoundsMaskStage.Idle;
        }
    }

    private bool TryGetCursorCssCoords(out POINT pt, out double cssX, out double cssY, out bool inWindow)
    {
        cssX = 0;
        cssY = 0;
        inWindow = false;
        if (!GetCursorPos(out pt)) return false;

        var dpi = VisualTreeHelper.GetDpi(this);
        if (GetWindowRect(_hwnd, out var winRect))
        {
            inWindow = pt.X >= winRect.Left && pt.X <= winRect.Right && pt.Y >= winRect.Top && pt.Y <= winRect.Bottom;
            cssX = (pt.X - winRect.Left) / dpi.DpiScaleX;
            cssY = (pt.Y - winRect.Top) / dpi.DpiScaleY;
        }
        else
        {
            inWindow = true;
            cssX = (pt.X / dpi.DpiScaleX) - Left;
            cssY = (pt.Y / dpi.DpiScaleY) - Top;
        }
        return true;
    }

    private bool IsPointInHitRects(double cssX, double cssY)
    {
        lock (_rectLock)
        {
            foreach (var r in _hitRects)
            {
                if (cssX >= r.X && cssX <= r.X + r.W && cssY >= r.Y && cssY <= r.Y + r.H)
                    return true;
            }
        }
        return false;
    }

    private void UpdateClickThroughFromCursor(bool force = false)
    {
        if (_hwnd == IntPtr.Zero || !_petVisible) return;
        if (!TryGetCursorCssCoords(out _, out double cssX, out double cssY, out bool inWindow))
        {
            SetClickThrough(true, force);
            return;
        }
        bool hitRectNow = inWindow && IsPointInHitRects(cssX, cssY);
        bool hit = _isDraggingPet || _leftDownLock || hitRectNow;
        SetClickThrough(!hit, force);
    }

    private void SetCursorTimerHighSpeed(bool highSpeed)
    {
        var target = highSpeed ? TimeSpan.FromMilliseconds(10) : TimeSpan.FromMilliseconds(32);
        if (_cursorTimer.Interval != target)
            _cursorTimer.Interval = target;
    }

    private void SetClickThrough(bool clickThrough, bool force = false)
    {
        if (_hwnd == IntPtr.Zero) return;

        long exStyle = GetWindowExStyle(_hwnd);
        bool actualTransparent = (exStyle & WS_EX_TRANSPARENT) != 0;
        bool hasLayered = (exStyle & WS_EX_LAYERED) != 0;
        bool hasToolWindow = (exStyle & WS_EX_TOOLWINDOW) != 0;
        bool hasAppWindow = (exStyle & WS_EX_APPWINDOW) != 0;
        bool taskbarStyleMatches = _blackboardTaskbarActive ? (!hasToolWindow && hasAppWindow) : (hasToolWindow && !hasAppWindow);

        if (!force && _isClickThrough == clickThrough && actualTransparent == clickThrough && hasLayered && taskbarStyleMatches)
            return;

        _isClickThrough = clickThrough;
        long baseStyle = clickThrough
            ? (exStyle | WS_EX_LAYERED | WS_EX_TRANSPARENT)
            : ((exStyle & ~WS_EX_TRANSPARENT) | WS_EX_LAYERED);
        long nextStyle = _blackboardTaskbarActive
            ? ((baseStyle & ~WS_EX_TOOLWINDOW) | WS_EX_APPWINDOW)
            : ((baseStyle & ~WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW);

        SetWindowExStyle(_hwnd, nextStyle);
        SetWindowPos(_hwnd, IntPtr.Zero, 0, 0, 0, 0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);

        WebView.IsHitTestVisible = !clickThrough;

        // Mirror WS_EX_TRANSPARENT + SWP_FRAMECHANGED on ALL internal WebView2 child HWNDs (Chrome_WidgetWin_*)
        // ONLY runs on actual state transition (never repeated per frame!)
        EnumChildWindows(_hwnd, (childHwnd, _) =>
        {
            long childEx = GetWindowExStyle(childHwnd);
            long nextChildEx = clickThrough
                ? (childEx | WS_EX_TRANSPARENT)
                : (childEx & ~WS_EX_TRANSPARENT);
            if (nextChildEx != childEx)
            {
                SetWindowExStyle(childHwnd, nextChildEx);
                SetWindowPos(childHwnd, IntPtr.Zero, 0, 0, 0, 0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
            }
            return true;
        }, IntPtr.Zero);
    }

    private CancellationTokenSource StartNewTtsCts()
    {
        var next = new CancellationTokenSource();
        CancellationTokenSource? prev;
        lock (_ttsLock)
        {
            prev = _ttsCts;
            _ttsCts = next;
        }
        if (prev != null)
        {
            try { prev.Cancel(); } catch { }
        }
        return next;
    }

    private void ReleaseTtsCts(CancellationTokenSource cts)
    {
        lock (_ttsLock)
        {
            if (ReferenceEquals(_ttsCts, cts))
                _ttsCts = null;
        }
        try { cts.Dispose(); } catch { }
    }

    private void CancelPendingTts()
    {
        CancellationTokenSource? prev;
        lock (_ttsLock)
        {
            prev = _ttsCts;
            _ttsCts = null;
        }
        if (prev != null)
        {
            try { prev.Cancel(); } catch { }
        }
    }

    private async void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            var root = JsonNode.Parse(e.WebMessageAsJson)?.AsObject();
            if (root == null) return;
            var type = root["type"]?.ToString();

            if (type == "log")
            {
                DebugLog($"[JS] {root["message"]?.ToString()}");
                return;
            }

            if (type == "cancelTts")
            {
                CancelPendingTts();
                return;
            }

            if (type == "setWindowBounds")
            {
                double rx = root["x"]?.GetValue<double>() ?? 0;
                double ry = root["y"]?.GetValue<double>() ?? 0;
                double rw = root["w"]?.GetValue<double>() ?? Width;
                double rh = root["h"]?.GetValue<double>() ?? Height;
                int token = root["token"]?.GetValue<int>() ?? 0;
                Rect? freezeRect = null;
                if (root["freezeRect"] is JsonObject fr)
                {
                    double fx = fr["x"]?.GetValue<double>() ?? 0;
                    double fy = fr["y"]?.GetValue<double>() ?? 0;
                    double fw = fr["w"]?.GetValue<double>() ?? 0;
                    double fh = fr["h"]?.GetValue<double>() ?? 0;
                    if (fw >= 40 && fh >= 40)
                        freezeRect = new Rect(fx, fy, fw, fh);
                }
                ApplyWindowBounds(rx, ry, rw, rh, token, freezeRect);
                return;
            }

            if (type == "revealWindow")
            {
                int token = root["token"]?.GetValue<int>() ?? 0;
                if (token == 0 || token >= _boundsRevealToken)
                {
                    RevealWindowNow();
                }
                return;
            }

            if (type == "openSettings")
            {
                var tab = root["tab"]?.ToString() ?? "overview";
                var subTab = root["subTab"]?.ToString();
                OpenSettingsWindow(tab, subTab);
                return;
            }

            if (type == "closeSettings")
            {
                _settingsWindow?.HideWindow();
                return;
            }

            if (type == "ttsPrewarm")
            {
                PrewarmTtsFromSettings(root["items"]?.AsArray());
                return;
            }

            if (type == "setHitRects")
            {
                var arr = root["rects"]?.AsArray();
                var list = new List<HitRect>();
                if (arr != null)
                {
                    foreach (var item in arr)
                    {
                        if (item is JsonObject o)
                        {
                            list.Add(new HitRect(
                                o["x"]?.GetValue<double>() ?? 0,
                                o["y"]?.GetValue<double>() ?? 0,
                                o["w"]?.GetValue<double>() ?? 0,
                                o["h"]?.GetValue<double>() ?? 0
                            ));
                        }
                    }
                }
                lock (_rectLock) { _hitRects = list; }
                UpdateClickThroughFromCursor();
                if (!_loggedFirstHitRect && list.Count > 0)
                {
                    _loggedFirstHitRect = true;
                    DebugLog($"First setHitRects count={list.Count} first=({list[0].X},{list[0].Y},{list[0].W}x{list[0].H})");
                }
                return;
            }

            if (type == "setDragging")
            {
                bool wantDrag = root["dragging"]?.GetValue<bool>() ?? false;
                bool keepFixed = root["keepWindowFixed"]?.GetValue<bool>() ?? false;
                bool leftButtonDown = (GetAsyncKeyState(VK_LBUTTON) & 0x8000) != 0;
                if (wantDrag && leftButtonDown)
                {
                    RevealWindowNow(immediate: true);
                    _isDraggingPet = true;
                    _dragKeepWindowFixed = keepFixed;
                    _dragMoved = false;
                    _lastDragCursor = default;
                    GetCursorPos(out _dragStartCursor);
                    _dragStartWinLeft = Left;
                    _dragStartWinTop = Top;
                    _dragPetOffsetX = root["petOffsetX"]?.GetValue<double>() ?? 0;
                    _dragPetW = root["petW"]?.GetValue<double>() ?? 0;
                    _dragDockW = root["dockW"]?.GetValue<double>() ?? 0;
                    _dragFlipLeft = root["flipLeft"]?.GetValue<bool>() ?? false;
                    _dragCanFlip = root["canFlip"]?.GetValue<bool>() ?? false;
                    _dragOrigPetDeskLeft = Left + _dragPetOffsetX;
                    SetCursorTimerHighSpeed(true);
                    SetClickThrough(false);
                }
                else
                {
                    if (_isDraggingPet)
                    {
                        FinishNativeDrag();
                    }
                    else
                    {
                        SetCursorTimerHighSpeed(false);
                        if (wantDrag && !leftButtonDown)
                        {
                            PostToWeb(new JsonObject { ["type"] = "forceEndDrag" });
                        }
                        UpdateClickThroughFromCursor();
                    }
                }
                return;
            }

            if (type == "rpc")
            {
                var id = root["id"]?.ToString() ?? "";
                var method = root["method"]?.ToString() ?? "";
                var payload = root["payload"]?.AsObject() ?? new JsonObject();
                JsonNode? result;
                try
                {
                    result = await HandleRpcAsync(method, payload, fromSettingsWindow: false);
                }
                catch (Exception rpcEx)
                {
                    Debug.WriteLine($"MainWindow RPC '{method}' error: {rpcEx}");
                    result = new JsonObject { ["ok"] = false, ["error"] = rpcEx.Message };
                }
                PostToWeb(new JsonObject
                {
                    ["type"] = "rpcResponse",
                    ["id"] = id,
                    ["data"] = result
                });
            }
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"WebMessage error: {ex}");
        }
    }

    public void OpenSettingsWindow(string tab = "overview", string? subTab = null)
    {
        Dispatcher.BeginInvoke(() =>
        {
            if (_webViewEnv == null) return;
            _settingsWindow ??= new SettingsWindow(this, _webViewEnv);
            _settingsWindow.ShowTab(tab, subTab);
        });
    }

    public void OpenOnboardingWindow()
    {
        Dispatcher.BeginInvoke(() =>
        {
            if (_webViewEnv == null) return;
            _isOnboardingActive = true;
            _petVisible = false;
            _restoreFadeTimer?.Stop();
            HideFreezeOverlay();
            BeginAnimation(OpacityProperty, null);
            Opacity = 0;
            if (IsVisible) Hide();
            _settingsWindow ??= new SettingsWindow(this, _webViewEnv);
            _settingsWindow.ShowOnboarding();
        });
    }

    public void OnOnboardingCompleted()
    {
        Dispatcher.BeginInvoke(() =>
        {
            _isOnboardingActive = false;
            WebView.Visibility = Visibility.Visible;
            if (!IsVisible) Show();
            SetPetVisibility(true);
            SyncStateToPetWindow();
            PostToWeb(new JsonObject
            {
                ["type"] = "onboardingSummon"
            });
        });
    }

    public void OnOnboardingDismissed()
    {
        Dispatcher.BeginInvoke(() =>
        {
            if (!_isOnboardingActive) return;
            _isOnboardingActive = false;
            WebView.Visibility = Visibility.Visible;
            if (!IsVisible) Show();
            SetPetVisibility(true);
            SyncStateToPetWindow();
        });
    }

    public void NotifySettingsWindowState(bool isOpen)
    {
        PostToWeb(new JsonObject
        {
            ["type"] = "settingsWindowState",
            ["open"] = isOpen
        });
    }

    public string GetUiTheme() => _storage.LoadSettings().UiTheme ?? "light";

    public JsonObject BuildSettingsSyncMessage(string type, bool lightweightPacks = false)
    {
        var settings = _storage.LoadSettings();
        var packs = lightweightPacks
            ? _storage.LoadKnowledgePackSummaries(settings.EnabledBooks)
            : _storage.LoadKnowledgePacksLazy(settings.EnabledBooks);
        return new JsonObject
        {
            ["type"] = type,
            ["settings"] = JsonSerializer.SerializeToNode(settings, StorageService.JsonOptions),
            ["weakWords"] = JsonSerializer.SerializeToNode(_storage.LoadWeakWords(), StorageService.JsonOptions),
            ["stats"] = JsonSerializer.SerializeToNode(_storage.LoadStats(), StorageService.JsonOptions),
            ["vocabProgress"] = JsonSerializer.SerializeToNode(_storage.LoadVocabProgress(), StorageService.JsonOptions),
            ["knowledgePacks"] = JsonSerializer.SerializeToNode(packs, StorageService.JsonOptions),
            ["dataDir"] = _storage.DataDir
        };
    }

    private void SyncStateToSettingsWindow()
    {
        if (_settingsWindow == null || !_settingsWindow.IsReady) return;
        _settingsWindow.PostToWeb(BuildSettingsSyncMessage("syncFromPet", lightweightPacks: true));
    }

    private void SyncStateToPetWindow()
    {
        PostToWeb(BuildSettingsSyncMessage("syncFromSettings"));
    }

    public void ForwardLivePetScale(double scale, bool done)
    {
        PostToWeb(new JsonObject
        {
            ["type"] = "livePetScale",
            ["scale"] = scale,
            ["done"] = done
        });
    }

    public void ForwardPetAction(string action)
    {
        PostToWeb(new JsonObject
        {
            ["type"] = "petAction",
            ["action"] = action
        });
    }

    public void StartQuizBookFromSettings(string bookId = "all")
    {
        Dispatcher.BeginInvoke(() => SendTrayCommand("startQuizBook", JsonValue.Create(bookId)));
    }

    public void StartQuizSectionFromSettings(string bookId, string uiSection)
    {
        Dispatcher.BeginInvoke(() => SendTrayCommand("startQuizSection", new JsonObject
        {
            ["bookId"] = bookId,
            ["uiSection"] = uiSection
        }));
    }

    public void CancelTtsFromSettings() => CancelPendingTts();

    private const string StartupRegKeyPath = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Run";
    private const string StartupAppName = "HaruEnglishPet";

    private static bool IsStartupEnabled()
    {
        try
        {
            using var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(StartupRegKeyPath, false);
            var val = key?.GetValue(StartupAppName) as string;
            return !string.IsNullOrWhiteSpace(val);
        }
        catch
        {
            return false;
        }
    }

    private void ApplyStartupSetting(bool enable)
    {
        try
        {
            using var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(StartupRegKeyPath, true);
            if (key == null) return;
            if (enable)
            {
                var exePath = Environment.ProcessPath;
                if (!string.IsNullOrWhiteSpace(exePath))
                {
                    key.SetValue(StartupAppName, $"\"{exePath}\"");
                }
            }
            else
            {
                key.DeleteValue(StartupAppName, false);
            }
        }
        catch (Exception ex)
        {
            DebugLog($"ApplyStartupSetting({enable}) failed: {ex.Message}");
        }
    }

    public void LogFromSettings(string message) => DebugLog($"[SettingsJS] {message}");

    public void PrewarmTtsFromSettings(JsonArray? itemsArr)
    {
        if (itemsArr == null || itemsArr.Count == 0) return;
        var settings = _storage.LoadSettings();
        var requests = new List<(VoiceConfig voice, string text)>();
        foreach (var item in itemsArr)
        {
            if (item is JsonObject o)
            {
                var txt = o["text"]?.ToString() ?? "";
                if (string.IsNullOrWhiteSpace(txt)) continue;
                var vCfg = o["voice"] != null
                    ? JsonSerializer.Deserialize<VoiceConfig>(o["voice"]!.ToJsonString(), StorageService.JsonOptions) ?? settings.Voice
                    : settings.Voice;
                requests.Add((vCfg, txt));
            }
        }
        if (requests.Count > 0)
        {
            _ = _tts.PrewarmBatchAsync(requests, settings.Api);
        }
    }

    public Task<JsonNode?> HandleRpcFromSettingsAsync(string method, JsonObject payload) =>
        HandleRpcAsync(method, payload, fromSettingsWindow: true);

    private async Task<JsonNode?> HandleRpcAsync(string method, JsonObject payload, bool fromSettingsWindow = false)
    {
        switch (method)
        {
            case "getInitialState":
            {
                var settings = _storage.LoadSettings();
                settings.LaunchAtStartup = IsStartupEnabled();
                var weakWords = _storage.LoadWeakWords();
                var stats = _storage.LoadStats();
                var vocabProgress = _storage.LoadVocabProgress();
                var packs = fromSettingsWindow
                    ? _storage.LoadKnowledgePackSummaries(settings.EnabledBooks)
                    : _storage.LoadKnowledgePacksLazy(settings.EnabledBooks);
                JsonObject? workAreaJson = null;
                JsonObject? winBoundsJson = null;
                Dispatcher.Invoke(() =>
                {
                    _workArea = GetCurrentMonitorWorkArea();
                    SyncTrayChecks(settings);
                    workAreaJson = new JsonObject
                    {
                        ["left"] = _workArea.Left,
                        ["top"] = _workArea.Top,
                        ["width"] = _workArea.Width,
                        ["height"] = _workArea.Height
                    };
                    winBoundsJson = new JsonObject
                    {
                        ["x"] = Math.Round(Left - _workArea.Left),
                        ["y"] = Math.Round(Top - _workArea.Top),
                        ["w"] = Math.Round(Width),
                        ["h"] = Math.Round(Height)
                    };
                });
                return new JsonObject
                {
                    ["settings"] = JsonSerializer.SerializeToNode(settings, StorageService.JsonOptions),
                    ["weakWords"] = JsonSerializer.SerializeToNode(weakWords, StorageService.JsonOptions),
                    ["stats"] = JsonSerializer.SerializeToNode(stats, StorageService.JsonOptions),
                    ["vocabProgress"] = JsonSerializer.SerializeToNode(vocabProgress, StorageService.JsonOptions),
                    ["knowledgePacks"] = JsonSerializer.SerializeToNode(packs, StorageService.JsonOptions),
                    ["dataDir"] = _storage.DataDir,
                    ["knowledgeDir"] = _storage.KnowledgeDir,
                    ["workArea"] = workAreaJson,
                    ["winBounds"] = winBoundsJson
                };
            }

            case "saveSettings":
            {
                var settings = JsonSerializer.Deserialize<AppSettings>(payload.ToJsonString(), StorageService.JsonOptions)
                    ?? new AppSettings();
                if (fromSettingsWindow)
                {
                    // Preserve live dragged pet coordinates so editing settings never snaps Haru back to an older position
                    var current = _storage.LoadSettings();
                    if (current.PetX >= 0 && current.PetY >= 0 && (settings.PetX >= 0 || settings.PetY >= 0))
                    {
                        settings.PetX = current.PetX;
                        settings.PetY = current.PetY;
                    }
                }
                _storage.SaveSettings(settings);
                ApplyStartupSetting(settings.LaunchAtStartup);
                Dispatcher.Invoke(() =>
                {
                    Topmost = settings.AlwaysOnTop;
                    _fullscreenDndEnabled = settings.FullscreenDnd;
                    ApplyGlobalHotkeys(settings.Hotkeys);
                    SyncTrayChecks(settings);
                    UpdateClickThroughFromCursor(force: true);
                });
                if (fromSettingsWindow) SyncStateToPetWindow();
                else SyncStateToSettingsWindow();
                return new JsonObject { ["ok"] = true };
            }

            case "saveWeakWords":
            {
                var wordsNode = payload["words"];
                var list = wordsNode != null
                    ? JsonSerializer.Deserialize<List<WeakWord>>(wordsNode.ToJsonString(), StorageService.JsonOptions) ?? new()
                    : new List<WeakWord>();
                _storage.SaveWeakWords(list);
                if (fromSettingsWindow) SyncStateToPetWindow();
                else SyncStateToSettingsWindow();
                return new JsonObject { ["ok"] = true };
            }

            case "saveStats":
            {
                var stats = JsonSerializer.Deserialize<StudyStats>(payload.ToJsonString(), StorageService.JsonOptions)
                    ?? new StudyStats();
                _storage.SaveStats(stats);
                if (!fromSettingsWindow) SyncStateToSettingsWindow();
                return new JsonObject { ["ok"] = true };
            }

            case "saveVocabProgress":
            {
                var store = JsonSerializer.Deserialize<VocabProgressStore>(payload.ToJsonString(), StorageService.JsonOptions)
                    ?? new VocabProgressStore();
                _storage.SaveVocabProgress(store);
                if (fromSettingsWindow) SyncStateToPetWindow();
                else SyncStateToSettingsWindow();
                return new JsonObject { ["ok"] = true };
            }

            case "loadKnowledgePack":
            {
                var bookId = payload["bookId"]?.ToString() ?? "";
                var loaded = _storage.LoadSingleKnowledgePack(bookId);
                return new JsonObject
                {
                    ["ok"] = loaded != null,
                    ["pack"] = loaded != null ? JsonSerializer.SerializeToNode(loaded, StorageService.JsonOptions) : null
                };
            }

            case "saveKnowledgePack":
            {
                var pack = JsonSerializer.Deserialize<KnowledgePack>(payload.ToJsonString(), StorageService.JsonOptions);
                if (pack == null) return new JsonObject { ["ok"] = false };
                _storage.SaveKnowledgePack(pack);
                if (fromSettingsWindow) SyncStateToPetWindow();
                else SyncStateToSettingsWindow();
                var s = _storage.LoadSettings();
                return new JsonObject
                {
                    ["ok"] = true,
                    ["packs"] = JsonSerializer.SerializeToNode(_storage.LoadKnowledgePacksLazy(s.EnabledBooks), StorageService.JsonOptions)
                };
            }

            case "deleteKnowledgePack":
            {
                var id = payload["id"]?.ToString() ?? "";
                var removed = _storage.DeleteKnowledgePack(id);
                if (fromSettingsWindow) SyncStateToPetWindow();
                else SyncStateToSettingsWindow();
                var s = _storage.LoadSettings();
                return new JsonObject
                {
                    ["ok"] = removed,
                    ["packs"] = JsonSerializer.SerializeToNode(_storage.LoadKnowledgePacksLazy(s.EnabledBooks), StorageService.JsonOptions)
                };
            }

            case "importVocabEntries":
            {
                var targetBookId = payload["targetBookId"]?.ToString() ?? "toefl";
                var name = payload["name"]?.ToString();
                var desc = payload["description"]?.ToString();
                var level = payload["level"]?.ToString();
                var entriesNode = payload["entries"];
                var entries = entriesNode != null
                    ? JsonSerializer.Deserialize<List<KnowledgeEntry>>(entriesNode.ToJsonString(), StorageService.JsonOptions) ?? new()
                    : new List<KnowledgeEntry>();
                var (added, total, pack) = _storage.ImportVocabEntries(targetBookId, name, desc, level, entries);
                if (fromSettingsWindow) SyncStateToPetWindow();
                else SyncStateToSettingsWindow();
                var s = _storage.LoadSettings();
                return new JsonObject
                {
                    ["ok"] = true,
                    ["added"] = added,
                    ["total"] = total,
                    ["targetBookId"] = pack.Id,
                    ["targetName"] = pack.Name,
                    ["packs"] = JsonSerializer.SerializeToNode(_storage.LoadKnowledgePacksLazy(s.EnabledBooks), StorageService.JsonOptions)
                };
            }

            case "openDataFolder":
            {
                var target = payload["sub"]?.ToString() == "knowledge" ? _storage.KnowledgeDir : _storage.DataDir;
                Process.Start(new ProcessStartInfo { FileName = target, UseShellExecute = true });
                return new JsonObject { ["ok"] = true };
            }

            case "exportBackup":
            {
                return Dispatcher.Invoke(() =>
                {
                    var dlg = new Microsoft.Win32.SaveFileDialog
                    {
                        Title = "导出 Haru 学习数据备份",
                        Filter = "JSON 备份文件 (*.json)|*.json",
                        FileName = $"haru-english-backup-{DateTime.Now:yyyyMMdd}.json"
                    };
                    if (dlg.ShowDialog() != true)
                        return new JsonObject { ["ok"] = false, ["cancelled"] = true };
                    var backup = _storage.BuildSyncPayload();
                    File.WriteAllText(dlg.FileName, JsonSerializer.Serialize(backup, StorageService.JsonOptions));
                    return new JsonObject { ["ok"] = true, ["message"] = $"已导出至 {Path.GetFileName(dlg.FileName)}" };
                });
            }

            case "importBackup":
            {
                return Dispatcher.Invoke(() =>
                {
                    var dlg = new Microsoft.Win32.OpenFileDialog
                    {
                        Title = "导入 Haru 学习数据备份",
                        Filter = "JSON 备份文件 (*.json)|*.json"
                    };
                    if (dlg.ShowDialog() != true)
                        return new JsonObject { ["ok"] = false, ["cancelled"] = true };
                    try
                    {
                        var json = File.ReadAllText(dlg.FileName);
                        var remote = JsonSerializer.Deserialize<SyncPayload>(json, StorageService.JsonOptions);
                        if (remote == null)
                            return new JsonObject { ["ok"] = false, ["message"] = "备份文件格式无效" };
                        _storage.ApplyMergedSyncPayload(remote);
                        if (fromSettingsWindow) SyncStateToPetWindow();
                        else SyncStateToSettingsWindow();
                        var sAfterImport = _storage.LoadSettings();
                        return new JsonObject
                        {
                            ["ok"] = true,
                            ["message"] = "已成功合并导入学习记录与生词本",
                            ["weakWords"] = JsonSerializer.SerializeToNode(_storage.LoadWeakWords(), StorageService.JsonOptions),
                            ["stats"] = JsonSerializer.SerializeToNode(_storage.LoadStats(), StorageService.JsonOptions),
                            ["knowledgePacks"] = JsonSerializer.SerializeToNode(_storage.LoadKnowledgePacksLazy(sAfterImport.EnabledBooks), StorageService.JsonOptions),
                            ["settings"] = JsonSerializer.SerializeToNode(sAfterImport, StorageService.JsonOptions)
                        };
                    }
                    catch (Exception ex)
                    {
                        return new JsonObject { ["ok"] = false, ["message"] = $"导入失败：{ex.Message}" };
                    }
                });
            }

            case "browseModelFile":
            {
                return Dispatcher.Invoke(() =>
                {
                    var dlg = new Microsoft.Win32.OpenFileDialog
                    {
                        Title = "选择 Live2D 模型文件 (*.model3.json)",
                        Filter = "Live2D Cubism 4 模型 (*.model3.json)|*.model3.json|JSON 文件 (*.json)|*.json"
                    };
                    if (dlg.ShowDialog() != true)
                        return new JsonObject { ["ok"] = false, ["cancelled"] = true };
                    var fullPath = dlg.FileName;
                    var wwwroot = Path.Combine(AppContext.BaseDirectory, "wwwroot");
                    if (fullPath.StartsWith(wwwroot, StringComparison.OrdinalIgnoreCase))
                    {
                        var rel = Path.GetRelativePath(wwwroot, fullPath).Replace('\\', '/');
                        return new JsonObject { ["ok"] = true, ["modelUrl"] = rel };
                    }
                    var dir = Path.GetDirectoryName(fullPath);
                    var fileName = Path.GetFileName(fullPath);
                    if (!string.IsNullOrEmpty(dir) && WebView.CoreWebView2 != null)
                    {
                        WebView.CoreWebView2.SetVirtualHostNameToFolderMapping(
                            "localmodel.local",
                            dir,
                            CoreWebView2HostResourceAccessKind.Allow);
                        return new JsonObject { ["ok"] = true, ["modelUrl"] = $"https://localmodel.local/{Uri.EscapeDataString(fileName)}" };
                    }
                    return new JsonObject { ["ok"] = false, ["message"] = "无法映射该模型目录" };
                });
            }

            case "aiChat":
            {
                var settings = _storage.LoadSettings();
                var userMsg = payload["message"]?.ToString() ?? "";
                var imageDataUrl = payload["imageDataUrl"]?.ToString();
                var history = payload["history"] != null
                    ? JsonSerializer.Deserialize<List<ChatTurn>>(payload["history"]!.ToJsonString(), StorageService.JsonOptions) ?? new()
                    : new List<ChatTurn>();
                var weak = _storage.LoadWeakWords();
                var progress = _storage.LoadVocabProgress();
                var activePool = progress.Items.Values
                    .Where(p => p.Status is "learning" or "reviewing" && !string.IsNullOrWhiteSpace(p.Word))
                    .OrderByDescending(p => p.UnlockedDate == DateTime.Now.ToString("yyyy-MM-dd"))
                    .ThenBy(p => p.NextReviewAt)
                    .Select(p => p.Word)
                    .ToList();
                // Pick 2-3 varied words from current learning/reviewing pool for natural dialogue reinforcement
                var rng = Random.Shared;
                var activeStudyWords = activePool.Count <= 3
                    ? activePool
                    : activePool.Take(10).OrderBy(_ => rng.Next()).Take(3).ToList();
                return await _ai.ChatAsync(settings.Api, settings.EnglishLevel, userMsg, history, weak, settings.CorrectionStyle, activeStudyWords, imageDataUrl);
            }

            case "freeTranslate":
            {
                var toLang = payload["to"]?.ToString();
                var list = new List<string>();
                if (payload["texts"] is JsonArray arr)
                {
                    foreach (var n in arr)
                    {
                        list.Add(n?.ToString() ?? "");
                    }
                }
                else
                {
                    var single = payload["text"]?.ToString() ?? "";
                    if (!string.IsNullOrWhiteSpace(single)) list.Add(single);
                }
                return await _freeTranslate.TranslateBatchAsync(list, toLang);
            }

            case "aiTranslate":
            {
                var settings = _storage.LoadSettings();
                var text = payload["text"]?.ToString() ?? "";

                // If AI API is configured (or local Ollama), use full AI translation with grammar & keywords
                var aiRes = await _ai.TranslateAsync(settings.Api, text, settings.EnglishLevel);
                var isOffline = aiRes["offline"]?.GetValue<bool>() == true;
                var isOk = aiRes["ok"]?.GetValue<bool>() == true;
                if (isOk && !isOffline)
                {
                    return aiRes;
                }

                // Seamless fallback to keyless multi-source free sentence translator
                var isZhInput = FreeTranslateService.ContainsChinese(text);
                var freeRes = await _freeTranslate.TranslateBatchAsync(new[] { text }, isZhInput ? "en" : "zh-Hans");
                if (freeRes["ok"]?.GetValue<bool>() == true && freeRes["translations"] is JsonArray trArr && trArr.Count > 0)
                {
                    var translated = trArr[0]?.ToString() ?? "";
                    return new JsonObject
                    {
                        ["ok"] = true,
                        ["isFreeTranslate"] = true,
                        ["provider"] = freeRes["provider"]?.ToString() ?? "edge",
                        ["original"] = text,
                        ["spokenEnglish"] = isZhInput ? translated : text,
                        ["translation"] = isZhInput ? text : translated,
                        ["phonetic"] = "",
                        ["grammarNote"] = "当前由免费基础翻译提供 · 配置 AI API 可解锁语法精讲",
                        ["emotion"] = "friendly",
                        ["keyWords"] = new JsonArray()
                    };
                }

                return new JsonObject
                {
                    ["ok"] = false,
                    ["original"] = text,
                    ["spokenEnglish"] = text,
                    ["translation"] = freeRes["error"]?.ToString() ?? "免费翻译服务暂时不可达，请检查网络后重试。",
                    ["phonetic"] = "",
                    ["grammarNote"] = "",
                    ["emotion"] = "shy",
                    ["keyWords"] = new JsonArray()
                };
            }

            case "readClipboardImage":
            {
                return await Dispatcher.InvokeAsync(() =>
                {
                    try
                    {
                        if (!System.Windows.Clipboard.ContainsImage())
                        {
                            return new JsonObject
                            {
                                ["ok"] = false,
                                ["empty"] = true,
                                ["error"] = "剪贴板中暂无图片"
                            };
                        }

                        var bmp = System.Windows.Clipboard.GetImage();
                        if (bmp == null)
                        {
                            return new JsonObject
                            {
                                ["ok"] = false,
                                ["empty"] = true,
                                ["error"] = "无法读取剪贴板图片"
                            };
                        }

                        System.Windows.Media.Imaging.BitmapSource source = bmp;
                        const double maxDim = 1440.0;
                        if (source.PixelWidth > maxDim || source.PixelHeight > maxDim)
                        {
                            double scale = maxDim / Math.Max(source.PixelWidth, source.PixelHeight);
                            source = new System.Windows.Media.Imaging.TransformedBitmap(
                                source,
                                new System.Windows.Media.ScaleTransform(scale, scale));
                        }

                        var encoder = new System.Windows.Media.Imaging.JpegBitmapEncoder { QualityLevel = 88 };
                        encoder.Frames.Add(System.Windows.Media.Imaging.BitmapFrame.Create(source));
                        using var ms = new MemoryStream();
                        encoder.Save(ms);
                        var base64 = Convert.ToBase64String(ms.ToArray());
                        return new JsonObject
                        {
                            ["ok"] = true,
                            ["dataUrl"] = $"data:image/jpeg;base64,{base64}"
                        };
                    }
                    catch (Exception ex)
                    {
                        return new JsonObject
                        {
                            ["ok"] = false,
                            ["error"] = $"读取剪贴板图片失败：{ex.Message}"
                        };
                    }
                });
            }

            case "ocrAnalyzeUiScreenshot":
            {
                var imageDataUrl = payload["imageDataUrl"]?.ToString() ?? "";
                return await _localOcr.ExtractUiPhrasesAsync(imageDataUrl);
            }

            case "aiAnalyzeUiScreenshot":
            {
                var settings = _storage.LoadSettings();
                var imageDataUrl = payload["imageDataUrl"]?.ToString() ?? "";
                var hint = payload["hint"]?.ToString();

                // Engine A: Try configured Vision AI / local Ollama first
                var aiRes = await _ai.AnalyzeUiScreenshotAsync(settings.Api, imageDataUrl, hint);
                if (aiRes["ok"]?.GetValue<bool>() == true)
                {
                    aiRes["engine"] = "vision_ai";
                    return aiRes;
                }

                // Engine B: Seamless fallback to Windows native offline OCR
                var ocrRes = await _localOcr.ExtractUiPhrasesAsync(imageDataUrl);
                if (ocrRes["ok"]?.GetValue<bool>() == true)
                {
                    ocrRes["fallbackReason"] = aiRes["needApiConfig"]?.GetValue<bool>() == true
                        ? "no_api_key"
                        : (aiRes["error"]?.ToString() ?? "vision_unavailable");
                    return ocrRes;
                }

                return ocrRes;
            }

            case "aiTranscribe":
            {
                var settings = _storage.LoadSettings();
                var audioBase64 = payload["audioBase64"]?.ToString() ?? "";
                var mimeType = payload["mimeType"]?.ToString() ?? "audio/webm";
                return await _ai.TranscribeAudioAsync(settings.Api, audioBase64, mimeType);
            }

            case "aiTestConnection":
            {
                var apiCfg = JsonSerializer.Deserialize<ApiConfig>(payload.ToJsonString(), StorageService.JsonOptions)
                    ?? _storage.LoadSettings().Api;
                return await _ai.TestConnectionAsync(apiCfg);
            }

            case "ttsSynthesize":
            {
                var cts = StartNewTtsCts();
                try
                {
                    var settings = _storage.LoadSettings();
                    var voiceCfg = payload["voice"] != null
                        ? JsonSerializer.Deserialize<VoiceConfig>(payload["voice"]!.ToJsonString(), StorageService.JsonOptions) ?? settings.Voice
                        : settings.Voice;
                    var text = payload["text"]?.ToString() ?? "";
                    return await _tts.SynthesizeAsync(voiceCfg, settings.Api, text, cts.Token);
                }
                catch (OperationCanceledException)
                {
                    return new JsonObject { ["ok"] = false, ["cancelled"] = true };
                }
                finally
                {
                    ReleaseTtsCts(cts);
                }
            }

            case "cloudSync":
            {
                var settings = _storage.LoadSettings();
                var cloudCfg = payload["config"] != null
                    ? JsonSerializer.Deserialize<CloudSyncConfig>(payload["config"]!.ToJsonString(), StorageService.JsonOptions) ?? settings.CloudSync
                    : settings.CloudSync;
                var mode = payload["mode"]?.ToString() ?? "merge";
                var syncRes = await _cloud.SyncAsync(cloudCfg, _storage, mode);
                if (syncRes["ok"]?.GetValue<bool>() == true)
                {
                    var sAfterSync = _storage.LoadSettings();
                    syncRes["weakWords"] = JsonSerializer.SerializeToNode(_storage.LoadWeakWords(), StorageService.JsonOptions);
                    syncRes["stats"] = JsonSerializer.SerializeToNode(_storage.LoadStats(), StorageService.JsonOptions);
                    syncRes["knowledgePacks"] = JsonSerializer.SerializeToNode(_storage.LoadKnowledgePacksLazy(sAfterSync.EnabledBooks), StorageService.JsonOptions);
                    syncRes["settings"] = JsonSerializer.SerializeToNode(sAfterSync, StorageService.JsonOptions);
                    if (fromSettingsWindow) SyncStateToPetWindow();
                    else SyncStateToSettingsWindow();
                }
                return syncRes;
            }

            case "setBlackboardWindowState":
            {
                var action = (payload["action"]?.ToString() ?? "").ToLowerInvariant();
                await Dispatcher.InvokeAsync(() =>
                {
                    if (action == "enter")
                    {
                        // Do NOT toggle ShowInTaskbar on enter/exit (toggling ShowInTaskbar forces a Win32 frame recreate that flashes Haru!)
                        Title = "HaruMate 黑板课堂";
                        if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
                        UpdateClickThroughFromCursor(force: true);
                    }
                    else if (action == "minimize")
                    {
                        _blackboardTaskbarActive = true;
                        UpdateClickThroughFromCursor(force: true);
                        ShowInTaskbar = true;
                        WindowState = WindowState.Minimized;
                    }
                    else if (action == "exit")
                    {
                        _blackboardTaskbarActive = false;
                        if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
                        if (ShowInTaskbar) ShowInTaskbar = false;
                        Title = "HaruMate";
                        UpdateClickThroughFromCursor(force: true);
                    }
                });
                return new JsonObject { ["ok"] = true };
            }

            case "toggleHidePet":
            {
                Dispatcher.Invoke(() => TogglePetVisibility());
                return new JsonObject { ["ok"] = true };
            }

            case "hideToTray":
            {
                Dispatcher.Invoke(() =>
                {
                    SetPetVisibility(false);
                    try
                    {
                        _trayIcon?.ShowBalloonTip(
                            2600,
                            "Haru 英语桌宠已在后台运行",
                            "桌面已清空不占用显示；双击右下角托盘图标或右键可随时恢复显示。",
                            Forms.ToolTipIcon.Info);
                    }
                    catch { }
                });
                return new JsonObject { ["ok"] = true };
            }

            case "quitApp":
            {
                Dispatcher.Invoke(() =>
                {
                    CleanupTray();
                    System.Windows.Application.Current.Shutdown();
                });
                return new JsonObject { ["ok"] = true };
            }

            default:
                return new JsonObject { ["ok"] = false, ["error"] = $"Unknown method: {method}" };
        }
    }

    private void PostToWeb(JsonObject msg)
    {
        if (WebView.CoreWebView2 == null) return;
        Dispatcher.BeginInvoke(() =>
        {
            try
            {
                WebView.CoreWebView2?.PostWebMessageAsJson(msg.ToJsonString());
            }
            catch { }
        });
    }

    private void SendTrayCommand(string command, JsonNode? value = null)
    {
        if (!_petVisible && command != "toggleVisible")
        {
            SetPetVisibility(true);
        }
        PostToWeb(new JsonObject
        {
            ["type"] = "trayCommand",
            ["command"] = command,
            ["value"] = value
        });
    }

    private Window? _trayPopup;

    private void InitSystemTray()
    {
        _generatedIcon = CreateTrayIcon();
        _trayIcon = new Forms.NotifyIcon
        {
            Icon = _generatedIcon,
            Text = "HaruMate · 桌面英语伙伴",
            Visible = true
        };

        _trayIcon.MouseUp += (_, e) =>
        {
            if (e.Button == Forms.MouseButtons.Right)
            {
                Dispatcher.BeginInvoke(ShowTrayCardMenu);
            }
        };

        _trayIcon.DoubleClick += (_, _) =>
        {
            bool wasHidden = !_petVisible;
            SetPetVisibility(true);
            if (!wasHidden)
            {
                SendTrayCommand("openBlackboard");
            }
        };
    }

    private void ShowTrayCardMenu()
    {
        try
        {
            _trayPopup?.Close();
        }
        catch { }

        var settings = _storage.LoadSettings();
        bool isDark = string.Equals(settings.UiTheme, "dark", StringComparison.OrdinalIgnoreCase);
        var bgBrush = new SolidColorBrush(isDark ? System.Windows.Media.Color.FromRgb(22, 26, 36) : System.Windows.Media.Color.FromRgb(255, 255, 255));
        var borderBrush = new SolidColorBrush(isDark ? System.Windows.Media.Color.FromRgb(51, 59, 78) : System.Windows.Media.Color.FromRgb(226, 232, 240));
        var textBrush = new SolidColorBrush(isDark ? System.Windows.Media.Color.FromRgb(241, 245, 249) : System.Windows.Media.Color.FromRgb(30, 41, 59));
        var subBrush = new SolidColorBrush(isDark ? System.Windows.Media.Color.FromRgb(148, 163, 184) : System.Windows.Media.Color.FromRgb(100, 116, 139));
        var hoverBrush = new SolidColorBrush(isDark ? System.Windows.Media.Color.FromArgb(42, 245, 158, 11) : System.Windows.Media.Color.FromArgb(30, 245, 158, 11));
        var accentBrush = new SolidColorBrush(System.Windows.Media.Color.FromRgb(245, 158, 11));
        var dangerBrush = new SolidColorBrush(isDark ? System.Windows.Media.Color.FromRgb(248, 113, 113) : System.Windows.Media.Color.FromRgb(220, 38, 38));

        var stack = new System.Windows.Controls.StackPanel { Margin = new Thickness(6) };

        // Header badge
        var header = new System.Windows.Controls.DockPanel { Margin = new Thickness(10, 6, 10, 6) };
        var dot = new System.Windows.Shapes.Ellipse
        {
            Width = 8,
            Height = 8,
            Fill = accentBrush,
            Margin = new Thickness(0, 0, 7, 0),
            VerticalAlignment = VerticalAlignment.Center
        };
        var titleTxt = new System.Windows.Controls.TextBlock
        {
            Text = "HaruMate",
            FontSize = 12,
            FontWeight = FontWeights.Bold,
            Foreground = subBrush,
            VerticalAlignment = VerticalAlignment.Center
        };
        header.Children.Add(dot);
        header.Children.Add(titleTxt);
        stack.Children.Add(header);

        var sepTop = new System.Windows.Controls.Border
        {
            Height = 1,
            Background = borderBrush,
            Margin = new Thickness(8, 0, 8, 5)
        };
        stack.Children.Add(sepTop);

        Window? popup = null;
        void AddMenuItem(string icon, string label, Action onClick, bool isDanger = false)
        {
            var btn = new System.Windows.Controls.Border
            {
                Background = System.Windows.Media.Brushes.Transparent,
                CornerRadius = new CornerRadius(9),
                Padding = new Thickness(10, 8, 10, 8),
                Cursor = System.Windows.Input.Cursors.Hand
            };
            var row = new System.Windows.Controls.StackPanel { Orientation = System.Windows.Controls.Orientation.Horizontal };
            row.Children.Add(new System.Windows.Controls.TextBlock
            {
                Text = icon,
                FontSize = 13,
                Width = 22,
                Foreground = isDanger ? dangerBrush : accentBrush,
                VerticalAlignment = VerticalAlignment.Center
            });
            row.Children.Add(new System.Windows.Controls.TextBlock
            {
                Text = label,
                FontSize = 13,
                FontWeight = FontWeights.Medium,
                Foreground = isDanger ? dangerBrush : textBrush,
                VerticalAlignment = VerticalAlignment.Center
            });
            btn.Child = row;
            btn.MouseEnter += (_, _) => btn.Background = hoverBrush;
            btn.MouseLeave += (_, _) => btn.Background = System.Windows.Media.Brushes.Transparent;
            btn.MouseLeftButtonUp += (_, _) =>
            {
                try { popup?.Close(); } catch { }
                onClick();
            };
            stack.Children.Add(btn);
        }

        AddMenuItem("✨", _petVisible ? "显示 / 召唤 Haru" : "显示 / 召唤 Haru（已隐藏）", () => SetPetVisibility(true));
        AddMenuItem("📋", "展开小黑板", () => SendTrayCommand("openBlackboard"));
        AddMenuItem("⚡", "立即抽查单词", () => SendTrayCommand("startQuiz"));
        AddMenuItem("⚙", "打开偏好设置", () => OpenSettingsWindow("overview", null));
        stack.Children.Add(new System.Windows.Controls.Border
        {
            Height = 1,
            Background = borderBrush,
            Margin = new Thickness(8, 5, 8, 5)
        });
        AddMenuItem("⏻", "退出 HaruMate", () =>
        {
            CleanupTray();
            System.Windows.Application.Current.Shutdown();
        }, isDanger: true);

        var card = new System.Windows.Controls.Border
        {
            Background = bgBrush,
            BorderBrush = borderBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(14),
            Margin = new Thickness(10),
            Effect = new System.Windows.Media.Effects.DropShadowEffect
            {
                BlurRadius = 18,
                ShadowDepth = 4,
                Opacity = isDark ? 0.52 : 0.22,
                Color = Colors.Black
            },
            Child = stack
        };

        popup = new Window
        {
            WindowStyle = WindowStyle.None,
            AllowsTransparency = true,
            Background = System.Windows.Media.Brushes.Transparent,
            ResizeMode = ResizeMode.NoResize,
            ShowInTaskbar = false,
            Topmost = true,
            SizeToContent = SizeToContent.WidthAndHeight,
            MinWidth = 216,
            Content = card
        };

        popup.Deactivated += (_, _) =>
        {
            try { popup.Close(); } catch { }
        };
        popup.KeyDown += (_, e) =>
        {
            if (e.Key == System.Windows.Input.Key.Escape)
            {
                try { popup.Close(); } catch { }
            }
        };

        _trayPopup = popup;
        popup.Loaded += (_, _) =>
        {
            var wa = SystemParameters.WorkArea;
            double pw = popup.ActualWidth > 0 ? popup.ActualWidth : 216;
            double ph = popup.ActualHeight > 0 ? popup.ActualHeight : 230;
            if (GetCursorPos(out var pt))
            {
                var dpi = VisualTreeHelper.GetDpi(popup);
                double cx = pt.X / (dpi.DpiScaleX > 0 ? dpi.DpiScaleX : 1.0);
                double cy = pt.Y / (dpi.DpiScaleY > 0 ? dpi.DpiScaleY : 1.0);
                popup.Left = Math.Clamp(cx - pw + 18, wa.Left + 8, Math.Max(wa.Left + 8, wa.Right - pw - 8));
                popup.Top = Math.Clamp(cy - ph + 6, wa.Top + 8, Math.Max(wa.Top + 8, wa.Bottom - ph - 8));
            }
            else
            {
                popup.Left = Math.Max(wa.Left + 8, wa.Right - pw - 12);
                popup.Top = Math.Max(wa.Top + 8, wa.Bottom - ph - 12);
            }
        };

        popup.Show();
        popup.Activate();
    }

    private void SyncTrayChecks(AppSettings s) { }

    private void TogglePetVisibility() => SetPetVisibility(!_petVisible);

    private void SetPetVisibility(bool visible)
    {
        int seq = ++_visibilitySeq;
        _petVisible = visible;
        _restoreFadeTimer?.Stop();
        HideFreezeOverlay();
        UnhookMaskCompositionTick();
        _maskStage = BoundsMaskStage.Idle;

        if (visible)
        {
            // Tray card menu dynamically reflects _petVisible on open
            BeginAnimation(OpacityProperty, null);
            Opacity = 0;
            if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
            Show();
            if (Topmost && _hwnd != IntPtr.Zero)
            {
                SetWindowPos(_hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
            }
            UpdateClickThroughFromCursor(force: true);
            PostToWeb(new JsonObject { ["type"] = "petRestored" });

            // Wait ~28ms so WebView2 resumes & renders a fresh Live2D frame before smoothly fading in
            _restoreFadeTimer ??= new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(28) };
            _restoreFadeTimer.Stop();
            EventHandler? onTick = null;
            onTick = (_, _) =>
            {
                _restoreFadeTimer.Tick -= onTick;
                _restoreFadeTimer.Stop();
                if (seq != _visibilitySeq || !_petVisible) return;
                var fadeIn = new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(220))
                {
                    EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut }
                };
                fadeIn.Completed += (_, _) =>
                {
                    if (seq == _visibilitySeq && _petVisible)
                    {
                        BeginAnimation(OpacityProperty, null);
                        Opacity = 1;
                    }
                };
                BeginAnimation(OpacityProperty, fadeIn);
            };
            _restoreFadeTimer.Tick += onTick;
            _restoreFadeTimer.Start();
        }
        else
        {
            // Tray card menu dynamically reflects _petVisible on open
            if (!IsVisible) return;
            var fadeOut = new DoubleAnimation(Opacity, 0, TimeSpan.FromMilliseconds(160))
            {
                EasingFunction = new CubicEase { EasingMode = EasingMode.EaseIn }
            };
            fadeOut.Completed += (_, _) =>
            {
                if (seq == _visibilitySeq && !_petVisible)
                {
                    Hide();
                    BeginAnimation(OpacityProperty, null);
                    Opacity = 1;
                }
            };
            BeginAnimation(OpacityProperty, fadeOut);
        }
    }

    public void CleanupTray()
    {
        CancelPendingTts();
        UnregisterAllHotkeys();
        _cursorTimer.Stop();
        _fullscreenTimer?.Stop();
        _restoreFadeTimer?.Stop();
        _revealFallbackTimer?.Stop();
        UnhookMaskCompositionTick();
        if (_settingsWindow != null)
        {
            try
            {
                _settingsWindow.AllowClose = true;
                _settingsWindow.Close();
            }
            catch { }
            _settingsWindow = null;
        }
        if (_freezeOverlay != null)
        {
            try { _freezeOverlay.Close(); } catch { }
            _freezeOverlay = null;
            _freezeOverlayImage = null;
        }
        if (_trayIcon != null)
        {
            _trayIcon.Visible = false;
            _trayIcon.Dispose();
            _trayIcon = null;
        }
        _generatedIcon?.Dispose();
        _generatedIcon = null;
    }

    private static Icon CreateTrayIcon()
    {
        try
        {
            var icoPath = Path.Combine(AppContext.BaseDirectory, "haru.ico");
            if (File.Exists(icoPath))
            {
                return new Icon(icoPath, new System.Drawing.Size(32, 32));
            }
        }
        catch { }

        using var bmp = new Bitmap(32, 32);
        using var g = Graphics.FromImage(bmp);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.Clear(System.Drawing.Color.Transparent);

        using var bgBrush = new System.Drawing.Drawing2D.LinearGradientBrush(
            new Rectangle(1, 1, 30, 30),
            System.Drawing.Color.FromArgb(255, 255, 118, 158),
            System.Drawing.Color.FromArgb(255, 134, 96, 255),
            45f);
        g.FillEllipse(bgBrush, 1, 1, 30, 30);

        using var borderPen = new System.Drawing.Pen(System.Drawing.Color.White, 2f);
        g.DrawEllipse(borderPen, 2, 2, 28, 28);

        using var font = new Font("Segoe UI", 15f, System.Drawing.FontStyle.Bold, GraphicsUnit.Pixel);
        using var textBrush = new SolidBrush(System.Drawing.Color.White);
        var sf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
        g.DrawString("H", font, textBrush, new RectangleF(0, 1, 32, 31), sf);

        IntPtr hIcon = bmp.GetHicon();
        using var tmp = System.Drawing.Icon.FromHandle(hIcon);
        var clone = (Icon)tmp.Clone();
        DestroyIcon(hIcon);
        return clone;
    }
}
