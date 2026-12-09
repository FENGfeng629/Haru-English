// Main Application Controller for Haru English Pet
(() => {
  const API_PRESETS = {
    openai: { url: "https://api.openai.com/v1", model: "gpt-4o-mini", whisper: "whisper-1" },
    deepseek: { url: "https://api.deepseek.com/v1", model: "deepseek-chat", whisper: "whisper-1" },
    siliconflow: { url: "https://api.siliconflow.cn/v1", model: "Qwen/Qwen2.5-7B-Instruct", whisper: "FunAudioLLM/SenseVoiceSmall" },
    gemini: { url: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.0-flash", whisper: "whisper-1" },
    ollama: { url: "http://localhost:11434/v1", model: "llama3.2", whisper: "whisper-1" },
    custom: null
  };

  // Activity level -> idle quiz threshold (seconds) & random idle motion interval (seconds)
  const ACTIVITY_CONFIG = {
    off:    { idleQuizSec: Infinity, idleMotionSec: 60 },
    quiet:  { idleQuizSec: 30 * 60,  idleMotionSec: 45 },
    normal: { idleQuizSec: 12 * 60,  idleMotionSec: 24 },
    lively: { idleQuizSec:  5 * 60,  idleMotionSec: 14 },
    super:  { idleQuizSec:  2 * 60,  idleMotionSec:  8 }
  };

  const LEVEL_ORDER = ["A1", "A2", "B1", "B2", "C1", "C2"];

  const PREVIEW_SAMPLE_TEXT = "Hello! I am Haru, your English learning desktop pet. Let's practice together!";
  const IS_SETTINGS_VIEW = !!(window.HostBridge && HostBridge.isSettingsView);

  let state = {
    settings: null,
    weakWords: [],
    stats: null,
    vocabProgress: { dailyDate: "", dailyQueue: [], dailyGoalCelebratedDate: "", items: {} },
    knowledgePacks: [],
    dataDir: "",
    fullscreenDndActive: false,
    settingsWindowOpen: false,
    lastApiStatus: { state: "idle", text: "离线词库模式" },
    workArea: { left: 0, top: 0, width: window.innerWidth || 1920, height: window.innerHeight || 1032 },
    winBounds: { x: 0, y: 0, w: window.innerWidth || 1920, h: window.innerHeight || 1032 },
    hostWinBounds: { x: 0, y: 0, w: window.innerWidth || 1920, h: window.innerHeight || 1032 },
    ctxDeskPos: null,
    chatMode: "chat", // chat | translate | scan
    chatHistory: [],
    pendingImage: null, // { dataUrl, name }
    atlasBook: "blender",
    atlasSection: "",
    uiScan: { busy: false, lastResult: null, lastImage: "" },
    voiceCall: { active: false, muted: false, startedAt: 0, timerId: null, busy: false },
    activePanel: null, // chat | actions | quiz | null
    activeModal: null, // legacy unused on Pet window; Settings runs in dedicated SettingsWindow
    lastInteractionTime: Date.now(),
    lastActiveStudyPing: Date.now(),
    lastSpokenText: "",
    bubbleTimer: null,
    miniIdleTimer: null,
    miniIdleHovered: false,
    idleSnoozeUntil: 0,
    quizTrack: "learn", // learn | review | atlas
    quiz: null,
    blackboard: {
      active: false,
      expanded: false,
      view: "split", // split | quiz
      maskZh: false,
      book: "blender",
      vocabBook: "toefl",
      vocabUnitIndex: 0,
      vocabPickerOpen: false,
      learnFilterBook: "all",
      reviewSub: "mistakes", // mistakes | calendar
      reviewFilterBook: "all",
      reviewSelectedDate: "",
      reviewCalOpen: false,
      reviewCalYear: 0,
      reviewCalMonth: 0,
      section: "",
      pageIndex: 0,
      pageSize: 1,
      width: 740,
      height: 488,
      lecturing: false,
      lectureSeq: 0,
      eraserSeq: 0,
      eraserTimers: [],
      quiz: null,
      savedPetPos: null,
      savedPetScale: null
    },
    currentActionWord: null,
    petPos: { x: 0, y: 0 },
  };

  // ==================== BOOTSTRAP ====================
  async function bootSettingsView() {
    document.body.dataset.view = "settings";
    const init = await HostBridge.rpc("getInitialState");
    state.settings = { ...defaultSettings(), ...(init.settings || {}) };
    state.weakWords = init.weakWords || [];
    state.stats = { ...defaultStats(), ...(init.stats || {}) };
    state.vocabProgress = normalizeVocabProgress(init.vocabProgress);
    state.knowledgePacks = init.knowledgePacks || [];
    ensureDailyActivePool(false);
    state.dataDir = init.dataDir || "";
    state.activeModal = "settings";

    applyAppearance(state.settings.uiTheme, state.settings.uiBorderColor);

    if (window.matchMedia) {
      window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
        if (state.settings?.uiTheme === "system") {
          applyAppearance("system", state.settings.uiBorderColor);
        }
      });
    }

    setupWordsModal();
    setupSettingsModal();
    setupOnboardingModal();
    document.querySelectorAll('[data-close="settings"]').forEach((btn) => {
      btn.addEventListener("click", () => {
        VoiceEngine.stopSpeaking();
        HostBridge.closeSettingsWindow();
      });
    });

    populateWebSpeechVoices();
    if (window.speechSynthesis) {
      window.speechSynthesis.onvoiceschanged = populateWebSpeechVoices;
    }

    populateSettingsForm();
    renderStatsDashboard();

    HostBridge.onSettingsWillHide(() => {
      document.getElementById("settings-modal")?.classList.add("hidden");
      document.getElementById("onboarding-modal")?.classList.add("hidden");
      try { obState.haruApp?.ticker?.stop(); } catch {}
    });

    const mergeIncomingPacks = (incoming) => {
      if (!Array.isArray(incoming)) return;
      const prevMap = new Map();
      (state.knowledgePacks || []).forEach((p) => {
        const id = normalizeBookId(p.id || p.bookId);
        if (id) prevMap.set(id, p);
      });
      state.knowledgePacks = incoming.map((p) => {
        const id = normalizeBookId(p.id || p.bookId);
        const prev = prevMap.get(id);
        const incomingEmpty = p.lazyUnloaded || !Array.isArray(p.entries) || p.entries.length === 0;
        if (incomingEmpty && prev && !prev.lazyUnloaded && Array.isArray(prev.entries) && prev.entries.length > 0 && p.enabled !== false) {
          return { ...p, entries: prev.entries, entryCount: prev.entries.length, lazyUnloaded: false };
        }
        return p;
      });
    };

    HostBridge.onOpenSettingsTab((msg) => {
      if (msg?.settings) state.settings = { ...defaultSettings(), ...msg.settings };
      if (msg?.weakWords) state.weakWords = msg.weakWords;
      if (msg?.stats) state.stats = { ...defaultStats(), ...msg.stats };
      if (msg?.vocabProgress) state.vocabProgress = normalizeVocabProgress(msg.vocabProgress);
      if (msg?.knowledgePacks) mergeIncomingPacks(msg.knowledgePacks);
      applyAppearance(state.settings.uiTheme, state.settings.uiBorderColor);
      updateDailyProgressBadges();
      if (msg?.dataDir) state.dataDir = msg.dataDir;
      if (typeof msg?.maximized === "boolean") {
        applySettingsMaximized(msg.maximized, true);
      }
      populateSettingsForm();
      renderStatsDashboard();
      const targetTab = msg?.tab || "overview";
      if (targetTab === "onboarding") {
        openOnboardingView();
      } else {
        closeOnboardingView();
        switchSettingsTab(targetTab, msg?.subTab || null);
        // Lazy-render heavy Vocab Hub lists ONLY when entering the "words" tab!
        if (targetTab === "words") {
          renderWeakWordsList();
          renderKnowledgePacksList();
        }
      }
      const revealToken = Number(msg?.revealToken || 0);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          HostBridge.settingsViewReady(revealToken);
        });
      });
    });

    HostBridge.onSyncFromPet((msg) => {
      if (msg?.settings) state.settings = { ...defaultSettings(), ...msg.settings };
      if (msg?.weakWords) state.weakWords = msg.weakWords;
      if (msg?.stats) state.stats = { ...defaultStats(), ...msg.stats };
      if (msg?.vocabProgress) state.vocabProgress = normalizeVocabProgress(msg.vocabProgress);
      if (msg?.knowledgePacks) mergeIncomingPacks(msg.knowledgePacks);
      applyAppearance(state.settings.uiTheme, state.settings.uiBorderColor);
      updateSidebarStatus();
      renderWeakWordsList();
      renderKnowledgePacksList();
      renderStatsDashboard();
      const scaleEl = document.getElementById("set-scale");
      if (scaleEl && document.activeElement !== scaleEl) {
        scaleEl.value = state.settings.petScale;
        updateRangeProgress(scaleEl);
        const lblScale = document.getElementById("lbl-scale");
        if (lblScale) lblScale.textContent = `${Math.round(state.settings.petScale * 100)}%`;
      }
    });

    HostBridge.onSettingsMaximizedState((maximized) => {
      applySettingsMaximized(maximized, true);
    });

    HostBridge.settingsReady();
  }

  async function boot() {
    if (IS_SETTINGS_VIEW) {
      await bootSettingsView();
      return;
    }

    const init = await HostBridge.rpc("getInitialState");
    state.settings = { ...defaultSettings(), ...(init.settings || {}) };
    state.weakWords = init.weakWords || [];
    state.stats = { ...defaultStats(), ...(init.stats || {}) };
    state.vocabProgress = normalizeVocabProgress(init.vocabProgress);
    state.knowledgePacks = init.knowledgePacks || [];
    ensureDailyActivePool(false);
    state.dataDir = init.dataDir || "";
    if (init.workArea && init.workArea.width > 0 && init.workArea.height > 0) {
      state.workArea = init.workArea;
    }
    if (init.winBounds && init.winBounds.w > 0 && init.winBounds.h > 0) {
      state.winBounds = { ...init.winBounds };
      state.hostWinBounds = { ...init.winBounds };
    }

    // Apply saved theme (white/black) and border color
    applyAppearance(state.settings.uiTheme, state.settings.uiBorderColor);
    applyEnabledBooksVisibility();

    // Position pet (default bottom-right corner)
    initPetPosition();

    // Initialize Live2D Haru (measures full-body proportions)
    await HaruPet.init(state.settings.modelUrl, state.settings.petScale);
    HaruPet.setStrictMode(state.settings.correctionStyle === "strict");
    // Re-sync position with exact measured full-body canvas size, then reveal #pet-anchor (ZERO (0,0) cold-start flash!)
    setPetPosition(state.petPos.x, state.petPos.y, false);
    requestAnimationFrame(() => {
      document.getElementById("pet-anchor")?.classList.add("pet-ready");
      HostBridge.reportHitRects();
    });
    HaruPet.onBodyTap((_zone, reaction) => {
      markUserInteraction();
      showBubble(reaction.en, reaction.zh, { badge: "Haru", speak: state.settings.autoSpeak });
    });

    // Global desktop eye-tracking
    HostBridge.onGlobalCursor((x, y) => HaruPet.lookAtGlobal(x, y));

    // Tray commands from C# NotifyIcon
    HostBridge.onTrayCommand(handleTrayCommand);

    // Track standalone SettingsWindow open/closed state for Set dock button highlight
    HostBridge.onSettingsWindowState((isOpen) => {
      state.settingsWindowOpen = !!isOpen;
      syncDockActiveButtons();
    });

    // Live scale preview streamed from SettingsWindow slider
    let remoteScaleCenterX = null;
    let remoteScaleBottom = null;
    HostBridge.onLivePetScale((msg) => {
      const nextScale = Number(msg?.scale);
      if (!Number.isFinite(nextScale) || nextScale < 0.4 || nextScale > 1.8) return;
      const done = !!msg?.done;
      const anchor = document.getElementById("pet-anchor");
      if (remoteScaleCenterX == null || remoteScaleBottom == null) {
        const { width: curW, height: curH } = getPetDimensions(state.settings.petScale);
        remoteScaleCenterX = state.petPos.x + curW / 2;
        remoteScaleBottom = state.petPos.y + curH;
      }
      anchor?.classList.toggle("scaling-live", !done);
      state.settings.petScale = nextScale;
      HaruPet.setScale(nextScale);
      const { width: nextW, height: nextH } = getPetDimensions(nextScale);
      if (done) {
        const finalX = remoteScaleCenterX - nextW / 2;
        const finalY = remoteScaleBottom - nextH;
        remoteScaleCenterX = null;
        remoteScaleBottom = null;
        setPetPosition(finalX, finalY, true, nextScale, false);
      } else {
        setPetPosition(remoteScaleCenterX - nextW / 2, remoteScaleBottom - nextH, false, nextScale, true);
      }
    });

    // Expression preview forwarded from SettingsWindow (e.g. voice test)
    HostBridge.onPetAction((action) => {
      if (action) HaruPet.performAction(action);
    });

    HostBridge.onOnboardingSummon(() => {
      ensureTodayBatch();
      HaruPet.performAction("cheer");
      HaruPet.spawnSparkle("✨");
      showBubble(
        "Hello! I'm Haru, all set up and ready to study with you! Press Alt+Q anytime to start.",
        "你好呀！Haru 已就位～按 Alt+Q 随时开启今日词单，按 Alt+R 专攻复习，一起加油吧！✨",
        { badge: "🎉 Haru 已就位", speak: state.settings?.autoSpeak !== false, duration: 9000 }
      );
    });

    // Live sync whenever user edits settings / words / packs inside standalone SettingsWindow
    HostBridge.onSyncFromSettings(async (msg) => {
      const prevSettings = state.settings || defaultSettings();
      const wasBlackboard = !!(state.activePanel === "quiz" && state.blackboard?.active);
      if (msg?.weakWords) state.weakWords = msg.weakWords;
      if (msg?.stats) state.stats = { ...defaultStats(), ...msg.stats };
      if (msg?.vocabProgress) state.vocabProgress = normalizeVocabProgress(msg.vocabProgress);
      if (msg?.knowledgePacks) state.knowledgePacks = msg.knowledgePacks;
      updateDailyProgressBadges();
      if (msg?.settings) {
        const next = { ...defaultSettings(), ...msg.settings };
        const scaleChanged = Math.abs((prevSettings.petScale || 1) - (next.petScale || 1)) > 0.005;
        const modelChanged = (prevSettings.modelUrl || "") !== (next.modelUrl || "");
        const voiceChanged = JSON.stringify(prevSettings.voice || {}) !== JSON.stringify(next.voice || {});
        const posReset = next.petX < 0 && next.petY < 0;
        const quizPackChanged = (prevSettings.quizPackId || "all") !== (next.quizPackId || "all");
        const enabledBooksChanged = JSON.stringify(prevSettings.enabledBooks || []) !== JSON.stringify(next.enabledBooks || []);
        const dailyGoalChanged = (prevSettings.dailyNewWordsGoal || 5) !== (next.dailyNewWordsGoal || 5);
        const styleChanged = (prevSettings.correctionStyle || "gentle") !== (next.correctionStyle || "gentle");
        state.settings = next;
        HaruPet.setStrictMode(next.correctionStyle === "strict");
        if (styleChanged) {
          HaruPet.performAction(next.correctionStyle === "strict" ? "strictWarn" : "wave");
        }
        applyAppearance(next.uiTheme, next.uiBorderColor);
        applyEnabledBooksVisibility();
        updateChatHeaderBadges();
        syncQuizBookButtons(next.quizPackId);

        if (enabledBooksChanged || dailyGoalChanged) {
          ensureDailyActivePool(false);
        }

        if (wasBlackboard) {
          // Strict protection: NEVER fall back to legacy white-card list while Blackboard mode is active!
          state.blackboard.active = true;
          document.getElementById("quiz-panel")?.classList.add("blackboard-mode");
          if (enabledBooksChanged || dailyGoalChanged || quizPackChanged || msg?.knowledgePacks || msg?.weakWords) {
            renderBlackboardClassroom(false, false);
          }
        } else if (quizPackChanged && state.activePanel === "quiz") {
          startWordQuiz(next.quizPackId === "weak", false, next.quizPackId || "all");
        }

        if (posReset && !wasBlackboard) {
          initPetPosition();
        } else if (scaleChanged) {
          if (wasBlackboard && state.blackboard.expanded) {
            state.blackboard.savedPetScale = next.petScale;
            applyBlackboardGeometry();
          } else {
            HaruPet.setScale(next.petScale);
            setPetPosition(state.petPos.x, state.petPos.y, false, next.petScale, false);
          }
        }
        if (modelChanged && next.modelUrl) {
          await HaruPet.loadModel(next.modelUrl);
          if (wasBlackboard) applyBlackboardGeometry();
          else setPetPosition(state.petPos.x, state.petPos.y, false, next.petScale, false);
        }
        if (voiceChanged) {
          prewarmBodyReactions(next.voice);
        }
      } else if (wasBlackboard && (msg?.knowledgePacks || msg?.weakWords || msg?.vocabProgress)) {
        state.blackboard.active = true;
        document.getElementById("quiz-panel")?.classList.add("blackboard-mode");
        renderBlackboardClassroom(false, false);
      }
    });

    // Zero-blink & zero-ghost window transition handshake:
    // Once WPF moves/resizes MainWindow behind the freeze overlay, apply final layout, paint 2 frames, then reveal!
    HostBridge.onWindowBoundsApplied((msg) => {
      const token = Number(msg?.token || 0);
      clearTimeout(stageSafetyTimer);
      applyLocalLayout();
      HostBridge.reportHitRects();
      requestAnimationFrame(() => {
        applyLocalLayout();
        requestAnimationFrame(() => {
          HostBridge.reportHitRects();
          HostBridge.revealWindow(token);
        });
      });
    });

    // Silky spring glide-in when restoring Haru after hiding to tray
    let wakeAnimTimer = null;
    HostBridge.onPetRestored(() => {
      const anchor = document.getElementById("pet-anchor");
      if (!anchor) return;
      anchor.classList.remove("pet-waking");
      void anchor.offsetWidth;
      anchor.classList.add("pet-waking");
      clearTimeout(wakeAnimTimer);
      wakeAnimTimer = setTimeout(() => {
        anchor.classList.remove("pet-waking");
        HostBridge.reportHitRects();
      }, 380);
      HostBridge.reportHitRects();
    });

    // Fullscreen focus/DND watcher from C# host
    HostBridge.onFullscreenDnd((active) => {
      state.fullscreenDndActive = !!active;
    });

    // Follow OS light/dark theme dynamically when uiTheme === "system"
    if (window.matchMedia) {
      window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
        if (state.settings?.uiTheme === "system") {
          applyAppearance("system", state.settings.uiBorderColor);
        }
      });
    }

    // Wire Pet UI (Settings & Words run inside standalone SettingsWindow so desktop stays 100% clickable!)
    setupDraggingAndClicks();
    setupSideDock();
    setupActionsPanel();
    setupChatPanel();
    setupQuizPanel();
    setupContextMenu();

    updateChatHeaderBadges();
    renderActionsGrid("all");
    addWelcomeChatMessage();

    // Prewarm body-tap reaction audio in background so clicking Haru speaks instantly!
    prewarmBodyReactions(state.settings.voice);

    // Check multi-day absence reminder on startup
    setTimeout(checkAbsenceReminder, 1400);

    // Start background study timer & proactive idle watcher
    startStudyAndIdleLoops();
    syncWindowBounds();
    HostBridge.reportHitRects();
  }

  function prewarmBodyReactions(voiceCfg) {
    const voice = voiceCfg || state.settings?.voice;
    if (!voice || voice.ttsProvider === "webspeech") return;
    const reactions = HaruPet.BODY_REACTIONS || {};
    const items = [];
    Object.values(reactions).forEach((list) => {
      (list || []).forEach((r) => {
        if (r && r.en) items.push({ text: r.en, voice });
      });
    });
    HostBridge.prewarmTts(items);
  }

  function prewarmVoicePreviews(priorityVoiceCfg = null) {
    const formCfg = priorityVoiceCfg || readVoiceForm();
    if (!formCfg || formCfg.ttsProvider === "webspeech") return;
    const items = [{ text: PREVIEW_SAMPLE_TEXT, voice: { ...formCfg } }];
    if (formCfg.ttsProvider === "edge") {
      CURATED_EDGE_VOICES.forEach((edgeVoice) => {
        if (edgeVoice !== formCfg.edgeVoice) {
          items.push({
            text: PREVIEW_SAMPLE_TEXT,
            voice: { ...formCfg, edgeVoice },
          });
        }
      });
    }
    HostBridge.prewarmTts(items);
  }

  function prewarmActions() {
    const voice = state.settings?.voice;
    if (!voice || voice.ttsProvider === "webspeech") return;
    const items = (HaruPet.ACTIONS_CATALOG || []).map((a) => ({
      text: `${a.word}! ${a.example}`,
      voice,
    }));
    HostBridge.prewarmTts(items);
  }

  function defaultSettings() {
    return {
      hasCompletedOnboarding: false,
      petScale: 1.0,
      activityLevel: "normal",
      englishLevel: "B1",
      quizPackId: "toefl",
      dailyNewWordsGoal: 5,
      dailyFocusBooks: ["toefl"],
      enabledBooks: ["toefl"],
      dailyFocusRatio: "single_book",
      modelUrl: "models/haru/haru_greeter_t03.model3.json",
      alwaysOnTop: true,
      lockPosition: false,
      fullscreenDnd: true,
      launchAtStartup: true,
      petX: -1,
      petY: -1,
      showChineseSubtitles: true,
      chineseSubtitleMode: "always",
      correctionStyle: "gentle",
      autoSpeak: true,
      enableIdleQuiz: true,
      enableHourlyPraise: true,
      enableAbsenceReminder: true,
      uiTheme: "light",
      uiBorderColor: "blue",
      hotkeys: { talk: "Alt+T", quiz: "Alt+Q", review: "Alt+R", scanUi: "Alt+S", togglePet: "Alt+H" },
      api: { providerPreset: "openai", baseUrl: "https://api.openai.com/v1", apiKey: "", model: "gpt-4o-mini", whisperModel: "whisper-1", ttsModel: "tts-1", temperature: 0.7 },
      voice: { ttsProvider: "edge", edgeVoice: "en-GB-SoniaNeural", openAiVoice: "nova", webSpeechVoice: "", speechRate: 1.0, speechPitch: 1.0, sttProvider: "auto" },
      cloudSync: { provider: "none", endpoint: "", username: "", tokenOrPassword: "", remoteFileName: "haru-english-pet-sync.json", gistId: "", autoSync: false, lastSyncAt: "" }
    };
  }

  function defaultStats() {
    return {
      totalStudySeconds: 0,
      lastHourMilestone: 0,
      lastStudyDate: "",
      lastOpenedDate: "",
      lastInteractionDate: "",
      streakDays: 0,
      quizzesCompleted: 0,
      totalQuizCorrect: 0,
      totalQuizWrong: 0,
      messagesSent: 0,
      translationsDone: 0,
      todayStudySeconds: 0,
      todayDate: todayStr()
    };
  }

  // Strict Beijing Time (UTC+8, Asia/Shanghai) YYYY-MM-DD date key (never use toISOString().slice(0, 10)!)
  const BJ_DATE_FMT = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });

  function todayStr(dateObj = new Date()) {
    try {
      return BJ_DATE_FMT.format(dateObj);
    } catch {
      const bj = new Date(dateObj.getTime() + 8 * 60 * 60 * 1000);
      return bj.toISOString().slice(0, 10);
    }
  }

  // ==================== APPEARANCE (THEME & BORDER COLOR) ====================
  function updateRangeProgress(el) {
    if (!el) return;
    const min = Number(el.min || 0);
    const max = Number(el.max || 100);
    const val = Number(el.value || 0);
    const pct = max > min ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)) : 0;
    el.style.setProperty("--range-pct", `${pct.toFixed(1)}%`);
  }

  function resolveEffectiveTheme(theme) {
    if (theme === "system") {
      return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    return theme === "dark" ? "dark" : "light";
  }

  function applyAppearance(theme, borderColor) {
    const mode = ["light", "dark", "system"].includes(theme) ? theme : "light";
    const resolved = resolveEffectiveTheme(mode);
    const validBorders = ["pink", "blue", "yellow", "amber", "gray", "purple", "green", "red"];
    const validBorder = validBorders.includes(borderColor) ? borderColor : "blue";
    document.body.dataset.theme = resolved;
    document.body.dataset.border = validBorder;

    document.querySelectorAll(".theme-seg-btn[data-ui-theme]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.uiTheme === mode);
    });
    document.querySelectorAll(".border-swatch[data-ui-border]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.uiBorder === validBorder);
    });
    document.getElementById("icon-quick-sun")?.classList.toggle("hidden", resolved === "dark");
    document.getElementById("icon-quick-moon")?.classList.toggle("hidden", resolved !== "dark");
  }

  function getChineseMode() {
    const s = state.settings;
    if (!s) return "always";
    if (["always", "hover", "hide"].includes(s.chineseSubtitleMode)) {
      if (s.chineseSubtitleMode === "always" && s.showChineseSubtitles === false) return "hide";
      return s.chineseSubtitleMode;
    }
    return s.showChineseSubtitles === false ? "hide" : "always";
  }

  function applySettingsMaximized(maximized, skipSync = false) {
    state.settingsMaximized = !!maximized;
    const modal = document.getElementById("settings-modal");
    if (modal) {
      modal.classList.toggle("modal-maximized", state.settingsMaximized);
    }
    document.getElementById("icon-settings-max")?.classList.toggle("hidden", state.settingsMaximized);
    document.getElementById("icon-settings-restore")?.classList.toggle("hidden", !state.settingsMaximized);
    if (!skipSync) syncWindowBounds();
  }

  // ==================== POSITION, TIGHT WINDOW BOUNDS & DRAGGING ====================
  function getActiveScale() {
    if (state.activeModal === "settings") {
      const slider = document.getElementById("set-scale");
      if (slider) return Number(slider.value) || state.settings?.petScale || 1.0;
    }
    if (state.blackboard?.active && state.blackboard?.expanded) {
      const base = state.blackboard.savedPetScale || state.settings?.petScale || 1.0;
      return Math.min(1.65, Number((base * 1.28).toFixed(2)));
    }
    return state.settings?.petScale || 1.0;
  }

  function getDockMetrics(scaleOverride = null) {
    const s = scaleOverride != null ? scaleOverride : getActiveScale();
    const numS = Number(s) || 1.0;
    // Balanced curve: sleek and proportional alongside Haru across 45%~160% without looking oversized or cramped
    const dockScale = Math.max(0.72, Math.min(1.18, 0.74 + (numS - 0.55) * 0.44));
    const protrude = Math.ceil(40 * dockScale);
    return {
      dockScale,
      dockProtrude: protrude,
      dockW: protrude + 8,
      dockH: Math.ceil(174 * dockScale) + 28,
    };
  }

  function getPanelMetrics(scaleOverride = null) {
    const s = scaleOverride != null ? scaleOverride : getActiveScale();
    const numS = Number(s) || 1.0;
    const { height: petH } = getPetDimensions(numS);
    const panelW = Math.round(Math.max(400, Math.min(420, 400 + (numS - 0.55) * 28)));
    const panelH = Math.round(Math.max(400, Math.min(520, petH * 0.98)));
    const bubbleW = Math.round(Math.max(246, Math.min(320, 250 + (numS - 0.55) * 68)));
    return { panelW, panelH, bubbleW };
  }

  function applyDockScale(scaleOverride = null) {
    const { dockScale, dockProtrude } = getDockMetrics(scaleOverride);
    const { panelW, panelH, bubbleW } = getPanelMetrics(scaleOverride);
    const root = document.documentElement;
    root.style.setProperty("--dock-scale", dockScale.toFixed(3));
    root.style.setProperty("--dock-protrude", `${dockProtrude}px`);
    root.style.setProperty("--panel-w", `${panelW}px`);
    root.style.setProperty("--panel-h", `${panelH}px`);
    root.style.setProperty("--bubble-w", `${bubbleW}px`);
    requestAnimationFrame(() => syncDockActiveButtons());
  }

  function getPetDimensions(scaleOverride = null) {
    const s = scaleOverride != null ? scaleOverride : getActiveScale();
    if (window.HaruPet && typeof HaruPet.getDimensions === "function") {
      return HaruPet.getDimensions(s);
    }
    return { width: Math.round(260 * s), height: Math.round(460 * s) };
  }

  function initPetPosition() {
    const workW = state.workArea.width;
    const workH = state.workArea.height;
    const { width: petW, height: petH } = getPetDimensions(state.settings.petScale);
    let x = state.settings.petX;
    let y = state.settings.petY;
    if (x < 0 || y < 0 || x > workW - 80 || y > workH - 80) {
      x = Math.max(16, workW - petW - 76);
      y = Math.max(20, workH - petH - 18);
    }
    setPetPosition(x, y, false);
  }

  let dockFlipHitTimer = null;
  let winBoundsRaf = null;
  let winBoundsApplyRaf = null;
  let winBoundsSeq = 0;
  let boundsTokenSeq = 0;
  let stageSafetyTimer = null;

  function waitFrames(seq, count, slotSetter, fn) {
    if (count <= 0) {
      if (seq === winBoundsSeq) fn();
      return;
    }
    const id = requestAnimationFrame(() => {
      slotSetter(null);
      if (seq !== winBoundsSeq) return;
      waitFrames(seq, count - 1, slotSetter, fn);
    });
    slotSetter(id);
  }

  function getBubbleMetrics(petX, petY, petW, petH, scaleOverride = null) {
    const bubble = document.getElementById("speech-bubble");
    const workW = state.workArea.width;
    const workH = state.workArea.height;
    const { bubbleW: targetBubbleW } = getPanelMetrics(scaleOverride);
    const bubbleW = Math.min(targetBubbleW, Math.max(220, workW - 24));
    const measuredH = bubble && !bubble.classList.contains("hidden") ? bubble.offsetHeight : 0;
    const bubbleH = Math.max(118, measuredH || 130);

    // Clamp bubble horizontally inside desktop [12 .. workW - bubbleW - 12] so text & close button are never cut off
    const petCenterX = petX + petW / 2;
    const idealLeft = petCenterX - bubbleW / 2;
    const clampedLeft = Math.max(12, Math.min(workW - bubbleW - 12, idealLeft));
    const shiftX = Math.round(clampedLeft - idealLeft);
    const maxArrow = Math.max(16, bubbleW / 2 - 26);
    const arrowOffset = Math.round(Math.max(-maxArrow, Math.min(maxArrow, -shiftX)));

    // Prefer above Haru's head; flip below if near top edge, or nudge down just enough if Haru is tall
    const gap = 10;
    let below = false;
    let bubbleTop = petY - gap - bubbleH;
    let shiftY = 0;
    if (bubbleTop < 12) {
      const belowTop = petY + petH + gap;
      if (belowTop + bubbleH <= workH - 12) {
        below = true;
        bubbleTop = belowTop;
      } else {
        shiftY = Math.round(12 - bubbleTop);
        bubbleTop = 12;
      }
    }

    return {
      left: clampedLeft,
      top: bubbleTop,
      right: clampedLeft + bubbleW,
      bottom: bubbleTop + bubbleH,
      width: bubbleW,
      height: bubbleH,
      shiftX,
      shiftY,
      arrowOffset,
      below,
    };
  }

  function positionSpeechBubble(scaleOverride = null) {
    const bubble = document.getElementById("speech-bubble");
    if (!bubble || bubble.classList.contains("hidden")) return null;
    const { width: petW, height: petH } = getPetDimensions(scaleOverride);
    const m = getBubbleMetrics(state.petPos.x, state.petPos.y, petW, petH, scaleOverride);
    bubble.style.setProperty("--bubble-shift-x", `${m.shiftX}px`);
    bubble.style.setProperty("--bubble-shift-y", `${m.shiftY}px`);
    bubble.style.setProperty("--bubble-arrow-offset", `${m.arrowOffset}px`);
    bubble.classList.toggle("bubble-below", m.below);
    return m;
  }

  // Unified desktop popup boundary-clamping & smart left/right placement helper (Module 1: P0)
  const POPUP_SAFE_MARGIN = 16;

  function clampPopupToWorkArea(desiredLeft, desiredTop, popupW, popupH, margin = POPUP_SAFE_MARGIN) {
    const workW = state.workArea.width || window.innerWidth || 1920;
    const workH = state.workArea.height || window.innerHeight || 1032;
    const effW = Math.min(popupW, Math.max(120, workW - margin * 2));
    const effH = Math.min(popupH, Math.max(120, workH - margin * 2));
    const left = Math.round(Math.max(margin, Math.min(workW - effW - margin, desiredLeft)));
    const top = Math.round(Math.max(margin, Math.min(workH - effH - margin, desiredTop)));
    return { left, top, right: left + effW, bottom: top + effH, width: effW, height: effH };
  }

  function computeFloatingPanelRect(activeScale = null) {
    const s = activeScale != null ? activeScale : getActiveScale();
    const { width: petW, height: petH } = getPetDimensions(s);
    const { dockW } = getDockMetrics(s);
    const { panelW, panelH } = getPanelMetrics(s);
    const workW = state.workArea.width || 1920;
    const petX = state.petPos.x;
    const petY = state.petPos.y;
    const anchor = document.getElementById("pet-anchor");
    const flipLeft = anchor ? anchor.classList.contains("flip-left") : false;

    const panelEl = state.activePanel ? document.getElementById(`${state.activePanel}-panel`) : null;
    const measuredW = panelEl && !panelEl.classList.contains("hidden") && panelEl.offsetWidth > 80 ? panelEl.offsetWidth : panelW;
    const measuredH = panelEl && !panelEl.classList.contains("hidden") && panelEl.offsetHeight > 80 ? panelEl.offsetHeight : Math.max(panelH, 428);

    const gap = 12;
    const leftEdgeX = flipLeft ? (petX - dockW - gap - measuredW) : (petX - gap - measuredW);
    const rightEdgeX = flipLeft ? (petX + petW + gap) : (petX + petW + dockW + gap);

    const spaceLeft = (flipLeft ? petX - dockW : petX) - gap - POPUP_SAFE_MARGIN;
    const spaceRight = (workW - (flipLeft ? petX + petW : petX + petW + dockW)) - gap - POPUP_SAFE_MARGIN;

    // Smart auto-flip: if right side cannot fit the popup, ALWAYS open on the left side of Haru
    let openOnRight = false;
    if (spaceLeft >= measuredW) {
      openOnRight = false;
    } else if (spaceRight >= measuredW) {
      openOnRight = true;
    } else {
      openOnRight = spaceRight > spaceLeft;
    }

    const desiredLeft = openOnRight ? rightEdgeX : leftEdgeX;
    const desiredTop = petY + petH - measuredH - 10;
    const clamped = clampPopupToWorkArea(desiredLeft, desiredTop, measuredW, measuredH, POPUP_SAFE_MARGIN);
    return { ...clamped, openOnRight };
  }

  function applyLocalLayout() {
    const anchor = document.getElementById("pet-anchor");
    const wb = state.winBounds;
    if (anchor) {
      anchor.style.transform = `translate3d(${Math.round(state.petPos.x - wb.x)}px, ${Math.round(state.petPos.y - wb.y)}px, 0)`;
    }
    positionSpeechBubble();

    // Apply WorkArea-clamped coordinates to BOTH small floating panels and Blackboard
    if (state.activePanel) {
      const isBlackboard = state.activePanel === "quiz" && state.blackboard?.active;
      const panelEl = document.getElementById(`${state.activePanel}-panel`);
      if (panelEl && !panelEl.classList.contains("hidden")) {
        if (isBlackboard) {
          const bbW = state.blackboard.width || 760;
          const bbH = state.blackboard.height || 500;
          const bbLeft = state.blackboard.boardLeft != null ? state.blackboard.boardLeft : Math.max(16, Math.round(((state.workArea.width || 1920) - bbW) / 2));
          const bbTop = state.blackboard.boardTop != null ? state.blackboard.boardTop : Math.max(44, Math.round(((state.workArea.height || 1032) - bbH) / 2));
          panelEl.style.left = `${Math.round(bbLeft - state.petPos.x)}px`;
          panelEl.style.top = `${Math.round(bbTop - state.petPos.y)}px`;
          panelEl.style.right = "auto";
          panelEl.style.bottom = "auto";
        } else {
          const rect = computeFloatingPanelRect();
          if (anchor) anchor.classList.toggle("open-right", rect.openOnRight);
          panelEl.style.left = `${Math.round(rect.left - state.petPos.x)}px`;
          panelEl.style.top = `${Math.round(rect.top - state.petPos.y)}px`;
          panelEl.style.right = "auto";
          panelEl.style.bottom = "auto";
        }
      }
    }

    if (state.ctxDeskPos) {
      const menu = document.getElementById("pet-context-menu");
      if (menu && !menu.classList.contains("hidden")) {
        const mw = menu.offsetWidth || 248;
        const mh = menu.offsetHeight || 340;
        const c = clampPopupToWorkArea(state.ctxDeskPos.x, state.ctxDeskPos.y, mw, mh, POPUP_SAFE_MARGIN);
        state.ctxDeskPos = { x: c.left, y: c.top };
        menu.style.left = `${Math.round(c.left - wb.x)}px`;
        menu.style.top = `${Math.round(c.top - wb.y)}px`;
      }
    }
  }

  function syncWindowBounds(deferShrink = false) {
    if (winBoundsRaf) {
      cancelAnimationFrame(winBoundsRaf);
      winBoundsRaf = null;
    }
    if (winBoundsApplyRaf) {
      cancelAnimationFrame(winBoundsApplyRaf);
      winBoundsApplyRaf = null;
    }
    const mySeq = ++winBoundsSeq;
    if (deferShrink) {
      // Wait 2 rAFs so Blink paints AND commits the hidden bubble/panel/modal away BEFORE WPF shrinks/moves the window (0 afterimage!)
      waitFrames(mySeq, 2, (id) => { winBoundsRaf = id; }, () => {
        syncWindowBoundsNow(mySeq);
      });
      return;
    }
    syncWindowBoundsNow(mySeq);
  }

  function syncWindowBoundsNow(_mySeq) {
    const workW = state.workArea.width || 1920;
    const workH = state.workArea.height || 1032;
    const activeScale = getActiveScale();
    const { width: petW, height: petH } = getPetDimensions(activeScale);
    const { dockW, dockH } = getDockMetrics(activeScale);
    const petX = state.petPos.x;
    const petY = state.petPos.y;
    const anchor = document.getElementById("pet-anchor");
    const flipLeft = anchor ? anchor.classList.contains("flip-left") : false;

    // COMPACT MainWindow around [Haru + Side Dock + 150px top bubble headroom] ONLY (~360x620 DIP when idle):
    // 1. Leaves >88% of desktop completely uncovered so all desktop icons & apps are 100% natively clickable!
    // 2. Top bubble headroom ensures clicking Haru / showing / hiding speech bubbles triggers ZERO HWND resize!
    const dockExtra = Math.round(14 * activeScale);
    const bubbleHeadroom = 150;
    let minX = (flipLeft ? petX - dockW - dockExtra : petX) - 24;
    let maxX = (flipLeft ? petX + petW : petX + petW + dockW + dockExtra) + 24;
    let minY = Math.min(petY - bubbleHeadroom, petY + petH - dockH);
    let maxY = petY + petH;

    const bubble = document.getElementById("speech-bubble");
    if (bubble && !bubble.classList.contains("hidden")) {
      const bm = positionSpeechBubble(activeScale);
      if (bm) {
        minX = Math.min(minX, bm.left);
        maxX = Math.max(maxX, bm.right);
        minY = Math.min(minY, bm.top - 10);
        maxY = Math.max(maxY, bm.bottom + 10);
      }
    }

    const miniBubble = document.getElementById("mini-idle-bubble");
    if (miniBubble && !miniBubble.classList.contains("hidden")) {
      minX = Math.min(minX, petX - 50);
      maxX = Math.max(maxX, petX + petW + 50);
      minY = Math.min(minY, petY - 82);
    }

    if (state.activePanel) {
      const isBlackboard = state.activePanel === "quiz" && state.blackboard?.active;
      if (isBlackboard) {
        const bbW = state.blackboard.width || 760;
        const bbH = state.blackboard.height || 500;
        const bbLeft = state.blackboard.boardLeft != null ? state.blackboard.boardLeft : Math.max(16, Math.round((workW - bbW) / 2));
        const bbTop = state.blackboard.boardTop != null ? state.blackboard.boardTop : Math.max(44, Math.round((workH - bbH) / 2));
        minX = Math.min(minX, bbLeft - 12);
        maxX = Math.max(maxX, bbLeft + bbW + 12);
        minY = Math.min(minY, bbTop - 44);
        maxY = Math.max(maxY, bbTop + bbH + 12);
      } else {
        // Use a consistent floating-panel footprint so switching Chat <-> Act <-> Quiz triggers ZERO HWND resize!
        const pr = computeFloatingPanelRect(activeScale);
        minX = Math.min(minX, pr.left - 10);
        maxX = Math.max(maxX, pr.right + 10);
        minY = Math.min(minY, pr.top - 10);
        maxY = Math.max(maxY, pr.bottom + 10);
      }
    }

    if (state.ctxDeskPos) {
      const menu = document.getElementById("pet-context-menu");
      if (menu && !menu.classList.contains("hidden")) {
        const mw = menu.offsetWidth || 256;
        const mh = menu.offsetHeight || 348;
        const c = clampPopupToWorkArea(state.ctxDeskPos.x, state.ctxDeskPos.y, mw, mh, POPUP_SAFE_MARGIN);
        state.ctxDeskPos = { x: c.left, y: c.top };
        minX = Math.min(minX, c.left - 10);
        maxX = Math.max(maxX, c.right + 10);
        minY = Math.min(minY, c.top - 10);
        maxY = Math.max(maxY, c.bottom + 10);
      }
    }

    const pad = 12;
    const x = Math.max(0, Math.floor(minX - pad));
    const y = Math.max(0, Math.floor(minY - pad));
    const right = Math.min(workW, Math.ceil(maxX + pad));
    const bottom = Math.min(workH, Math.ceil(maxY + pad));
    const w = Math.max(260, right - x);
    const h = Math.max(300, bottom - y);
    const clampedX = Math.max(0, Math.min(workW - w, x));
    const clampedY = Math.max(0, Math.min(workH - h, y));

    const sent = state.hostWinBounds;
    const changed =
      Math.abs(sent.x - clampedX) >= 2 ||
      Math.abs(sent.y - clampedY) >= 2 ||
      Math.abs(sent.w - w) >= 2 ||
      Math.abs(sent.h - h) >= 2;

    state.winBounds = { x: clampedX, y: clampedY, w, h };
    clearTimeout(stageSafetyTimer);
    applyLocalLayout();

    if (changed) {
      state.hostWinBounds = { x: clampedX, y: clampedY, w, h };
      HostBridge.setWindowBounds(clampedX, clampedY, w, h, 0);
    }
    HostBridge.reportHitRects();
  }

  function setPetPosition(x, y, persist = false, scaleOverride = null, liveScaling = false, deferShrink = false) {
    const workW = state.workArea.width;
    const workH = state.workArea.height;
    const activeScale = scaleOverride != null ? scaleOverride : getActiveScale();
    applyDockScale(activeScale);
    const { width: petW, height: petH } = getPetDimensions(activeScale);
    const { dockW, dockH } = getDockMetrics(activeScale);
    // Give Haru's body full left/right screen edge priority!
    let clampedX = Math.max(8, Math.min(workW - petW - 8, x));
    let clampedY = Math.max(10, Math.min(workH - petH - 12, y));

    const anchor = document.getElementById("pet-anchor");

    // Smart edge-triggered dock flip:
    // Drag near right edge -> dock smoothly springs to LEFT; drag near left edge -> dock smoothly springs to RIGHT!
    const spaceRight = workW - (clampedX + petW);
    const spaceLeft = clampedX;
    const edgeThreshold = dockW + 28;

    const prevDockLeft = anchor.classList.contains("flip-left");
    let nextDockLeft = prevDockLeft;
    if (!liveScaling) {
      if (!prevDockLeft) {
        if (spaceRight < edgeThreshold && spaceLeft >= dockW + 12) nextDockLeft = true;
      } else {
        if (spaceLeft < edgeThreshold && spaceRight >= dockW + 12) nextDockLeft = false;
      }
    } else {
      // During rapid slider scrubbing, only flip if genuinely overflowing screen edge (no wobble!)
      if (!prevDockLeft && spaceRight < dockW + 6 && spaceLeft >= dockW + 6) nextDockLeft = true;
      else if (prevDockLeft && spaceLeft < dockW + 6 && spaceRight >= dockW + 6) nextDockLeft = false;
    }

    // Only push Haru inward if BOTH sides somehow couldn't fit the dock (ultra-narrow display fallback)
    if (nextDockLeft && clampedX < dockW + 6) {
      clampedX = Math.min(workW - petW - 8, dockW + 6);
    } else if (!nextDockLeft && workW - (clampedX + petW) < dockW + 6) {
      clampedX = Math.max(8, workW - petW - dockW - 6);
    }
    const minPetYForDock = Math.max(10, dockH - petH + 6);
    if (clampedY < minPetYForDock) {
      clampedY = Math.min(workH - petH - 12, minPetYForDock);
    }

    state.petPos = { x: clampedX, y: clampedY };
    anchor.classList.toggle("flip-left", nextDockLeft);

    const { panelW } = getPanelMetrics(activeScale);
    const panelFlipThreshold = panelW + dockW + 20;
    const effSpaceRight = workW - (clampedX + petW);
    const effSpaceLeft = clampedX;
    const prevOpenRight = anchor.classList.contains("open-right");
    let nextOpenRight = prevOpenRight;
    if (!prevOpenRight) {
      if (effSpaceLeft < panelFlipThreshold && effSpaceRight > effSpaceLeft + 60) nextOpenRight = true;
    } else {
      if (effSpaceRight < panelFlipThreshold && effSpaceLeft > effSpaceRight + 60) nextOpenRight = false;
    }
    anchor.classList.toggle("open-right", nextOpenRight);

    if (liveScaling) {
      // Keep window steady during rapid slider scrubbing; only expand if pet/dock would exceed current window
      const wb = state.winBounds;
      const needLeft = nextDockLeft ? clampedX - dockW - 14 : clampedX - 14;
      const needRight = nextDockLeft ? clampedX + petW + 14 : clampedX + petW + dockW + 14;
      const needTop = clampedY - 14;
      const needBottom = clampedY + petH + 14;
      if (needLeft < wb.x || needRight > wb.x + wb.w || needTop < wb.y || needBottom > wb.y + wb.h) {
        syncWindowBounds();
      } else {
        applyLocalLayout();
        HostBridge.reportHitRects();
      }
    } else {
      syncWindowBounds(deferShrink);
    }

    // Re-report hit rects once the smooth side-dock spring glide completes
    if (nextDockLeft !== prevDockLeft) {
      clearTimeout(dockFlipHitTimer);
      dockFlipHitTimer = setTimeout(() => HostBridge.reportHitRects(), 400);
    }

    if (persist) {
      state.settings.petX = Math.round(clampedX);
      state.settings.petY = Math.round(clampedY);
      HostBridge.rpc("saveSettings", state.settings);
    }
  }

  function setupDraggingAndClicks() {
    const wrap = document.getElementById("pet-canvas-wrap");
    let pointerDown = false;
    let dragDidMove = false;
    let keepWindowFixed = false;
    let origX = 0, origY = 0;
    let origBoardLeft = 0, origBoardTop = 0;
    let dragWithBlackboard = false;

    wrap.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || (e.buttons & 1) !== 1) return;
      hideContextMenu();
      pointerDown = true;
      dragDidMove = false;
      keepWindowFixed = !!(state.activeModal || (state.activePanel === "quiz" && state.blackboard?.active));
      origX = state.petPos.x;
      origY = state.petPos.y;
      dragWithBlackboard = !!(state.activePanel === "quiz" && state.blackboard?.active);
      origBoardLeft = state.blackboard?.boardLeft ?? 0;
      origBoardTop = state.blackboard?.boardTop ?? 0;
      if (!state.settings.lockPosition) {
        const activeScale = getActiveScale();
        const { width: petW } = getPetDimensions(activeScale);
        const { dockW } = getDockMetrics(activeScale);
        const anchor = document.getElementById("pet-anchor");
        const flipLeft = anchor ? anchor.classList.contains("flip-left") : false;
        HostBridge.setDragging(true, keepWindowFixed, {
          petOffsetX: state.petPos.x - state.winBounds.x,
          petW,
          dockW,
          flipLeft,
          canFlip: !state.activePanel,
        });
      }
    });

    HostBridge.onDragStarted(() => {
      dragDidMove = true;
      wrap.classList.add("dragging");
    });

    HostBridge.onDragEdgeFlip((msg) => {
      if (!pointerDown || keepWindowFixed || !msg) return;
      const anchor = document.getElementById("pet-anchor");
      if (anchor) anchor.classList.toggle("flip-left", !!msg.flipLeft);
      const shiftX = Number(msg.shiftX || 0);
      if (shiftX) {
        state.winBounds.x -= shiftX;
        state.hostWinBounds.x -= shiftX;
        applyLocalLayout();
      }
    });

    HostBridge.onDragMove((msg) => {
      if (!pointerDown || !keepWindowFixed || !msg) return;
      dragDidMove = true;
      wrap.classList.add("dragging");
      const activeScale = getActiveScale();
      const { width: petW, height: petH } = getPetDimensions(activeScale);
      const { dockW } = getDockMetrics(activeScale);
      const workW = state.workArea.width || 1920;
      const workH = state.workArea.height || 1032;
      const anchor = document.getElementById("pet-anchor");
      const rawDx = Number(msg.dx || 0);
      const rawDy = Number(msg.dy || 0);

      if (dragWithBlackboard && state.blackboard?.active) {
        // Rigid bidirectional sync: drag Haru -> Blackboard moves together clamped cleanly inside WorkArea!
        const bbW = state.blackboard.width || 760;
        const bbH = state.blackboard.height || 500;
        const groupMinX = Math.min(origX, origBoardLeft);
        const groupMaxX = Math.max(origX + petW + dockW, origBoardLeft + bbW);
        const groupMinY = Math.min(origY, origBoardTop - 36);
        const groupMaxY = Math.max(origY + petH, origBoardTop + bbH);
        const clampedDx = Math.max(12 - groupMinX, Math.min((workW - 12) - groupMaxX, rawDx));
        const clampedDy = Math.max(8 - groupMinY, Math.min((workH - 12) - groupMaxY, rawDy));
        state.petPos = { x: Math.round(origX + clampedDx), y: Math.round(origY + clampedDy) };
        state.blackboard.boardLeft = Math.round(origBoardLeft + clampedDx);
        state.blackboard.boardTop = Math.round(origBoardTop + clampedDy);
        syncWindowBounds();
        return;
      }

      const nextX = Math.max(8, Math.min(workW - petW - 8, origX + rawDx));
      const nextY = Math.max(10, Math.min(workH - petH - 12, origY + rawDy));
      if (anchor) {
        const flipLeft = anchor.classList.contains("flip-left");
        const spaceRight = workW - (nextX + petW);
        const spaceLeft = nextX;
        if (!flipLeft && spaceRight < dockW + 24 && spaceLeft >= dockW + 16) {
          anchor.classList.add("flip-left");
        } else if (flipLeft && spaceLeft < dockW + 24 && spaceRight >= dockW + 16) {
          anchor.classList.remove("flip-left");
        }
      }
      state.petPos = { x: nextX, y: nextY };
      applyLocalLayout();
    });

    HostBridge.onDragFinished((msg) => {
      wrap.classList.remove("dragging");
      const wasDown = pointerDown;
      pointerDown = false;
      if (!msg) return;
      if (msg.moved) {
        dragDidMove = true;
        if (msg.keepWindowFixed) {
          setPetPosition(state.petPos.x, state.petPos.y, true);
        } else {
          state.winBounds.x = Number(msg.winX ?? state.winBounds.x);
          state.winBounds.y = Number(msg.winY ?? state.winBounds.y);
          state.hostWinBounds.x = state.winBounds.x;
          state.hostWinBounds.y = state.winBounds.y;
          setPetPosition(origX + Number(msg.dx || 0), origY + Number(msg.dy || 0), true);
        }
      } else if (wasDown && !dragDidMove) {
        // Pure stationary click ONLY (never fires after dragging!)
        HaruPet.handleCanvasClick(Number(msg.clickX || 0), Number(msg.clickY || 0));
      }
    });

    wrap.addEventListener("pointerup", (e) => {
      if (!pointerDown) return;
      wrap.classList.remove("dragging");
      if (state.settings.lockPosition) {
        pointerDown = false;
        HaruPet.handleCanvasClick(e.clientX, e.clientY);
      } else {
        // Delegate click-vs-drag decision to HostBridge.onDragFinished so dragging NEVER fires a false tap!
        HostBridge.setDragging(false);
      }
    });

    wrap.addEventListener("pointercancel", () => {
      pointerDown = false;
      wrap.classList.remove("dragging");
      HostBridge.setDragging(false);
    });

    HostBridge.onForceEndDrag(() => {
      pointerDown = false;
      wrap.classList.remove("dragging");
    });

    wrap.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      pointerDown = false;
      HostBridge.setDragging(false);
      showContextMenu(e.clientX, e.clientY);
    });
  }

  // ==================== SPEECH BUBBLE (AUTO-FADE + HOVER PAUSE + COUNTDOWN) ====================
  const bubbleCountdown = {
    remainingMs: 0,
    lastTickAt: 0,
    intervalId: null,
    fadeTimerId: null,
    hovered: false,
    active: false
  };

  function clearBubbleCountdown() {
    if (bubbleCountdown.intervalId) {
      clearInterval(bubbleCountdown.intervalId);
      bubbleCountdown.intervalId = null;
    }
    if (bubbleCountdown.fadeTimerId) {
      clearTimeout(bubbleCountdown.fadeTimerId);
      bubbleCountdown.fadeTimerId = null;
    }
    bubbleCountdown.active = false;
    bubbleCountdown.remainingMs = 0;
    const cdEl = document.getElementById("bubble-countdown");
    if (cdEl) cdEl.textContent = "";
  }

  function updateBubbleCountdownLabel() {
    const cdEl = document.getElementById("bubble-countdown");
    if (!cdEl) return;
    if (!bubbleCountdown.active) {
      cdEl.textContent = "";
      return;
    }
    if (bubbleCountdown.hovered) {
      cdEl.textContent = "已暂停";
    } else {
      const secs = Math.max(1, Math.ceil(bubbleCountdown.remainingMs / 1000));
      cdEl.textContent = `${secs}s 后收起`;
    }
  }

  function startBubbleCountdown(durationMs) {
    clearBubbleCountdown();
    if (!durationMs || durationMs <= 0) return;
    bubbleCountdown.active = true;
    bubbleCountdown.remainingMs = durationMs;
    bubbleCountdown.lastTickAt = Date.now();
    updateBubbleCountdownLabel();

    bubbleCountdown.intervalId = setInterval(() => {
      if (!bubbleCountdown.active) return;
      const now = Date.now();
      if (bubbleCountdown.hovered) {
        bubbleCountdown.lastTickAt = now;
        updateBubbleCountdownLabel();
        return;
      }
      const delta = now - bubbleCountdown.lastTickAt;
      bubbleCountdown.lastTickAt = now;
      bubbleCountdown.remainingMs -= delta;
      if (bubbleCountdown.remainingMs <= 0) {
        clearBubbleCountdown();
        const bubble = document.getElementById("speech-bubble");
        if (bubble && !bubble.classList.contains("hidden")) {
          bubble.classList.add("fading");
          bubbleCountdown.fadeTimerId = setTimeout(() => {
            if (!bubbleCountdown.hovered) hideBubble(false);
          }, 240);
        }
        return;
      }
      updateBubbleCountdownLabel();
    }, 200);
  }

  function showBubble(en, zh = "", opts = {}) {
    if (IS_SETTINGS_VIEW) {
      flashAutoSaved(zh || en || "已完成");
      return;
    }
    const bubble = document.getElementById("speech-bubble");
    const badge = document.getElementById("bubble-badge");
    const enEl = document.getElementById("bubble-en");
    const zhEl = document.getElementById("bubble-zh");
    const extraEl = document.getElementById("bubble-extra");

    bubble.classList.remove("fading");
    badge.textContent = opts.badge || "Haru";
    enEl.textContent = en || "";
    const zhMode = getChineseMode();
    zhEl.classList.remove("zh-hover-mask", "revealed");
    zhEl.onclick = null;
    if (zh && zhMode !== "hide") {
      zhEl.textContent = zh;
      zhEl.classList.remove("hidden");
      if (zhMode === "hover") {
        zhEl.classList.add("zh-hover-mask");
        zhEl.title = "悬停或点击查看中文释义";
        zhEl.onclick = () => zhEl.classList.toggle("revealed");
      } else {
        zhEl.title = "";
      }
    } else {
      zhEl.textContent = "";
      zhEl.classList.add("hidden");
    }

    extraEl.innerHTML = "";
    const hasActions = !!(opts.actions && opts.actions.length);
    if (hasActions) {
      opts.actions.forEach((act) => {
        const btn = document.createElement("button");
        btn.className = act.primary ? "primary-btn" : "mini-tag-btn";
        btn.textContent = act.label;
        btn.onclick = () => {
          act.onClick?.();
          if (act.closeBubble !== false) hideBubble();
        };
        extraEl.appendChild(btn);
      });
      extraEl.classList.remove("hidden");
    } else {
      extraEl.classList.add("hidden");
    }

    state.lastSpokenText = en || "";
    bubbleAnimSeq++;
    const wasHidden = bubble.classList.contains("hidden") || bubble.classList.contains("bubble-closing");
    bubble.classList.remove("bubble-closing", "fading", "hidden");
    positionSpeechBubble();
    if (wasHidden) {
      bubble.classList.add("bubble-entering");
      void bubble.offsetWidth;
      requestAnimationFrame(() => {
        positionSpeechBubble();
        bubble.classList.remove("bubble-entering");
        HostBridge.reportHitRects();
      });
    } else {
      HostBridge.reportHitRects();
    }

    if (opts.speak && en) {
      VoiceEngine.speak(en, state.settings.voice);
    }

    clearTimeout(state.bubbleTimer);
    // All automatic bubbles auto-fade (10s for interactive/greeting, 8s for pure-text) with hover-pause!
    const autoMs = opts.sticky ? 0 : (opts.duration || (hasActions ? 10000 : 8000));
    if (autoMs > 0) {
      startBubbleCountdown(autoMs);
    } else {
      clearBubbleCountdown();
    }
  }

  let bubbleAnimSeq = 0;

  function hideBubble(stopAudio = false) {
    clearBubbleCountdown();
    clearTimeout(state.bubbleTimer);
    if (stopAudio) {
      VoiceEngine.stopSpeaking();
    }
    const bubble = document.getElementById("speech-bubble");
    if (!bubble || bubble.classList.contains("hidden")) return;
    const mySeq = ++bubbleAnimSeq;
    bubble.classList.remove("fading", "bubble-entering");
    bubble.classList.add("bubble-closing");
    setTimeout(() => {
      if (mySeq !== bubbleAnimSeq) return;
      bubble.classList.add("hidden");
      bubble.classList.remove("bubble-closing");
      HostBridge.reportHitRects();
    }, 150);
  }

  const speechBubbleEl = document.getElementById("speech-bubble");
  speechBubbleEl?.addEventListener("mouseenter", () => {
    bubbleCountdown.hovered = true;
    speechBubbleEl.classList.remove("fading");
    if (bubbleCountdown.fadeTimerId) {
      clearTimeout(bubbleCountdown.fadeTimerId);
      bubbleCountdown.fadeTimerId = null;
    }
    updateBubbleCountdownLabel();
  });
  speechBubbleEl?.addEventListener("mouseleave", () => {
    bubbleCountdown.hovered = false;
    bubbleCountdown.lastTickAt = Date.now();
    updateBubbleCountdownLabel();
  });

  document.getElementById("bubble-close-btn").onclick = () => hideBubble(true);
  document.getElementById("bubble-speak-btn").onclick = () => {
    if (state.lastSpokenText) VoiceEngine.speak(state.lastSpokenText, state.settings.voice);
  };

  // ==================== SIDE DOCK & PANELS ====================
  const SPEAKER_SVG = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>`;

  function syncDockActiveButtons() {
    const dockBtns = Array.from(document.querySelectorAll("#side-dock .dock-btn"));
    let activeBtn = null;
    dockBtns.forEach((b) => {
      const p = b.dataset.panel;
      let active = false;
      if (b.id === "dock-quiz-btn") {
        active = state.activePanel === "quiz";
      } else if (p === "settings") {
        active = !state.activePanel && !!state.settingsWindowOpen;
      } else if (p) {
        active = p === state.activePanel;
      }
      b.classList.toggle("active", active);
      if (active) activeBtn = b;
    });

    // Slide the glowing indicator pill smoothly to the active button
    const indicator = document.getElementById("dock-indicator");
    if (indicator) {
      if (activeBtn) {
        const y = activeBtn.offsetTop;
        indicator.style.transform = `translate3d(0, ${y}px, 0) scale(1)`;
        indicator.classList.add("visible");
      } else {
        indicator.classList.remove("visible");
      }
    }
  }

  function setChatMode(mode) {
    if (state.voiceCall?.active) exitVoiceCall();
    state.chatMode = mode === "translate" ? "translate" : (mode === "scan" ? "scan" : "chat");
    document.querySelectorAll("[data-chat-mode]").forEach((b) => {
      b.classList.toggle("active", b.dataset.chatMode === state.chatMode);
    });
    const isTranslate = state.chatMode === "translate";
    const isScan = state.chatMode === "scan";
    document.getElementById("chat-img-btn")?.classList.toggle("hidden", isTranslate || isScan);
    document.getElementById("ui-scan-stage")?.classList.toggle("hidden", !isScan);
    document.getElementById("chat-messages")?.classList.toggle("hidden", isScan);
    document.getElementById("chat-composer-wrap")?.classList.toggle("hidden", isScan);
    if (isTranslate || isScan) clearPendingChatImage();
    const input = document.getElementById("chat-input");
    if (input && !isScan) {
      input.placeholder = isTranslate
        ? "输入英文或中文立即翻译，也支持 Ctrl+V 粘贴截图识字..."
        : `用英语和 Haru 聊天 (${state.settings.englishLevel})，支持 Ctrl+V 粘贴图片...`;
    }
    syncDockActiveButtons();
  }

  function setupSideDock() {
    document.querySelectorAll(".dock-btn[data-panel]").forEach((btn) => {
      btn.addEventListener("click", () => {
        markUserInteraction();
        const target = btn.dataset.panel;
        if (target === "settings") {
          if (state.activePanel) closeFloatingPanels();
          HostBridge.openSettings("overview", null);
        } else if (target === "chat") {
          // Repeatedly clicking Chat while already open causes ZERO change (Talk lives inside Chat!)
          if (state.activePanel === "chat") return;
          toggleFloatingPanel("chat", true);
          if (state.chatMode !== "talk") {
            setTimeout(() => document.getElementById("chat-input")?.focus(), 40);
          }
        } else {
          if (state.activePanel === target) return;
          toggleFloatingPanel(target, true);
        }
      });
    });

    document.getElementById("dock-quiz-btn")?.addEventListener("click", () => {
      markUserInteraction();
      if (state.activePanel === "quiz") return;
      const defaultBook = state.settings?.quizPackId || "all";
      startWordQuiz(defaultBook === "weak", false, defaultBook);
    });

    document.querySelectorAll("[data-close]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const t = btn.dataset.close;
        if (t === "settings") HostBridge.closeSettingsWindow();
        else closeFloatingPanels();
      });
    });
  }

  let panelAnimSeq = 0;

  function triggerSmoothGlide(durationMs = 240) {
    const anchor = document.getElementById("pet-anchor");
    const quizPanel = document.getElementById("quiz-panel");
    anchor?.classList.add("bb-glide-anim");
    quizPanel?.classList.add("bb-glide-anim");
    clearTimeout(window._bbGlideTimer);
    window._bbGlideTimer = setTimeout(() => {
      anchor?.classList.remove("bb-glide-anim");
      quizPanel?.classList.remove("bb-glide-anim");
      HostBridge.reportHitRects();
    }, durationMs + 30);
  }

  function toggleFloatingPanel(name, forceOpen = false) {
    if (!state.activeModal && state.activePanel === name) {
      // Idempotent: clicking the currently active option never closes or resets it
      return;
    }
    if (state.activeModal) {
      closeModals(true);
    }
    panelAnimSeq++;
    closeFloatingPanels(true);
    state.activePanel = name;
    const targetPanel = document.getElementById(`${name}-panel`);
    if (targetPanel) {
      targetPanel.classList.remove("panel-closing", "hidden");
      applyLocalLayout();
      targetPanel.classList.add("panel-entering");
      void targetPanel.offsetWidth;
      requestAnimationFrame(() => {
        targetPanel.classList.remove("panel-entering");
        HostBridge.reportHitRects();
      });
    }
    syncDockActiveButtons();
    document.getElementById("side-dock").classList.add("active-dock");
    if (name === "chat" && state.chatMode !== "talk") {
      setTimeout(() => document.getElementById("chat-input").focus(), 50);
    } else if (name === "actions") {
      prewarmActions();
    }
    syncWindowBounds();
  }

  function closeFloatingPanels(skipSync = false) {
    if (state.voiceCall?.active) {
      exitVoiceCall();
    }
    if (VoiceEngine.isListening()) {
      VoiceEngine.stopListening();
    }

    const panelsToClose = ["chat", "actions", "quiz"]
      .map((id) => document.getElementById(`${id}-panel`))
      .filter((el) => el && !el.classList.contains("hidden"));

    if (skipSync) {
      panelsToClose.forEach((panel) => {
        panel.classList.remove("panel-entering", "panel-closing");
        panel.classList.add("hidden");
      });
      state.activePanel = null;
      return;
    }

    const mySeq = ++panelAnimSeq;
    const wasBlackboard = !!state.blackboard?.active;
    if (wasBlackboard) {
      triggerSmoothGlide(220);
    }
    panelsToClose.forEach((panel) => {
      panel.classList.remove("panel-entering");
      panel.classList.add("panel-closing");
    });

    state.quiz = null;
    state.activePanel = null;
    syncDockActiveButtons();
    document.getElementById("side-dock").classList.remove("active-dock");

    const finalizeClose = () => {
      if (mySeq !== panelAnimSeq) return;
      panelsToClose.forEach((panel) => {
        panel.classList.add("hidden");
        panel.classList.remove("panel-closing");
      });
      const qBody = document.getElementById("quiz-body");
      if (qBody) qBody.scrollTop = 0;
      const scanStage = document.getElementById("ui-scan-stage");
      if (scanStage) scanStage.scrollTop = 0;
      const actGrid = document.getElementById("actions-grid");
      if (actGrid) actGrid.scrollTop = 0;
      if (wasBlackboard && state.blackboard?.active) {
        exitBlackboardMode(true);
      }
      syncWindowBounds(true);
    };

    if (panelsToClose.length > 0) {
      setTimeout(finalizeClose, 150);
    } else {
      finalizeClose();
    }
  }

  function toggleModal(name, defaultTab = null) {
    if (name === "words") {
      HostBridge.openSettings("words", defaultTab || "weak");
    } else {
      HostBridge.openSettings(defaultTab || "overview", null);
    }
  }

  function closeModals() {
    // Settings runs in its own tight SettingsWindow so MainWindow never resizes for modals
  }

  // ==================== ACTIONS & EXPRESSIONS (ENGLISH WORDS) ====================
  function setupActionsPanel() {
    document.querySelectorAll("[data-act-tab]").forEach((tab) => {
      tab.addEventListener("click", () => {
        document.querySelectorAll("[data-act-tab]").forEach((t) => t.classList.remove("active"));
        tab.classList.add("active");
        renderActionsGrid(tab.dataset.actTab);
      });
    });

    document.getElementById("ap-save-weak").addEventListener("click", () => {
      if (!state.currentActionWord) return;
      const a = state.currentActionWord;
      addOrUpdateWeakWord({
        word: a.word.toLowerCase(),
        phonetic: a.phonetic,
        meaning: a.meaning,
        example: a.example,
        level: "A2",
        source: "action"
      });
      showBubble(`Saved "${a.word}" to your Weak Words list!`, `已将「${a.word}」加入不熟练的英文词库！`, { badge: "Saved" });
    });
  }

  function renderActionsGrid(filter) {
    const grid = document.getElementById("actions-grid");
    grid.innerHTML = "";
    const items = HaruPet.ACTIONS_CATALOG.filter((a) => filter === "all" || a.type === filter);

    items.forEach((item) => {
      const btn = document.createElement("button");
      btn.className = "action-word-btn";
      btn.innerHTML = `
        <span class="aw-emoji">${item.emoji}</span>
        <div>
          <span class="aw-en">${item.word}</span>
          <span class="aw-sub">${item.phonetic}</span>
        </div>`;
      btn.addEventListener("click", () => {
        markUserInteraction();
        recordActiveStudySeconds(8);
        document.querySelectorAll(".action-word-btn").forEach((b) => b.classList.remove("playing"));
        btn.classList.add("playing");
        setTimeout(() => btn.classList.remove("playing"), 1400);

        // Haru performs the exact expression/motion and speaks the English word & example
        HaruPet.performAction(item.id);
        state.currentActionWord = item;

        const bar = document.getElementById("action-preview-bar");
        document.getElementById("ap-word").textContent = item.word;
        document.getElementById("ap-phonetic").textContent = item.phonetic;
        document.getElementById("ap-meaning").textContent = item.meaning;
        document.getElementById("ap-example").textContent = `"${item.example}"`;
        bar.classList.remove("hidden");

        showBubble(`${item.word}! ${item.example}`, `${item.word}（${item.meaning}）`, {
          badge: `Action: ${item.word}`,
          speak: true
        });
        HostBridge.reportHitRects();
      });
      grid.appendChild(btn);
    });
  }

  // ==================== ENGLISH CHAT (VISION), TRANSLATE & VOICE CALL ====================
  function clearPendingChatImage() {
    state.pendingImage = null;
    const prev = document.getElementById("chat-image-preview");
    const thumb = document.getElementById("chat-image-thumb");
    const fileInput = document.getElementById("chat-img-input");
    if (prev) prev.classList.add("hidden");
    if (thumb) thumb.src = "";
    if (fileInput) fileInput.value = "";
  }

  function attachChatImageFile(file) {
    if (!file || !file.type.startsWith("image/")) return;
    if (state.chatMode !== "chat") setChatMode("chat");
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 1280;
        let w = img.width;
        let h = img.height;
        if (w > maxDim || h > maxDim) {
          const scale = maxDim / Math.max(w, h);
          w = Math.round(w * scale);
          h = Math.round(h * scale);
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        canvas.getContext("2d").drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.86);
        state.pendingImage = { dataUrl, name: file.name || "screenshot.jpg" };
        const thumb = document.getElementById("chat-image-thumb");
        const nameEl = document.getElementById("chat-image-name");
        if (thumb) thumb.src = dataUrl;
        if (nameEl) nameEl.textContent = state.pendingImage.name;
        document.getElementById("chat-image-preview")?.classList.remove("hidden");
        document.getElementById("chat-input")?.focus();
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  function setupChatPanel() {
    document.querySelectorAll("[data-chat-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextMode = btn.dataset.chatMode;
        if (nextMode === state.chatMode && !state.voiceCall.active) return;
        if (VoiceEngine.isListening()) VoiceEngine.stopListening();
        setChatMode(nextMode);
      });
    });

    const input = document.getElementById("chat-input");
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendChatOrTranslate();
      }
    });

    // Support Ctrl+V pasting screenshots / images directly into Chat or Translate
    input.addEventListener("paste", (e) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const it of items) {
        if (it.type && it.type.startsWith("image/")) {
          const file = it.getAsFile();
          if (file) {
            e.preventDefault();
            if (state.chatMode === "translate" || state.chatMode === "scan") {
              setChatMode("scan");
              analyzeUiScreenshotFile(file);
            } else {
              attachChatImageFile(file);
            }
            return;
          }
        }
      }
    });

    // Support drag-and-drop image onto Chat panel
    const chatPanel = document.getElementById("chat-panel");
    chatPanel?.addEventListener("dragover", (e) => { e.preventDefault(); });
    chatPanel?.addEventListener("drop", (e) => {
      e.preventDefault();
      const file = e.dataTransfer?.files?.[0];
      if (file && file.type.startsWith("image/")) {
        if (state.chatMode === "scan" || state.chatMode === "translate") {
          setChatMode("scan");
          analyzeUiScreenshotFile(file);
        } else {
          attachChatImageFile(file);
        }
      }
    });

    // Global Ctrl+V paste when UI Scan mode is active
    document.addEventListener("paste", (e) => {
      if (state.activePanel !== "chat" || state.chatMode !== "scan") return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const it of items) {
        if (it.type && it.type.startsWith("image/")) {
          const file = it.getAsFile();
          if (file) {
            e.preventDefault();
            analyzeUiScreenshotFile(file);
            return;
          }
        }
      }
    });

    // Screenshot UI Scan triggers (Clipboard-first, zero disk files!)
    document.getElementById("chat-scan-btn")?.addEventListener("click", () => {
      setChatMode("scan");
    });
    const scanDropzone = document.getElementById("ui-scan-dropzone");
    const scanFileInput = document.getElementById("scan-img-input");
    document.getElementById("btn-scan-paste")?.addEventListener("click", (e) => {
      e.stopPropagation();
      pasteClipboardImageForScan();
    });
    document.getElementById("btn-scan-pick")?.addEventListener("click", (e) => {
      e.stopPropagation();
      scanFileInput?.click();
    });
    scanDropzone?.addEventListener("dragover", (e) => {
      e.preventDefault();
      scanDropzone.classList.add("drag-over");
    });
    scanDropzone?.addEventListener("dragleave", () => scanDropzone.classList.remove("drag-over"));
    scanDropzone?.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      scanDropzone.classList.remove("drag-over");
      const file = e.dataTransfer?.files?.[0];
      if (file && file.type.startsWith("image/")) analyzeUiScreenshotFile(file);
    });
    scanFileInput?.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (file) analyzeUiScreenshotFile(file);
      e.target.value = "";
    });

    document.getElementById("chat-img-btn")?.addEventListener("click", () => {
      document.getElementById("chat-img-input")?.click();
    });
    document.getElementById("chat-img-input")?.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (file) attachChatImageFile(file);
    });
    document.getElementById("chat-image-clear")?.addEventListener("click", clearPendingChatImage);

    document.getElementById("chat-send-btn")?.addEventListener("click", sendChatOrTranslate);
    document.getElementById("chat-mic-btn")?.addEventListener("click", toggleVoiceInput);
    document.getElementById("chat-call-btn")?.addEventListener("click", enterVoiceCall);
    document.getElementById("btn-call-hangup")?.addEventListener("click", exitVoiceCall);
    document.getElementById("btn-call-mute")?.addEventListener("click", toggleCallMute);
    document.getElementById("btn-call-push")?.addEventListener("click", handleCallPushButton);
    document.getElementById("stt-stop-btn")?.addEventListener("click", () => VoiceEngine.stopListening());
    document.getElementById("chat-clear-btn")?.addEventListener("click", () => {
      state.chatHistory = [];
      clearPendingChatImage();
      document.getElementById("chat-messages").innerHTML = "";
      addWelcomeChatMessage();
    });
  }

  function addWelcomeChatMessage() {
    appendAssistantBubble({
      replyEn: `Hi! I'm Haru, your ${state.settings.englishLevel} English companion. Type, paste an image, or start a voice call anytime!`,
      replyZh: "嗨！我是你的英语桌宠 Haru。Chat 模式支持打字与上传/粘贴图片识图对话，点击右下角「通话」可开启实时语音电话，切换到 Translate 专注精准翻译！",
      spoken: false
    });
  }

  async function sendChatOrTranslate() {
    const input = document.getElementById("chat-input");
    const text = input.value.trim();
    const attachedImg = state.chatMode === "chat" ? state.pendingImage : null;
    if (!text && !attachedImg) return;

    markUserInteraction();
    input.value = "";
    clearPendingChatImage();
    appendUserBubble(text || "（已发送图片）", attachedImg?.dataUrl || "");

    const thinkingEl = appendThinkingBubble();

    if (state.chatMode === "translate") {
      state.stats.translationsDone++;
      recordActiveStudySeconds(25);

      // If no AI API is configured, check exact match in local professional vocab first
      const apiCfg = state.settings?.api || {};
      const hasAiApi = Boolean((apiCfg.apiKey || "").trim()) || /^https?:\/\/(localhost|127\.0\.0\.1)/i.test(apiCfg.baseUrl || "");
      if (!hasAiApi) {
        const { map } = buildAllEntriesIndex(true);
        const localHit = map.get(text.toLowerCase());
        if (localHit) {
          thinkingEl.remove();
          HaruPet.performAction("friendly");
          const zhParts = [localHit.meaning];
          if (localHit.shortcut) zhParts.push(`快捷键：${localHit.shortcut}`);
          if (localHit.uiLocation) zhParts.push(`位置：${localHit.uiLocation}`);
          appendAssistantBubble({
            replyEn: localHit.phonetic ? `${localHit.word}  ${localHit.phonetic}` : localHit.word,
            replyZh: zhParts.join(" · "),
            correction: "本地专业词库精确命中 · 配置 AI API 可解锁语法精讲",
            vocabulary: [{ word: localHit.word, meaning: localHit.meaning, phonetic: localHit.phonetic || "" }],
            speakText: localHit.word,
            spoken: state.settings.autoSpeak
          });
          return;
        }
      }

      const res = await HostBridge.rpc("aiTranslate", { text });
      thinkingEl.remove();

      HaruPet.performAction(res.emotion || "friendly");
      const isZhInput = /[\u4E00-\u9FFF]/.test(text);
      const zhTrans = (res.translation || "").trim();
      const enText = (res.spokenEnglish || text).trim();
      const targetSpeak = isZhInput ? enText : (zhTrans || enText);
      const isLongSentence = text.split(/\s+/).length >= 5 || text.length > 36;
      if (!state.settings.autoSpeak && targetSpeak && typeof VoiceEngine.prewarm === "function") {
        VoiceEngine.prewarm([targetSpeak], state.settings.voice);
      }
      appendAssistantBubble({
        replyEn: res.phonetic ? `${enText}  ${res.phonetic}` : enText,
        replyZh: zhTrans,
        correction: res.grammarNote || "",
        vocabulary: isLongSentence ? [] : (res.keyWords || []),
        speakText: targetSpeak,
        speakLabel: isZhInput ? "朗读译文" : "朗读译文",
        copyText: isZhInput ? enText : zhTrans,
        spoken: state.settings.autoSpeak
      });
    } else {
      state.stats.messagesSent++;
      recordActiveStudySeconds(30);
      const res = await HostBridge.rpc("aiChat", {
        message: text,
        imageDataUrl: attachedImg?.dataUrl || "",
        history: state.chatHistory
      });
      thinkingEl.remove();

      state.chatHistory.push({ role: "user", content: text || "[Image]" });
      if (res.replyEn) {
        state.chatHistory.push({ role: "assistant", content: res.replyEn });
      }
      if (state.chatHistory.length > 20) state.chatHistory = state.chatHistory.slice(-20);

      HaruPet.performAction(res.emotion || "happy");
      appendAssistantBubble({
        replyEn: res.replyEn || "Let's keep practicing English!",
        replyZh: getChineseMode() !== "hide" ? (res.replyZh || "") : "",
        correction: res.correction || "",
        vocabulary: res.vocabulary || [],
        speakText: res.replyEn || "",
        spoken: state.settings.autoSpeak
      });
    }
  }

  function appendUserBubble(text, imageDataUrl = "") {
    const container = document.getElementById("chat-messages");
    const div = document.createElement("div");
    div.className = "chat-msg user";
    if (imageDataUrl) {
      const img = document.createElement("img");
      img.className = "chat-msg-img";
      img.src = imageDataUrl;
      img.alt = "已上传图片";
      div.appendChild(img);
    }
    if (text) {
      const span = document.createElement("div");
      span.textContent = text;
      div.appendChild(span);
    }
    container.appendChild(div);
    container.scrollTop = container.scrollHeight;
  }

  function appendThinkingBubble() {
    const container = document.getElementById("chat-messages");
    const div = document.createElement("div");
    div.className = "chat-msg assistant";
    div.textContent = "Haru is thinking...";
    container.appendChild(div);
    container.scrollTop = container.scrollHeight;
    return div;
  }

  async function speakWithButtonFeedback(btn, text) {
    if (!text) return;
    if (typeof stopBlackboardSfx === "function") stopBlackboardSfx();
    if (btn) {
      btn.classList.add("is-speaking");
      btn.blur();
    }
    try {
      await VoiceEngine.speak(text, state.settings.voice);
    } finally {
      if (btn) btn.classList.remove("is-speaking");
    }
  }

  function appendAssistantBubble({ replyEn, replyZh, correction, vocabulary, speakText, speakLabel, copyText, spoken }) {
    const container = document.getElementById("chat-messages");
    const div = document.createElement("div");
    div.className = "chat-msg assistant";

    const isStrictStyle = state.settings?.correctionStyle === "strict";
    const isStructuredStrictCard = !!(correction && (isStrictStyle || correction.includes("[✏️") || correction.includes("❌") || correction.includes("✅ 修正")));

    // Strict Coaching Mode: render structured [✏️ 语法与用词修正] card block at the TOP of Haru's reply
    if (isStructuredStrictCard) {
      const card = document.createElement("div");
      card.className = "chat-strict-card";
      const lines = String(correction).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const hasHeader = lines[0] && lines[0].includes("语法与用词修正");
      const titleText = hasHeader ? lines[0] : "[✏️ 语法与用词修正]";
      const bodyLines = hasHeader ? lines.slice(1) : lines;
      card.innerHTML = `
        <div class="chat-strict-head">${escapeHtml(titleText)}</div>
        <div class="chat-strict-lines">
          ${bodyLines.map((line) => {
            const cls = line.startsWith("❌") ? "strict-err" : (line.startsWith("✅") ? "strict-ok" : "strict-note");
            return `<div class="chat-strict-line ${cls}">${escapeHtml(line)}</div>`;
          }).join("")}
        </div>
      `;
      div.appendChild(card);
    }

    const enDiv = document.createElement("div");
    enDiv.className = "chat-msg-text";
    // Render **target word** injected from the learner's active vocab pool as highlighted bold
    const safeEn = escapeHtml(replyEn || "").replace(
      /\*\*([^*]+)\*\*/g,
      '<strong class="chat-vocab-highlight">$1</strong>'
    );
    enDiv.innerHTML = safeEn;
    div.appendChild(enDiv);

    if (replyZh) {
      const zhMode = getChineseMode();
      if (zhMode !== "hide" || state.chatMode === "translate") {
        const zhDiv = document.createElement("div");
        zhDiv.className = "msg-zh";
        zhDiv.textContent = replyZh;
        if (zhMode === "hover" && state.chatMode !== "translate") {
          zhDiv.classList.add("zh-hover-mask");
          zhDiv.title = "悬停或点击查看中文释义";
          zhDiv.onclick = () => zhDiv.classList.toggle("revealed");
        }
        div.appendChild(zhDiv);
      }
    }

    if (correction && !isStructuredStrictCard) {
      const tip = document.createElement("div");
      tip.className = "msg-tip";
      tip.textContent = `💡 ${correction}`;
      div.appendChild(tip);
    }

    if (Array.isArray(vocabulary) && vocabulary.length > 0) {
      const vWrap = document.createElement("div");
      vWrap.className = "msg-vocab-list";
      vocabulary.forEach((v) => {
        if (!v || !v.word) return;
        const chip = document.createElement("button");
        chip.className = "vocab-chip";
        chip.textContent = `+ ${v.word} (${v.meaning || ""})`;
        chip.title = "Click to add to Weak Words (加入不熟练词库)";
        chip.onclick = () => {
          addOrUpdateWeakWord({
            word: v.word,
            phonetic: v.phonetic || "",
            meaning: v.meaning || "",
            example: v.example || "",
            level: state.settings.englishLevel,
            source: state.chatMode === "translate" ? "translate" : "chat"
          });
          chip.textContent = `✓ ${v.word}`;
          chip.disabled = true;
        };
        vWrap.appendChild(chip);
      });
      div.appendChild(vWrap);
    }

    const toSpeak = speakText || replyEn;
    if (toSpeak || copyText) {
      const footer = document.createElement("div");
      footer.className = "msg-footer";
      if (toSpeak) {
        const playBtn = document.createElement("button");
        playBtn.type = "button";
        playBtn.className = "mini-tag-btn";
        playBtn.innerHTML = `${SPEAKER_SVG}<span>${escapeHtml(speakLabel || "朗读")}</span>`;
        playBtn.onclick = () => speakWithButtonFeedback(playBtn, toSpeak);
        footer.appendChild(playBtn);
      }
      if (copyText) {
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "mini-tag-btn";
        copyBtn.innerHTML = `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg><span>复制</span>`;
        copyBtn.onclick = async () => {
          copyBtn.blur();
          try { await navigator.clipboard.writeText(copyText); } catch {}
          const span = copyBtn.querySelector("span");
          if (span) {
            span.textContent = "已复制";
            setTimeout(() => { span.textContent = "复制"; }, 1400);
          }
        };
        footer.appendChild(copyBtn);
      }
      div.appendChild(footer);
    }

    container.appendChild(div);
    container.scrollTop = container.scrollHeight;

    if (spoken && toSpeak) {
      VoiceEngine.speak(toSpeak, state.settings.voice);
    }
  }

  // ==================== HANDS-FREE AI VOICE CALL (语音电话模式) ====================
  function setCallVisualState(mode, statusText, enCaption, zhCaption) {
    const orb = document.getElementById("call-orb");
    const stEl = document.getElementById("call-status-text");
    const enEl = document.getElementById("call-live-en");
    const zhEl = document.getElementById("call-live-zh");
    const pushLbl = document.getElementById("call-push-label");
    if (orb) orb.className = `call-orb ${mode}`;
    if (stEl && statusText) stEl.textContent = statusText;
    if (enEl && enCaption !== undefined) enEl.textContent = enCaption;
    if (zhEl && zhCaption !== undefined) zhEl.textContent = zhCaption;
    if (pushLbl) pushLbl.textContent = mode === "listening" ? "说完发送" : "开始说话";
  }

  function enterVoiceCall() {
    if (state.voiceCall.active) return;
    if (VoiceEngine.isListening()) VoiceEngine.stopListening();
    VoiceEngine.stopSpeaking();

    state.voiceCall = { active: true, muted: false, startedAt: Date.now(), timerId: null, busy: false };
    document.getElementById("chat-messages")?.classList.add("hidden");
    document.getElementById("chat-composer-wrap")?.classList.add("hidden");
    document.getElementById("stt-status-bar")?.classList.add("hidden");
    document.getElementById("voice-call-stage")?.classList.remove("hidden");
    document.getElementById("btn-call-mute")?.classList.remove("active");
    const muteLbl = document.getElementById("call-mute-label");
    if (muteLbl) muteLbl.textContent = "静音";

    const timerEl = document.getElementById("call-timer");
    if (timerEl) timerEl.textContent = "00:00";
    state.voiceCall.timerId = setInterval(() => {
      if (!state.voiceCall.active) return;
      const sec = Math.floor((Date.now() - state.voiceCall.startedAt) / 1000);
      const mm = String(Math.floor(sec / 60)).padStart(2, "0");
      const ss = String(sec % 60).padStart(2, "0");
      if (timerEl) timerEl.textContent = `${mm}:${ss}`;
    }, 1000);

    HaruPet.performAction("happy");
    setCallVisualState("listening", "语音电话已接通", "正在聆听，请直接说英语...", "说完自动发送，或点击「说完发送」");
    startCallListening();
  }

  function exitVoiceCall() {
    if (!state.voiceCall.active) return;
    state.voiceCall.active = false;
    state.voiceCall.busy = false;
    if (state.voiceCall.timerId) {
      clearInterval(state.voiceCall.timerId);
      state.voiceCall.timerId = null;
    }
    if (VoiceEngine.isListening()) VoiceEngine.stopListening();
    VoiceEngine.stopSpeaking();
    document.getElementById("voice-call-stage")?.classList.add("hidden");
    document.getElementById("chat-messages")?.classList.remove("hidden");
    document.getElementById("chat-composer-wrap")?.classList.remove("hidden");
  }

  function toggleCallMute() {
    if (!state.voiceCall.active) return;
    state.voiceCall.muted = !state.voiceCall.muted;
    const btn = document.getElementById("btn-call-mute");
    const lbl = document.getElementById("call-mute-label");
    btn?.classList.toggle("active", state.voiceCall.muted);
    if (lbl) lbl.textContent = state.voiceCall.muted ? "取消静音" : "静音";
    if (state.voiceCall.muted) {
      if (VoiceEngine.isListening()) VoiceEngine.stopListening();
      setCallVisualState("muted", "已静音", "麦克风已静音", "点击「取消静音」继续通话");
    } else {
      startCallListening();
    }
  }

  function handleCallPushButton() {
    if (!state.voiceCall.active || state.voiceCall.busy) return;
    if (state.voiceCall.muted) toggleCallMute();
    else if (VoiceEngine.isListening()) VoiceEngine.stopListening();
    else startCallListening();
  }

  function startCallListening() {
    if (!state.voiceCall.active || state.voiceCall.muted || state.voiceCall.busy) return;
    VoiceEngine.startListening(state.settings, {
      onStart() {
        if (!state.voiceCall.active) return;
        setCallVisualState("listening", "正在聆听...", "请直接说英语...", "说完自动发送给 Haru 回复");
      },
      onStatus(msg) {
        if (!state.voiceCall.active) return;
        setCallVisualState("thinking", msg, "正在转写你的语音...", "");
      },
      onInterim(txt) {
        if (!state.voiceCall.active) return;
        setCallVisualState("listening", "正在聆听...", txt || "请直接说英语...", "识别中...");
      },
      onFinal(txt) {
        if (!state.voiceCall.active) return;
        const clean = (txt || "").trim();
        if (clean) handleCallTurn(clean);
        else if (!state.voiceCall.muted) setTimeout(startCallListening, 350);
      },
      onError(errMsg) {
        if (!state.voiceCall.active) return;
        setCallVisualState("muted", "麦克风提示", errMsg || "语音识别中断", "点击「开始说话」重试");
      },
      onEnd() {}
    });
  }

  async function handleCallTurn(userText) {
    if (!state.voiceCall.active) return;
    state.voiceCall.busy = true;
    markUserInteraction();
    setCallVisualState("thinking", "Haru 思考中...", `"${userText}"`, "正在组织回复...");
    appendUserBubble(userText);

    state.stats.messagesSent++;
    recordActiveStudySeconds(30);
    const res = await HostBridge.rpc("aiChat", {
      message: userText,
      history: state.chatHistory
    });
    if (!state.voiceCall.active) return;

    const replyEn = res.replyEn || "";
    const replyZh = res.replyZh || "";
    state.chatHistory.push({ role: "user", content: userText });
    if (replyEn) state.chatHistory.push({ role: "assistant", content: replyEn });
    if (state.chatHistory.length > 20) state.chatHistory = state.chatHistory.slice(-20);

    HaruPet.performAction(res.emotion || "happy");
    appendAssistantBubble({
      replyEn,
      replyZh,
      correction: res.correction || "",
      vocabulary: res.vocabulary || [],
      speakText: replyEn,
      spoken: false
    });
    saveStats();
    updateChatHeaderBadges();

    setCallVisualState("speaking", "Haru 正在说话...", replyEn.replace(/\*\*/g, ""), replyZh);
    await VoiceEngine.speak(replyEn, state.settings.voice);
    state.voiceCall.busy = false;

    if (state.voiceCall.active && !state.voiceCall.muted) {
      setTimeout(startCallListening, 300);
    }
  }

  function toggleVoiceInput() {
    const micBtn = document.getElementById("chat-mic-btn");
    const bar = document.getElementById("stt-status-bar");
    const statusTxt = document.getElementById("stt-status-text");
    const input = document.getElementById("chat-input");

    if (VoiceEngine.isListening()) {
      VoiceEngine.stopListening();
      return;
    }

    VoiceEngine.startListening(state.settings, {
      onStart(msg) {
        micBtn?.classList.add("recording");
        bar.classList.remove("hidden");
        statusTxt.textContent = msg;
      },
      onStatus(msg) {
        statusTxt.textContent = msg;
      },
      onInterim(txt) {
        input.value = txt;
      },
      onFinal(txt) {
        input.value = txt;
        if (txt.trim()) sendChatOrTranslate();
      },
      onError(errMsg) {
        showBubble("Voice input needs a quick check!", errMsg, { badge: "STT Tip" });
      },
      onEnd() {
        micBtn?.classList.remove("recording");
        bar.classList.add("hidden");
      }
    });
  }

  // ==================== SRS DAILY ACTIVE POOL + DUAL-TRACK REVIEW + 3-TIER PROGRESSIVE QUIZ ====================
  const ALL_BUILTIN_BOOKS = [
    "primary", "junior", "senior",
    "cet4", "cet6", "kaoyan",
    "toefl", "ielts",
    "blender", "antigravity", "dev_compiler"
  ];
  const DEFAULT_ENABLED_BOOKS = ["toefl", "blender", "antigravity", "dev_compiler"];
  const GENERAL_ENGLISH_BOOKS = ["toefl", "ielts", "kaoyan", "cet6", "cet4", "senior", "junior", "primary"];
  const SOFTWARE_ATLAS_BOOKS = ["blender", "antigravity", "dev_compiler"];
  const BOOK_GROUPS = [
    { id: "basic", title: "基础学段（小 / 初 / 高）", books: ["primary", "junior", "senior"] },
    { id: "college", title: "大学考级（四 / 六 / 考研）", books: ["cet4", "cet6", "kaoyan"] },
    { id: "abroad", title: "留学备考（托福 / 雅思）", books: ["toefl", "ielts"] },
    { id: "software", title: "桌面软件图鉴", books: ["blender", "antigravity", "dev_compiler"] }
  ];
  const SRS_TEN_MIN_MS = 10 * 60 * 1000;
  const SRS_ONE_DAY_MS = 24 * 60 * 60 * 1000;
  const SRS_THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;
  const SRS_SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
  const _pendingBookLoads = new Map();

  function getEnabledBooks() {
    const raw = state.settings?.enabledBooks;
    if (Array.isArray(raw) && raw.length > 0) {
      const cleaned = raw.filter((id) => ALL_BUILTIN_BOOKS.includes(id));
      if (cleaned.length > 0) return [...new Set(cleaned)];
    }
    return [...DEFAULT_ENABLED_BOOKS];
  }

  async function ensureBookLoaded(bookId) {
    const id = normalizeBookId(bookId);
    if (!id || id === "all" || id === "weak" || id === "daily") return null;
    const existing = (state.knowledgePacks || []).find((p) => normalizeBookId(p.id || p.bookId) === id);
    if (existing && !existing.lazyUnloaded && Array.isArray(existing.entries) && existing.entries.length > 0) {
      return existing;
    }
    if (_pendingBookLoads.has(id)) return _pendingBookLoads.get(id);
    const task = (async () => {
      try {
        const res = await HostBridge.rpc("loadKnowledgePack", { bookId: id });
        if (res && res.ok && res.pack) {
          const loaded = res.pack;
          loaded.lazyUnloaded = false;
          loaded.enabled = true;
          loaded.entryCount = Array.isArray(loaded.entries) ? loaded.entries.length : (loaded.entryCount || 0);
          const idx = (state.knowledgePacks || []).findIndex((p) => normalizeBookId(p.id || p.bookId) === id);
          if (idx >= 0) state.knowledgePacks[idx] = loaded;
          else state.knowledgePacks.push(loaded);
          return loaded;
        }
      } catch (err) {
        console.warn("[VocabLazyLoad] failed:", id, err);
      } finally {
        _pendingBookLoads.delete(id);
      }
      return existing || null;
    })();
    _pendingBookLoads.set(id, task);
    return task;
  }

  async function ensureBooksLoaded(bookIds) {
    const ids = [...new Set((bookIds || []).map((id) => normalizeBookId(id)).filter(Boolean))];
    await Promise.all(ids.map((id) => ensureBookLoaded(id)));
  }

  function unloadDisabledBuiltInPacks(enabledList) {
    const enabledSet = new Set(enabledList || getEnabledBooks());
    (state.knowledgePacks || []).forEach((pack) => {
      const id = normalizeBookId(pack.id || pack.bookId);
      if (!ALL_BUILTIN_BOOKS.includes(id)) return;
      if (!enabledSet.has(id) && !pack.lazyUnloaded && Array.isArray(pack.entries) && pack.entries.length > 0) {
        pack.entryCount = pack.entries.length;
        pack.entries = [];
        pack.lazyUnloaded = true;
        pack.enabled = false;
      }
    });
  }

  function applyEnabledBooksVisibility() {
    const enabled = getEnabledBooks();
    const enabledSet = new Set(enabled);
    ALL_BUILTIN_BOOKS.forEach((id) => {
      const isOn = enabledSet.has(id);
      document.querySelectorAll(`[data-quiz-book="${id}"]`).forEach((el) => el.classList.toggle("hidden", !isOn));
      document.querySelectorAll(`[data-vocab-book="${id}"]`).forEach((el) => el.classList.toggle("hidden", !isOn));
      document.querySelectorAll(`[data-focus-book-card="${id}"]`).forEach((el) => el.classList.toggle("hidden", !isOn));
      const enCb = document.querySelector(`[data-enable-book="${id}"]`);
      const enCard = document.querySelector(`[data-enable-card="${id}"]`);
      if (enCb) enCb.checked = isOn;
      if (enCard) enCard.classList.toggle("checked", isOn);
    });
    const pillsWrap = document.getElementById("enabled-books-pills");
    if (pillsWrap) {
      const enabledList = getEnabledBooks();
      pillsWrap.innerHTML = enabledList.map((id) => `<span class="enabled-book-pill">${escapeHtml(getBookDisplayName(id))}</span>`).join("");
    }
  }

  function normalizeVocabProgress(raw) {
    const today = todayStr();
    const store = raw && typeof raw === "object" ? raw : {};
    const items = store.items && typeof store.items === "object" ? { ...store.items } : {};
    const rawLogs = store.dailyStudyLogs && typeof store.dailyStudyLogs === "object" ? store.dailyStudyLogs : {};
    const dailyStudyLogs = {};
    Object.entries(rawLogs).forEach(([dateKey, arr]) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || !Array.isArray(arr)) return;
      const uniq = [...new Set(arr.map((k) => String(k || "").trim().toLowerCase()).filter(Boolean))];
      if (uniq.length > 0) dailyStudyLogs[dateKey] = uniq;
    });

    // Backfill existing learned/reviewed items into dailyStudyLogs if missing
    Object.values(items).forEach((p) => {
      if (!p || !p.key || p.status === "unseen") return;
      let dk = "";
      if (p.lastReviewedAt) {
        const parsed = new Date(p.lastReviewedAt);
        if (!Number.isNaN(parsed.getTime())) dk = todayStr(parsed);
      }
      if (!dk && /^\d{4}-\d{2}-\d{2}$/.test(p.unlockedDate || "")) {
        dk = p.unlockedDate;
      }
      if (!dk) return;
      if (!dailyStudyLogs[dk]) dailyStudyLogs[dk] = [];
      const k = p.key.toLowerCase();
      if (!dailyStudyLogs[dk].includes(k)) dailyStudyLogs[dk].push(k);
    });

    return {
      dailyDate: store.dailyDate || today,
      dailyQueue: Array.isArray(store.dailyQueue) ? [...store.dailyQueue] : [],
      dailyGoalCelebratedDate: store.dailyGoalCelebratedDate || "",
      items,
      dailyStudyLogs
    };
  }

  function recordDailyStudyLog(words, dateKey = todayStr()) {
    if (!state.vocabProgress) state.vocabProgress = normalizeVocabProgress(null);
    if (!state.vocabProgress.dailyStudyLogs) state.vocabProgress.dailyStudyLogs = {};
    const list = state.vocabProgress.dailyStudyLogs[dateKey] || [];
    const set = new Set(list);
    let added = false;
    (Array.isArray(words) ? words : [words]).forEach((w) => {
      const k = (typeof w === "string" ? w : w?.word || "").trim().toLowerCase();
      if (!k || set.has(k)) return;
      set.add(k);
      list.push(k);
      added = true;
    });
    if (list.length > 0) {
      state.vocabProgress.dailyStudyLogs[dateKey] = list;
    }
    return added;
  }

  function saveVocabProgress() {
    HostBridge.rpc("saveVocabProgress", state.vocabProgress);
    updateDailyProgressBadges();
  }

  function normalizeBookId(rawId) {
    if (rawId === "toefl_core") return "toefl";
    if (rawId === "blender_3d") return "blender";
    return rawId || "custom";
  }

  function buildAllEntriesIndex(includeAllBooks = false) {
    const map = new Map();
    const enabledSet = new Set(getEnabledBooks());
    const byBook = { all: [] };
    ALL_BUILTIN_BOOKS.forEach((id) => { byBook[id] = []; });
    const seenPerBook = new Map();
    (state.knowledgePacks || []).forEach((pack) => {
      if (!includeAllBooks && pack.enabled === false) return;
      const bId = normalizeBookId(pack.bookId || pack.id || "custom");
      if (!includeAllBooks && ALL_BUILTIN_BOOKS.includes(bId) && !enabledSet.has(bId)) return;
      if (!Array.isArray(pack.entries) || pack.entries.length === 0) return;
      if (!byBook[bId]) byBook[bId] = [];
      if (!seenPerBook.has(bId)) seenPerBook.set(bId, new Set());
      const bookSeen = seenPerBook.get(bId);
      pack.entries.forEach((e) => {
        if (!e || !e.word || !e.meaning) return;
        const trimmedWord = e.word.trim();
        if (trimmedWord.length <= 1) return;
        const key = trimmedWord.toLowerCase();
        const normBookId = normalizeBookId(e.bookId || bId);
        const norm = {
          id: e.id || "",
          bookId: normBookId,
          word: trimmedWord,
          phonetic: e.phonetic || "",
          pos: e.pos || e.partOfSpeech || "",
          meaning: e.meaning.trim(),
          category: e.category || "",
          uiSection: e.uiSection || "",
          uiLocation: e.uiLocation || "",
          shortcut: e.shortcut || "",
          example: e.example || "",
          exampleZh: e.exampleZh || "",
          level: e.level || pack.level || "TOEFL",
          _bookName: pack.name || getBookDisplayName(normBookId)
        };
        if (!bookSeen.has(key)) {
          bookSeen.add(key);
          if (!byBook[normBookId]) byBook[normBookId] = [];
          byBook[normBookId].push(norm);
        }
        if (!map.has(key)) {
          map.set(key, norm);
          byBook.all.push(norm);
        }
      });
    });
    return { map, byBook };
  }

  function getWordProgress(key) {
    if (!key) return null;
    const k = key.trim().toLowerCase();
    return state.vocabProgress?.items?.[k] || null;
  }

  function upsertWordProgress(entry, patch) {
    const key = (entry.word || entry.key || "").trim().toLowerCase();
    if (!key) return null;
    const prev = state.vocabProgress.items[key] || {
      key,
      bookId: entry.bookId || "",
      word: entry.word || "",
      status: "unseen",
      seenCount: 0,
      streak: 0,
      nextReviewAt: 0,
      wrongCount: 0,
      correctCount: 0,
      unlockedDate: todayStr(),
      lastReviewedAt: ""
    };
    const next = { ...prev, ...patch, key, word: entry.word || prev.word, bookId: entry.bookId || prev.bookId };
    state.vocabProgress.items[key] = next;
    return next;
  }

  function getActiveFocusBooks() {
    return getEnabledBooks();
  }

  function computeDailyTargets(goal, _ratio, activeBook) {
    const enabled = getEnabledBooks();
    const enabledSet = new Set(enabled);
    const books = (activeBook && activeBook !== "all" && activeBook !== "weak" && enabledSet.has(activeBook))
      ? [activeBook]
      : enabled;
    const targets = {};
    ALL_BUILTIN_BOOKS.forEach((id) => { targets[id] = 0; });
    if (!books.length) return targets;
    const base = Math.floor(goal / books.length);
    let rem = goal - base * books.length;
    books.forEach((b) => {
      targets[b] = base + (rem > 0 ? 1 : 0);
      if (rem > 0) rem--;
    });
    return targets;
  }

  function rebuildUntaughtDailyQueue() {
    const vp = state.vocabProgress;
    if (!vp) return;
    // Keep words already taught today, drop still-unseen ones so newly checked modules take effect immediately
    vp.dailyQueue = (vp.dailyQueue || []).filter((k) => {
      const p = vp.items?.[k];
      return p && p.status !== "unseen";
    });
    ensureDailyActivePool(true);
  }

  function ensureDailyActivePool(shouldPersist = true) {
    if (!state.knowledgePacks || state.knowledgePacks.length === 0) return;
    const today = todayStr();
    const vp = state.vocabProgress || normalizeVocabProgress(null);
    state.vocabProgress = vp;

    let changed = false;
    if (vp.dailyDate !== today) {
      vp.dailyDate = today;
      vp.dailyQueue = [];
      changed = true;
    }

    const goal = Math.max(1, Number(state.settings?.dailyNewWordsGoal) || 10);
    const ratio = state.settings?.dailyFocusRatio || "balanced";
    const { map, byBook } = buildAllEntriesIndex();

    // Prune keys that no longer exist in packs
    const cleanQueue = vp.dailyQueue.filter((k) => map.has(k));
    if (cleanQueue.length !== vp.dailyQueue.length) {
      vp.dailyQueue = cleanQueue;
      changed = true;
    }

    if (vp.dailyQueue.length < goal) {
      const needed = goal - vp.dailyQueue.length;
      const targets = computeDailyTargets(goal, ratio, state.settings?.quizPackId || "all");
      const inQueueSet = new Set(vp.dailyQueue);

      const countInQueue = (bId) => vp.dailyQueue.reduce((n, k) => {
        const e = map.get(k);
        return n + (e && e.bookId === bId ? 1 : 0);
      }, 0);

      const unlockFromList = (list, count) => {
        let added = 0;
        for (const e of list) {
          if (added >= count) break;
          const k = e.word.toLowerCase();
          if (inQueueSet.has(k)) continue;
          const prog = vp.items[k];
          if (prog && prog.status !== "unseen") continue;
          inQueueSet.add(k);
          vp.dailyQueue.push(k);
          upsertWordProgress(e, { status: "unseen", unlockedDate: today });
          added++;
          changed = true;
        }
        return added;
      };

      let unlocked = 0;
      const enabledBooks = getEnabledBooks();
      for (const bId of enabledBooks) {
        if (unlocked >= needed) break;
        const want = Math.max(0, (targets[bId] || 0) - countInQueue(bId));
        if (want > 0 && Array.isArray(byBook[bId]) && byBook[bId].length > 0) {
          unlocked += unlockFromList(byBook[bId], Math.min(want, needed - unlocked));
        }
      }

      // Fill any remainder from all enabled entries in natural order
      if (unlocked < needed) {
        unlockFromList(byBook.all, needed - unlocked);
      }
    }

    if (changed && shouldPersist) {
      saveVocabProgress();
    } else {
      updateDailyProgressBadges();
    }
  }

  function unlockExtraDailyWords(count = 5, preferredBook = "all") {
    const today = todayStr();
    const normPreferred = preferredBook === "all" ? "all" : normalizeBookId(preferredBook);
    const { byBook } = buildAllEntriesIndex(true);
    const vp = state.vocabProgress;
    const inQueueSet = new Set(vp.dailyQueue);
    const sourceList = (normPreferred && normPreferred !== "all" && byBook[normPreferred]?.length)
      ? byBook[normPreferred]
      : byBook.all;
    let added = 0;
    for (const e of sourceList) {
      if (added >= count) break;
      const k = e.word.toLowerCase();
      if (inQueueSet.has(k)) continue;
      const prog = vp.items[k];
      if (prog && prog.status !== "unseen") continue;
      inQueueSet.add(k);
      vp.dailyQueue.push(k);
      upsertWordProgress(e, { status: "unseen", unlockedDate: today });
      added++;
    }
    if (added > 0) saveVocabProgress();
    return added;
  }

  function getDailyProgressStats(bookFilter = "all") {
    const now = Date.now();
    const goal = Math.max(1, Number(state.settings?.dailyNewWordsGoal) || 10);
    const vp = state.vocabProgress || normalizeVocabProgress(null);
    const { map } = buildAllEntriesIndex();

    let taughtToday = 0;
    let unseenToday = 0;
    for (const k of vp.dailyQueue || []) {
      const prog = vp.items[k];
      if (!prog || prog.status === "unseen") unseenToday++;
      else taughtToday++;
    }

    let dueCount = 0;
    let activeCount = 0;
    let earliestNext = Infinity;
    Object.values(vp.items || {}).forEach((p) => {
      if (!p || !map.has(p.key)) return;
      if (bookFilter !== "all" && bookFilter !== "weak" && p.bookId !== bookFilter) return;
      if (p.status === "learning" || p.status === "reviewing") {
        activeCount++;
        const nextAt = Number(p.nextReviewAt) || 0;
        if (nextAt <= now) dueCount++;
        else if (nextAt < earliestNext) earliestNext = nextAt;
      }
    });

    return {
      goal,
      taughtToday,
      unseenToday,
      dueCount,
      activeCount,
      earliestNextReviewAt: Number.isFinite(earliestNext) ? earliestNext : 0
    };
  }

  function updateDailyProgressBadges() {
    const st = getDailyProgressStats("all");
    const dockBadge = document.getElementById("dock-quiz-badge");
    if (dockBadge) {
      dockBadge.textContent = `${st.taughtToday}/${st.goal}`;
      dockBadge.classList.toggle("has-due", st.dueCount > 0);
      dockBadge.classList.toggle("done", st.dueCount === 0 && st.taughtToday >= st.goal);
      dockBadge.title = st.dueCount > 0
        ? `今日进度 ${st.taughtToday}/${st.goal} · 有 ${st.dueCount} 个词到期可复习`
        : `今日进度 ${st.taughtToday}/${st.goal}`;
    }
    const sbWords = document.getElementById("sb-today-words");
    if (sbWords) {
      sbWords.textContent = `${st.taughtToday} / ${st.goal}`;
    }
    const dueBadge = document.getElementById("quiz-due-count");
    if (dueBadge) {
      const reviewPoolCount = Math.max(st.dueCount, (state.weakWords || []).filter((w) => !w.mastered).length);
      dueBadge.textContent = String(reviewPoolCount);
    }
  }

  function maybeCelebrateDailyGoal() {
    const today = todayStr();
    const st = getDailyProgressStats("all");
    if (st.taughtToday >= st.goal && state.vocabProgress.dailyGoalCelebratedDate !== today) {
      state.vocabProgress.dailyGoalCelebratedDate = today;
      saveVocabProgress();
      HaruPet.performAction("cheer");
      showBubble(
        `Awesome! You completed today's ${st.goal}-word goal! I'm so proud of you!`,
        `太棒啦！你已经完成了今天的 ${st.goal} 词学习目标，Haru 为你鼓掌庆祝！🎉`,
        { badge: "🎯 今日目标达成", speak: state.settings?.autoSpeak !== false, duration: 9000 }
      );
    }
  }

  function formatRelativeReviewTime(nextAt) {
    if (!nextAt) return "";
    const diffMs = nextAt - Date.now();
    if (diffMs <= 0) return "已到期复习";
    const mins = Math.ceil(diffMs / 60000);
    if (mins < 60) return `${mins} 分钟后复习`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return `${hours} 小时后复习`;
    const days = Math.round(hours / 24);
    return `${days} 天后复习`;
  }

  function getBookDisplayName(bookId) {
    if (bookId === "daily") return "今日词袋";
    if (bookId === "primary") return "小学核心词";
    if (bookId === "junior") return "初中核心词";
    if (bookId === "senior") return "高中核心词";
    if (bookId === "cet4") return "四级 CET-4";
    if (bookId === "cet6") return "六级 CET-6";
    if (bookId === "kaoyan") return "考研核心词";
    if (bookId === "toefl" || bookId === "toefl_core") return "托福 TOEFL";
    if (bookId === "ielts") return "雅思 IELTS";
    if (bookId === "blender" || bookId === "blender_3d") return "Blender 3D";
    if (bookId === "antigravity") return "Antigravity";
    if (bookId === "dev_compiler") return "编程与编译";
    if (bookId === "weak") return "个人生词本";
    if (bookId === "all") return "混合学习";
    const found = (state.knowledgePacks || []).find((p) => p.id === bookId || p.bookId === bookId);
    return found ? found.name : "自定义词库";
  }

  function resolveActiveQuizBook(bookOverride = null) {
    const enabled = getEnabledBooks();
    if (bookOverride && enabled.includes(bookOverride)) return bookOverride;
    const saved = state.settings?.quizPackId;
    if (saved && enabled.includes(saved)) return saved;
    return enabled[0] || "toefl";
  }

  function getDailyBatchSize() {
    return Math.max(5, Number(state.settings?.dailyNewWordsGoal) || 10);
  }

  function syncQuizModeTabs(track) {
    const activeTrack = track || state.quizTrack || "learn";
    state.quizTrack = activeTrack;
    document.querySelectorAll("[data-quiz-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.quizMode === activeTrack);
    });
  }

  function syncQuizBookButtons(activeBook) {
    const enabled = getEnabledBooks();
    const target = resolveActiveQuizBook(activeBook);
    const sel = document.getElementById("quiz-book-select");
    if (sel) {
      const prevOpts = Array.from(sel.options).map((o) => o.value).join(",");
      const nextOpts = enabled.join(",");
      if (prevOpts !== nextOpts) {
        sel.innerHTML = "";
        enabled.forEach((id) => {
          const opt = document.createElement("option");
          opt.value = id;
          opt.textContent = getBookDisplayName(id);
          sel.appendChild(opt);
        });
      }
      sel.value = target;
    }
    return target;
  }

  function animateQuizBodyTransition() {
    const body = document.getElementById("quiz-body");
    if (!body) return;
    body.classList.remove("quiz-body-enter");
    requestAnimationFrame(() => {
      body.classList.add("quiz-body-enter");
    });
  }

  function setHeaderRestudyVisible(visible) {
    document.getElementById("btn-header-restudy")?.classList.toggle("hidden", !visible);
  }

  function triggerRestudyCurrentBatch() {
    const q = state.quiz;
    if (!q || q.mode !== "quiz" || !q.questions?.length) return;
    markUserInteraction();
    VoiceEngine.stopSpeaking();
    const seen = new Set();
    const batch = [];
    q.questions.forEach((item) => {
      const k = (item.word || "").toLowerCase();
      if (!k || seen.has(k)) return;
      seen.add(k);
      batch.push(item);
    });
    if (!batch.length) return;
    const isReview = !!q.isDedicatedReview || !!q.isConsolidatePrev;
    const { batches } = getDailyBatchesForBook(q.bookId);
    state.quiz = {
      mode: isReview ? "review_preview" : "wordlist",
      bookId: q.bookId,
      batches,
      batchIndex: Math.min(q.batchIndex || 0, Math.max(0, batches.length - 1)),
      words: batch,
      maskZh: false,
      isReviewPreview: isReview,
      isConsolidatePrev: !!q.isConsolidatePrev,
      previewTitle: q.isConsolidatePrev ? "巩固上一批重点词" : (isReview ? "专攻复习 · 考前速览" : "今日词单")
    };
    if (isReview && q.isDedicatedReview) {
      renderReviewHub(q.bookId);
      return;
    }
    HaruPet.performAction("friendly");
    renderWordListStage();
  }

  // ==================== MINI IDLE BUBBLE (NON-INTRUSIVE, 6s AUTO-FADE, 2H SNOOZE) ====================
  function hideMiniIdleBubble(immediate = false) {
    const el = document.getElementById("mini-idle-bubble");
    if (!el) return;
    if (state.miniIdleTimer) {
      clearTimeout(state.miniIdleTimer);
      state.miniIdleTimer = null;
    }
    if (el.classList.contains("hidden")) return;
    if (immediate) {
      el.classList.remove("fading");
      el.classList.add("hidden");
      syncWindowBounds(true);
      return;
    }
    el.classList.add("fading");
    setTimeout(() => {
      if (!state.miniIdleHovered) {
        el.classList.remove("fading");
        el.classList.add("hidden");
        syncWindowBounds(true);
      }
    }, 280);
  }

  function scheduleMiniIdleAutoFade() {
    if (state.miniIdleTimer) clearTimeout(state.miniIdleTimer);
    state.miniIdleTimer = setTimeout(() => {
      if (!state.miniIdleHovered) hideMiniIdleBubble(false);
    }, 6000);
  }

  function showMiniIdleBubble(html, onClickAction) {
    const el = document.getElementById("mini-idle-bubble");
    const content = document.getElementById("mini-idle-content");
    if (!el || !content) return;
    hideBubble(false);
    content.innerHTML = html;
    content.onclick = () => {
      hideMiniIdleBubble(true);
      if (typeof onClickAction === "function") onClickAction();
    };
    el.classList.remove("hidden", "fading");
    syncWindowBounds(true);
    scheduleMiniIdleAutoFade();
  }

  function triggerIdleProactiveQuiz() {
    if (Date.now() < (state.idleSnoozeUntil || 0)) return;
    ensureDailyActivePool(false);
    const activeBook = syncQuizBookButtons(resolveActiveQuizBook());
    const { byBook } = buildAllEntriesIndex(true);

    // 1. Directly quiz due review words first, then any already-learned words in activeBook, then mistakes
    let pool = collectDueReviewItems(activeBook, false);
    if (pool.length === 0) {
      pool = collectDueReviewItems(activeBook, true);
    }
    if (pool.length === 0) {
      pool = collectMistakeItems();
    }

    if (pool.length > 0) {
      const questions = pool.slice(0, 4);
      syncQuizModeTabs("review");
      launchQuizSession(questions, activeBook, byBook.all, { isAntiForget: true });
      return;
    }

    // 2. If user hasn't learned any words yet, directly open today's word list for quick study
    startWordQuiz(false, false, activeBook);
  }

  function triggerIdleMiniBubble() {
    triggerIdleProactiveQuiz();
  }

  function startSingleWordQuiz(entry) {
    const { byBook } = buildAllEntriesIndex();
    const prog = getWordProgress(entry.word);
    const qItem = {
      ...entry,
      streak: prog?.streak || 0,
      status: prog?.status || "learning",
      nextReviewAt: prog?.nextReviewAt || 0
    };
    if (typeof VoiceEngine.prewarm === "function") {
      VoiceEngine.prewarm([qItem.word], state.settings.voice);
    }
    state.quiz = {
      mode: "quiz",
      bookId: entry.bookId || "all",
      questions: [qItem],
      allPool: byBook.all,
      index: 0,
      correct: 0,
      missed: [],
      answered: false
    };
    closeModals();
    toggleFloatingPanel("quiz", true);
    HaruPet.performAction("excited");
    renderQuizQuestion();
  }

  // ==================== QUIZ SCENE ATLAS + BLACKBOARD CLASSROOM ENGINE ====================
  const ATLAS_BOOK_ORDER = ["blender", "antigravity", "dev_compiler", "custom"];
  const ATLAS_BOOK_LABELS = {
    blender: "🎨 Blender 3D",
    antigravity: "🤖 Antigravity",
    dev_compiler: "💻 编程与编译",
    custom: "📷 截图识图"
  };

  function getAtlasGroupedByBook() {
    const { byBook } = buildAllEntriesIndex(true);
    const grouped = {};
    (byBook.all || []).forEach((entry) => {
      if (!entry.uiSection) return;
      const bKey = ATLAS_BOOK_ORDER.includes(entry.bookId) ? entry.bookId : "custom";
      if (!grouped[bKey]) grouped[bKey] = new Map();
      if (!grouped[bKey].has(entry.uiSection)) grouped[bKey].set(entry.uiSection, []);
      grouped[bKey].get(entry.uiSection).push(entry);
    });
    const books = ATLAS_BOOK_ORDER.filter((b) => grouped[b] && grouped[b].size > 0);
    return { grouped, books, allPool: byBook.all || [] };
  }

  function renderQuizAtlasStage(preferredBook = null) {
    if (state.blackboard?.active) {
      if (preferredBook && SOFTWARE_ATLAS_BOOKS.includes(preferredBook)) state.blackboard.book = preferredBook;
      syncQuizModeTabs("atlas");
      renderBlackboardClassroom(false, false);
      return;
    }
    const body = document.getElementById("quiz-body");
    const prog = document.getElementById("quiz-progress-text");
    const titleEl = document.getElementById("quiz-card-title");
    if (!body) return;
    syncQuizModeTabs("atlas");
    document.getElementById("btn-header-restudy")?.classList.add("hidden");
    if (titleEl) titleEl.textContent = "场景图鉴";

    const { grouped, books, allPool } = getAtlasGroupedByBook();
    if (!books.length) {
      body.innerHTML = `<div class="empty-state">暂无界面分区词条，可通过「识图」或设置中的词库中心导入。</div>`;
      return;
    }

    if (preferredBook && books.includes(preferredBook)) state.blackboard.book = preferredBook;
    if (!books.includes(state.blackboard.book)) state.blackboard.book = books[0];
    const secMap = grouped[state.blackboard.book];
    const secNames = Array.from(secMap.keys());
    if (!secNames.includes(state.blackboard.section)) state.blackboard.section = secNames[0];
    const items = secMap.get(state.blackboard.section) || [];
    if (prog) prog.textContent = `${state.blackboard.section} · 共 ${items.length} 项`;

    body.innerHTML = `
      <div class="q-atlas-wrap">
        <div class="q-atlas-pills">
          ${books.map((b) => `<button type="button" class="q-atlas-pill ${b === state.blackboard.book ? "active" : ""}" data-qa-book="${b}">${escapeHtml(ATLAS_BOOK_LABELS[b] || b)}</button>`).join("")}
        </div>
        <div class="q-atlas-sec-strip">
          ${secNames.map((s) => `<button type="button" class="q-atlas-sec-pill ${s === state.blackboard.section ? "active" : ""}" data-qa-sec="${escapeHtml(s)}">${escapeHtml(s)} (${secMap.get(s).length})</button>`).join("")}
        </div>
        <div class="q-atlas-list">
          ${items.map((it) => `
            <div class="q-atlas-row">
              <div class="atlas-item-main">
                <div class="atlas-item-head">
                  <span class="atlas-item-word">${escapeHtml(it.word)}</span>
                  ${it.shortcut ? `<kbd class="atlas-item-kbd">${escapeHtml(it.shortcut)}</kbd>` : ""}
                </div>
                <div class="atlas-item-meaning">${escapeHtml(it.meaning)}</div>
              </div>
              <button type="button" class="atlas-item-speak" data-qa-speak="${escapeHtml(it.word)}" title="朗读">🔊</button>
            </div>
          `).join("")}
        </div>
        <div class="q-atlas-footer">
          <button type="button" id="btn-qa-quiz-sec" class="primary-btn">🎯 测验本界面 (${Math.min(items.length, 15)})</button>
          <button type="button" id="btn-qa-open-bb" class="secondary-btn">⤢ 上黑板开讲</button>
        </div>
      </div>
    `;

    body.querySelectorAll("[data-qa-book]").forEach((b) => {
      b.addEventListener("click", () => {
        state.blackboard.book = b.dataset.qaBook;
        state.blackboard.section = "";
        renderQuizAtlasStage();
      });
    });
    body.querySelectorAll("[data-qa-sec]").forEach((b) => {
      b.addEventListener("click", () => {
        state.blackboard.section = b.dataset.qaSec;
        renderQuizAtlasStage();
      });
    });
    body.querySelectorAll("[data-qa-speak]").forEach((b) => {
      b.addEventListener("click", () => speakWithButtonFeedback(b, b.dataset.qaSpeak));
    });
    document.getElementById("btn-qa-quiz-sec")?.addEventListener("click", () => {
      launchQuizSession(items.slice(0, 15), state.blackboard.book, allPool, { isWarmup: false });
    });
    document.getElementById("btn-qa-open-bb")?.addEventListener("click", () => enterBlackboardMode());
  }

  function stopBlackboardLecture() {
    state.blackboard.lectureSeq++;
    state.blackboard.lecturing = false;
    VoiceEngine.stopSpeaking(true);
    document.querySelectorAll(".bb-focus-bubble.bb-card-speaking").forEach((el) => el.classList.remove("bb-card-speaking"));
    const lecBtn = document.getElementById("bb-lecture");
    if (lecBtn) {
      lecBtn.classList.remove("lecturing");
      lecBtn.textContent = "🔊 Haru 开讲";
    }
  }

  function updateBlackboardToggleButton() {
    const btn = document.getElementById("btn-quiz-blackboard");
    if (!btn) return;
    const isBb = !!state.blackboard.active;
    const ic = btn.querySelector(".bb-toggle-icon");
    const tx = btn.querySelector(".bb-toggle-text");
    if (ic) ic.textContent = isBb ? "⤡" : "⤢";
    if (tx) tx.textContent = isBb ? "收回小窗" : "黑板讲课";
    btn.title = isBb ? "退出黑板模式，收回小窗" : "放大进入黑板讲课模式";
  }

  function applyBlackboardGeometry(_oneShotDirect = false) {
    const isExp = !!state.blackboard.expanded;
    const baseScale = state.blackboard.savedPetScale || state.settings?.petScale || 1.0;
    const targetScale = isExp
      ? Math.min(1.65, Number((baseScale * 1.28).toFixed(2)))
      : baseScale;

    if (Math.abs((HaruPet.getScale ? HaruPet.getScale() : baseScale) - targetScale) > 0.005) {
      HaruPet.setScale(targetScale);
    }

    const { width: petW, height: petH } = getPetDimensions(targetScale);
    const { dockW } = getDockMetrics(targetScale);
    // Always use WPF DIP WorkArea from C# host (NOT window.innerWidth which equals compact MainWindow width!)
    const workW = state.workArea.width || 1920;
    const workH = state.workArea.height || 1032;

    const petOverlapPx = isExp ? Math.round(52 * targetScale) : Math.round(28 * targetScale);
    const visualOverlap = -petOverlapPx;

    const maxAvailW = Math.max(660, workW - (petW + visualOverlap + dockW) - 36);
    const bbW = isExp
      ? Math.round(Math.max(760, Math.min(workW * 0.71, maxAvailW)))
      : Math.round(Math.max(700, Math.min(960, Math.min(workW * 0.56, maxAvailW))));
    const bbH = isExp
      ? Math.round(Math.max(540, Math.min(workH * 0.84, workH - 64)))
      : Math.round(Math.max(470, Math.min(600, Math.min(workH * 0.62, workH - 96))));

    state.blackboard.width = bbW;
    state.blackboard.height = bbH;
    state.blackboard.petOverlap = petOverlapPx;

    document.documentElement.style.setProperty("--bb-w", `${bbW}px`);
    document.documentElement.style.setProperty("--bb-h", `${bbH}px`);
    document.documentElement.style.setProperty("--bb-pet-overlap", `${petOverlapPx}px`);

    // Strictly center the Blackboard ITSELF dead-center on screen (ignoring Haru's width!),
    // then position Haru right beside the Blackboard's right wooden frame (or left if space is tight).
    let bbLeft = Math.max(16, Math.round((workW - bbW) / 2));
    const bbTop = Math.max(44, Math.min(workH - bbH - 16, Math.round((workH - bbH) / 2)));

    const fitsRight = (bbLeft + bbW + visualOverlap + petW + dockW) <= (workW - 10);
    let targetPetX;
    if (fitsRight) {
      targetPetX = Math.round(bbLeft + bbW + visualOverlap);
    } else if ((bbLeft + bbW + visualOverlap + petW) <= (workW - 10)) {
      targetPetX = Math.round(bbLeft + bbW + visualOverlap);
    } else {
      targetPetX = Math.max(12, Math.round(bbLeft - petW - visualOverlap));
    }
    const targetPetY = Math.max(40, Math.min(workH - petH - 12, Math.round(bbTop + bbH - petH)));

    state.blackboard.boardLeft = bbLeft;
    state.blackboard.boardTop = bbTop;

    const anchor = document.getElementById("pet-anchor");
    if (anchor) {
      anchor.classList.toggle("open-right", !fitsRight);
      anchor.classList.remove("flip-left");
    }

    setPetPosition(targetPetX, targetPetY, false, targetScale, false);
  }

  function toggleBlackboardExpand() {
    if (!state.blackboard.active) return;
    if (!state.blackboard.expanded && state.blackboard.savedPetScale == null) {
      state.blackboard.savedPetScale = state.settings?.petScale || 1.0;
    }
    triggerSmoothGlide(240);
    state.blackboard.expanded = !state.blackboard.expanded;
    applyBlackboardGeometry(true);
    renderBlackboardClassroom(false, false);
    const maxBtn = document.getElementById("bb-max-btn");
    if (maxBtn) {
      maxBtn.textContent = state.blackboard.expanded ? "❐" : "□";
      maxBtn.title = state.blackboard.expanded ? "还原默认尺寸" : "舒展放大窗口（保留任务栏与 Haru）";
    }
  }

  function openBlackboardDirectly() {
    if (state.activeModal) closeModals(true);
    if (state.blackboard.active && state.activePanel === "quiz") {
      renderBlackboardClassroom(false, false);
      return;
    }
    // Prepare blackboard mode & DOM BEFORE unhiding #quiz-panel so white Quiz card NEVER flashes!
    state.blackboard.savedPetPos = { x: state.petPos.x, y: state.petPos.y };
    state.blackboard.savedPetScale = state.settings?.petScale || 1.0;
    state.blackboard.active = true;
    state.blackboard.expanded = false;
    state.blackboard.view = "split";
    state.blackboard.quiz = null;
    state.blackboard.pageIndex = 0;

    const panel = document.getElementById("quiz-panel");
    if (panel) {
      panel.classList.add("blackboard-mode");
      panel.style.left = "";
      panel.style.top = "";
      panel.style.right = "";
      panel.style.bottom = "";
    }
    updateBlackboardToggleButton();
    renderBlackboardClassroom(false, false);

    panelAnimSeq++;
    triggerSmoothGlide(240);
    if (state.activePanel !== "quiz") {
      closeFloatingPanels(true);
      state.activePanel = "quiz";
      if (panel) {
        panel.classList.remove("panel-closing", "hidden");
        panel.classList.add("panel-entering");
        void panel.offsetWidth;
        requestAnimationFrame(() => {
          panel.classList.remove("panel-entering");
          HostBridge.reportHitRects();
        });
      }
      syncDockActiveButtons();
      document.getElementById("side-dock")?.classList.add("active-dock");
    }
    applyBlackboardGeometry(true);
    HostBridge.rpc("setBlackboardWindowState", { action: "enter" });
    HaruPet.performAction("lecture");
  }

  function enterBlackboardMode() {
    if (state.blackboard.active) return;
    state.blackboard.savedPetPos = { x: state.petPos.x, y: state.petPos.y };
    state.blackboard.savedPetScale = state.settings?.petScale || 1.0;
    state.blackboard.active = true;
    state.blackboard.expanded = false;
    state.blackboard.view = "split";
    state.blackboard.quiz = null;
    state.blackboard.pageIndex = 0;

    triggerSmoothGlide(240);
    document.getElementById("quiz-panel")?.classList.add("blackboard-mode");
    updateBlackboardToggleButton();
    applyBlackboardGeometry(false);
    HostBridge.rpc("setBlackboardWindowState", { action: "enter" });
    HaruPet.performAction("lecture");
    renderBlackboardClassroom();
  }

  function exitBlackboardMode(skipRerender = false) {
    if (!state.blackboard.active) return;
    stopBlackboardLecture();
    triggerSmoothGlide(220);
    const wasExpanded = !!state.blackboard.expanded;
    const restoreScale = state.blackboard.savedPetScale || state.settings?.petScale || 1.0;
    state.blackboard.active = false;
    state.blackboard.expanded = false;
    state.blackboard.savedPetScale = null;
    document.getElementById("quiz-panel")?.classList.remove("blackboard-mode", "bb-expanded");
    updateBlackboardToggleButton();
    HostBridge.rpc("setBlackboardWindowState", { action: "exit" });

    // Restore Haru's original scale & desktop position smoothly when closing Blackboard!
    if (wasExpanded) {
      HaruPet.setScale(restoreScale);
    }
    if (state.blackboard.savedPetPos) {
      const { x, y } = state.blackboard.savedPetPos;
      state.blackboard.savedPetPos = null;
      setPetPosition(x, y, false, restoreScale, false);
    } else {
      syncWindowBounds(true);
    }

    if (!skipRerender && state.activePanel === "quiz") {
      const curBook = resolveActiveQuizBook();
      if (state.quizTrack === "atlas") renderQuizAtlasStage(curBook);
      else if (state.quizTrack === "review") startReviewMode(curBook);
      else startWordQuiz(false, false, curBook);
    }
  }

  const BB_BOOK_SHORT_LABELS = {
    primary: "小学",
    junior: "初中",
    senior: "高中",
    cet4: "四级",
    cet6: "六级",
    kaoyan: "考研",
    toefl: "托福",
    ielts: "雅思",
    blender: "Blender",
    antigravity: "Antigravity",
    dev_compiler: "编程与编译"
  };

  function getBookShortLabel(bookId) {
    const id = normalizeBookId(bookId);
    return BB_BOOK_SHORT_LABELS[id] || getBookDisplayName(id);
  }

  const BB_STARRED_KEY = "harumate_starred_words";

  function getStarredWordSet() {
    try {
      const raw = JSON.parse(localStorage.getItem(BB_STARRED_KEY) || "[]");
      return new Set(Array.isArray(raw) ? raw.map((x) => String(x || "").trim().toLowerCase()).filter(Boolean) : []);
    } catch {
      return new Set();
    }
  }

  function isWordStarred(word) {
    const k = String(word || "").trim().toLowerCase();
    return !!k && getStarredWordSet().has(k);
  }

  function toggleWordStarred(word) {
    const k = String(word || "").trim().toLowerCase();
    if (!k) return false;
    const set = getStarredWordSet();
    let nowStarred = false;
    if (set.has(k)) {
      set.delete(k);
    } else {
      set.add(k);
      nowStarred = true;
    }
    try {
      localStorage.setItem(BB_STARRED_KEY, JSON.stringify([...set]));
    } catch {}
    return nowStarred;
  }

  function collectStarredItems() {
    const set = getStarredWordSet();
    if (set.size === 0) return [];
    const { map } = buildAllEntriesIndex(true);
    const out = [];
    set.forEach((k) => {
      const entry = map.get(k);
      if (entry) out.push(entry);
    });
    return out;
  }

  function getBlackboardModel() {
    const enabledBooks = getEnabledBooks();
    const enabledSet = new Set(enabledBooks);
    const { map, byBook } = buildAllEntriesIndex(true);
    const allEnabledPool = [];
    enabledBooks.forEach((b) => {
      if (Array.isArray(byBook[b])) allEnabledPool.push(...byBook[b]);
    });
    const fallbackPool = allEnabledPool.length ? allEnabledPool : (byBook.all || []);

    // ==================== 1. 词书精背 (books) ====================
    if (state.quizTrack === "books") {
      let vocabBooks = GENERAL_ENGLISH_BOOKS.filter((b) => enabledSet.has(b));
      if (!vocabBooks.length) vocabBooks = ["toefl"];
      if (!state.blackboard.vocabBook || !vocabBooks.includes(state.blackboard.vocabBook)) {
        state.blackboard.vocabBook = vocabBooks.includes("toefl") ? "toefl" : vocabBooks[0];
        state.blackboard.vocabUnitIndex = 0;
        state.blackboard.vocabPickerOpen = false;
      }
      const activeBook = state.blackboard.vocabBook;
      const leftTabs = vocabBooks.map((b) => ({
        id: b,
        label: getBookShortLabel(b),
        title: getBookDisplayName(b)
      }));
      const bookEntries = byBook[activeBook] || [];
      if (!bookEntries.length) {
        return {
          track: "books",
          leftTabs,
          activeLeftTabId: activeBook,
          items: [],
          allPool: fallbackPool,
          bookId: activeBook,
          kicker: getBookDisplayName(activeBook),
          needsLazyLoad: activeBook
        };
      }
      const UNIT_SIZE = 20;
      const totalUnits = Math.max(1, Math.ceil(bookEntries.length / UNIT_SIZE));
      const unitIdx = Math.max(0, Math.min(state.blackboard.vocabUnitIndex || 0, totalUnits - 1));
      state.blackboard.vocabUnitIndex = unitIdx;
      const startIdx = unitIdx * UNIT_SIZE;
      const endIdx = Math.min(bookEntries.length, startIdx + UNIT_SIZE);
      const items = bookEntries.slice(startIdx, endIdx);

      // Compute learned/learning status for each unit for the dropdown number grid
      const unitsMeta = [];
      for (let u = 0; u < totalUnits; u++) {
        const s = u * UNIT_SIZE;
        const e = Math.min(bookEntries.length, s + UNIT_SIZE);
        let learned = 0;
        for (let i = s; i < e; i++) {
          const p = getWordProgress(bookEntries[i].word);
          if (p && p.status !== "unseen") learned++;
        }
        const count = e - s;
        const status = learned >= count && count > 0 ? "done" : (learned > 0 ? "partial" : "unseen");
        unitsMeta.push({ index: u, start: s + 1, end: e, count, learned, status });
      }

      return {
        track: "books",
        leftTabs,
        activeLeftTabId: activeBook,
        items,
        allPool: bookEntries,
        bookId: activeBook,
        kicker: `${getBookDisplayName(activeBook)} · 第 ${unitIdx + 1} 组 (${startIdx + 1}-${endIdx})`,
        needsLazyLoad: null,
        unitIdx,
        totalUnits,
        unitRangeLabel: `第 ${unitIdx + 1} 组 (${startIdx + 1}-${endIdx}) / 共 ${totalUnits} 组`,
        unitsMeta
      };
    }

    // ==================== 2. 场景图鉴 (atlas) ====================
    if (state.quizTrack === "atlas") {
      let swBooks = SOFTWARE_ATLAS_BOOKS.filter((b) => enabledSet.has(b));
      if (!swBooks.length) swBooks = [...SOFTWARE_ATLAS_BOOKS];
      if (!state.blackboard.book || !swBooks.includes(state.blackboard.book)) {
        state.blackboard.book = swBooks[0];
        state.blackboard.section = "";
      }
      const activeSw = state.blackboard.book;
      const leftTabs = swBooks.map((b) => ({
        id: b,
        label: getBookShortLabel(b),
        title: getBookDisplayName(b)
      }));
      const swEntries = byBook[activeSw] || [];
      if (!swEntries.length) {
        return {
          track: "atlas",
          leftTabs,
          activeLeftTabId: activeSw,
          items: [],
          allPool: fallbackPool,
          bookId: activeSw,
          kicker: getBookDisplayName(activeSw),
          needsLazyLoad: activeSw
        };
      }
      const secMap = new Map();
      swEntries.forEach((e) => {
        const sec = (e.uiSection || e.category || `${getBookShortLabel(activeSw)} · 核心界面`).trim();
        if (!secMap.has(sec)) secMap.set(sec, []);
        secMap.get(sec).push(e);
      });
      const sections = Array.from(secMap.entries()).map(([name, list]) => ({ name, items: list }));
      let activeSec = sections.find((s) => s.name === state.blackboard.section) || sections[0];
      state.blackboard.section = activeSec ? activeSec.name : "";
      return {
        track: "atlas",
        leftTabs,
        activeLeftTabId: activeSw,
        sections,
        activeSectionName: state.blackboard.section,
        items: activeSec ? activeSec.items : [],
        allPool: swEntries,
        bookId: activeSw,
        kicker: activeSec ? activeSec.name : getBookDisplayName(activeSw),
        needsLazyLoad: null
      };
    }

    // ==================== 3. 专攻复习 (review: 按日历 | 错题本 | 星标词) ====================
    if (state.quizTrack === "review") {
      const validSubs = ["calendar", "mistakes", "starred"];
      const sub = validSubs.includes(state.blackboard.reviewSub) ? state.blackboard.reviewSub : "calendar";
      state.blackboard.reviewSub = sub;
      const leftTabs = [
        { id: "calendar", label: "按日历", title: "按日历复习（北京时间）" },
        { id: "mistakes", label: "错题本", title: "错题专攻" },
        { id: "starred", label: "星标词", title: "已星标收藏的重点词" }
      ];
      let filterBook = state.blackboard.reviewFilterBook || "all";
      if (filterBook !== "all" && !enabledSet.has(filterBook)) {
        filterBook = "all";
        state.blackboard.reviewFilterBook = "all";
      }

      if (sub === "starred") {
        let starred = collectStarredItems();
        if (filterBook !== "all") {
          starred = starred.filter((w) => normalizeBookId(w.bookId) === filterBook);
        }
        const pool = filterBook !== "all" && (byBook[filterBook] || []).length ? byBook[filterBook] : fallbackPool;
        return {
          track: "review",
          reviewSub: "starred",
          leftTabs,
          activeLeftTabId: "starred",
          filterBooks: enabledBooks,
          activeFilterBook: filterBook,
          items: starred,
          allPool: pool,
          bookId: filterBook !== "all" ? filterBook : resolveActiveQuizBook(),
          kicker: `星标词${filterBook !== "all" ? ` · ${getBookShortLabel(filterBook)}` : ""} (${starred.length})`,
          needsLazyLoad: null,
          emptyHint: filterBook !== "all"
            ? `「${getBookShortLabel(filterBook)}」暂无星标词，在详情卡右上角点 ☆ 即可收藏！`
            : "还没有星标词～在黑板右侧详情卡点击 ☆ 星标 即可随时收藏重点词 ✨"
        };
      }

      if (sub === "mistakes") {
        let mistakes = collectMistakeItems();
        if (filterBook !== "all") {
          mistakes = mistakes.filter((w) => normalizeBookId(w.bookId) === filterBook);
        }
        const pool = filterBook !== "all" && (byBook[filterBook] || []).length ? byBook[filterBook] : fallbackPool;
        return {
          track: "review",
          reviewSub: "mistakes",
          leftTabs,
          activeLeftTabId: "mistakes",
          filterBooks: enabledBooks,
          activeFilterBook: filterBook,
          items: mistakes,
          allPool: pool,
          bookId: filterBook !== "all" ? filterBook : resolveActiveQuizBook(),
          kicker: `错题专攻${filterBook !== "all" ? ` · ${getBookShortLabel(filterBook)}` : ""} (${mistakes.length})`,
          needsLazyLoad: null,
          emptyHint: filterBook !== "all"
            ? `「${getBookShortLabel(filterBook)}」暂无未掌握错题，换个板块或去测验挑战吧！`
            : "太棒了！当前没有待攻克的错题，去「按日历」温故知新吧 ✨"
        };
      }

      // Calendar sub-view (strict Beijing Time Asia/Shanghai YYYY-MM-DD, skipping empty days)
      const rawDays = getStudiedDateEntries();
      const filteredDays = rawDays
        .map((d) => {
          const words = filterBook === "all"
            ? d.words
            : d.words.filter((w) => normalizeBookId(w.bookId) === filterBook);
          return { ...d, words };
        })
        .filter((d) => d.words.length > 0);

      let selDate = state.blackboard.reviewSelectedDate || "";
      if (!selDate || !filteredDays.some((d) => d.dateKey === selDate)) {
        selDate = filteredDays[0]?.dateKey || "";
        state.blackboard.reviewSelectedDate = selDate;
      }
      const activeDay = filteredDays.find((d) => d.dateKey === selDate) || null;
      const todayKey = todayStr();
      if (!state.blackboard.reviewCalYear) {
        const ref = selDate || todayKey;
        state.blackboard.reviewCalYear = Number(ref.slice(0, 4)) || new Date().getFullYear();
        state.blackboard.reviewCalMonth = (Number(ref.slice(5, 7)) || 1) - 1;
      }
      const pool = filterBook !== "all" && (byBook[filterBook] || []).length ? byBook[filterBook] : fallbackPool;
      return {
        track: "review",
        reviewSub: "calendar",
        leftTabs,
        activeLeftTabId: "calendar",
        filterBooks: enabledBooks,
        activeFilterBook: filterBook,
        studiedDays: filteredDays,
        selectedDate: selDate,
        activeDay,
        items: activeDay ? activeDay.words : [],
        allPool: pool,
        bookId: filterBook !== "all" ? filterBook : resolveActiveQuizBook(),
        kicker: activeDay
          ? `按日历 · ${activeDay.dateKey} (${activeDay.words.length}词)`
          : "按日历复习（北京时间）",
        needsLazyLoad: null,
        emptyHint: filterBook !== "all"
          ? `「${getBookShortLabel(filterBook)}」暂无学习记录日期，完成任意测验后会自动按北京时间记录！`
          : "暂无每日学习记录，完成一组学习/测验后将按北京时间自动打卡归档 📅"
      };
    }

    // ==================== 4. 今日词单 (learn) ====================
    ensureDailyActivePool(false);
    let learnFilter = state.blackboard.learnFilterBook || "all";
    if (learnFilter !== "all" && !enabledSet.has(learnFilter)) {
      learnFilter = "all";
      state.blackboard.learnFilterBook = "all";
    }
    if (learnFilter !== "all" && !(byBook[learnFilter] || []).length) {
      return {
        track: "learn",
        leftTabs: [{ id: "batch_0", label: "第 1 批", title: "第 1 批" }],
        activeLeftTabId: "batch_0",
        filterBooks: enabledBooks,
        activeFilterBook: learnFilter,
        items: [],
        allPool: fallbackPool,
        bookId: learnFilter,
        kicker: `今日词单 · ${getBookShortLabel(learnFilter)}`,
        needsLazyLoad: learnFilter
      };
    }

    const batchSize = getDailyBatchSize();
    const vp = state.vocabProgress || normalizeVocabProgress(null);
    const seen = new Set();
    let todayItems = [];
    for (const k of vp.dailyQueue || []) {
      if (seen.has(k)) continue;
      const entry = map.get(k);
      if (!entry) continue;
      const nb = normalizeBookId(entry.bookId);
      if (!enabledSet.has(nb)) continue;
      if (learnFilter !== "all" && nb !== learnFilter) continue;
      seen.add(k);
      todayItems.push(entry);
    }

    // If filtered to a specific enabled book and today's queue doesn't have words from it yet, pull up to batchSize unseen words
    if (todayItems.length === 0) {
      const sourcePool = learnFilter !== "all" ? (byBook[learnFilter] || []) : fallbackPool;
      const unseen = sourcePool.filter((e) => {
        const p = getWordProgress(e.word);
        return !p || p.status === "unseen";
      });
      todayItems = (unseen.length ? unseen : sourcePool).slice(0, batchSize);
    }

    const batches = [];
    for (let i = 0; i < todayItems.length; i += batchSize) {
      batches.push(todayItems.slice(i, i + batchSize));
    }
    if (!batches.length) {
      batches.push([]);
    }
    const leftTabs = batches.map((b, i) => ({
      id: `batch_${i}`,
      label: `第 ${i + 1} 批`,
      title: `今日第 ${i + 1} 批 (${b.length}词)`
    }));
    let activeBatchId = state.blackboard.section;
    if (!leftTabs.some((t) => t.id === activeBatchId)) {
      activeBatchId = leftTabs[0].id;
      state.blackboard.section = activeBatchId;
    }
    const batchIdx = Math.max(0, leftTabs.findIndex((t) => t.id === activeBatchId));
    const items = batches[batchIdx] || [];
    const pool = learnFilter !== "all" && (byBook[learnFilter] || []).length ? byBook[learnFilter] : fallbackPool;
    return {
      track: "learn",
      leftTabs,
      activeLeftTabId: activeBatchId,
      filterBooks: enabledBooks,
      activeFilterBook: learnFilter,
      items,
      allPool: pool,
      bookId: learnFilter !== "all" ? learnFilter : (items[0]?.bookId || resolveActiveQuizBook()),
      kicker: `今日词单 · 第 ${batchIdx + 1} 批${learnFilter !== "all" ? ` · ${getBookShortLabel(learnFilter)}` : ""}`,
      needsLazyLoad: null,
      emptyHint: "今日词单为空，请在设置中启用至少一个词库。"
    };
  }

  function buildBbCalendarGridHtml(year, monthIdx, studiedMap, selectedDate) {
    const firstDow = new Date(year, monthIdx, 1).getDay();
    const daysInMonth = new Date(year, monthIdx + 1, 0).getDate();
    const cells = [];
    for (let i = 0; i < firstDow; i++) {
      cells.push(`<span class="bb-cal-cell empty"></span>`);
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const dk = `${year}-${String(monthIdx + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      const info = studiedMap.get(dk);
      if (info) {
        const cls = [
          "bb-cal-cell studied",
          info.isDueReview ? "due" : "",
          dk === selectedDate ? "selected" : ""
        ].filter(Boolean).join(" ");
        const tip = info.isDueReview
          ? `${dk} · 学过 ${info.words.length} 词（1/3/7天到期建议复习）`
          : `${dk} · 学过 ${info.words.length} 词`;
        cells.push(`<button type="button" class="${cls}" data-bb-cal-day="${dk}" title="${escapeHtml(tip)}">${d}${info.isDueReview ? `<span class="bb-cal-due-dot"></span>` : ""}</button>`);
      } else {
        cells.push(`<span class="bb-cal-cell muted">${d}</span>`);
      }
    }
    return `
      <div class="bb-cal-popover" id="bb-cal-popover">
        <div class="bb-cal-head">
          <button type="button" id="bb-cal-prev" class="bb-cal-nav" title="上个月">‹</button>
          <span class="bb-cal-title">${year}年 ${monthIdx + 1}月</span>
          <button type="button" id="bb-cal-next" class="bb-cal-nav" title="下个月">›</button>
        </div>
        <div class="bb-cal-weekdays"><span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span></div>
        <div class="bb-cal-grid">${cells.join("")}</div>
        <div class="bb-cal-legend"><span><i class="bb-cal-dot-sample studied"></i>已学</span><span><i class="bb-cal-dot-sample due"></i>1/3/7天到期复习</span></div>
      </div>
    `;
  }

  const BB_TOP_TAB_SVG = `<svg viewBox="0 0 112 37" preserveAspectRatio="none" aria-hidden="true"><path d="M 3,37 C 9,37 12,27 15,9 C 17,2.5 21,0 28,0 L 84,0 C 91,0 95,2.5 97,9 C 100,27 103,37 109,37 Z"/></svg>`;
  const BB_LEFT_TAB_SVG = `<svg viewBox="0 0 96 34" preserveAspectRatio="none" aria-hidden="true"><path d="M 96,0 L 18,0 C 8,0 2,5 0.6,14 C 0,16 0,18 0.6,20 C 2,29 8,34 18,34 L 96,34 Z"/></svg>`;
  const BB_ERASER_SVG = `
    <svg class="bb-eraser-svg" viewBox="0 0 66 116" fill="none" aria-hidden="true">
      <rect x="6" y="6" width="22" height="104" rx="6" fill="#2A2623" stroke="rgba(255,255,255,0.14)" stroke-width="1"/>
      <rect x="10" y="10" width="6" height="96" rx="3" fill="rgba(250,246,238,0.18)"/>
      <rect x="24" y="4" width="34" height="108" rx="8" fill="url(#bbWoodGrad)" stroke="#4A2611" stroke-width="1.2"/>
      <rect x="30" y="12" width="6" height="92" rx="3" fill="rgba(255,230,198,0.22)"/>
      <defs>
        <linearGradient id="bbWoodGrad" x1="24" y1="4" x2="58" y2="112" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#A86B3E"/>
          <stop offset="55%" stop-color="#7B4522"/>
          <stop offset="100%" stop-color="#532B12"/>
        </linearGradient>
      </defs>
    </svg>`;
  const BB_SFX_ON_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
  const BB_SFX_OFF_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" x2="16" y1="9" y2="15"/><line x1="16" x2="22" y1="9" y2="15"/></svg>`;

  // Gentle Web Audio Chalk & Felt-Eraser SFX (low volume 16%, warm low-pass filtered, zero harsh frequencies)
  let bbSfxCtx = null;
  let bbActiveSfxNodes = [];

  function isBlackboardSfxMuted() {
    try { return localStorage.getItem("harumate_bb_sfx_muted") === "1"; } catch { return false; }
  }

  function setBlackboardSfxMuted(muted) {
    try { localStorage.setItem("harumate_bb_sfx_muted", muted ? "1" : "0"); } catch {}
    if (muted) stopBlackboardSfx();
  }

  function getBbSfxContext() {
    if (!bbSfxCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      bbSfxCtx = new AC();
    }
    if (bbSfxCtx.state === "suspended") {
      try { bbSfxCtx.resume(); } catch {}
    }
    return bbSfxCtx;
  }

  function stopBlackboardSfx() {
    bbActiveSfxNodes.forEach((n) => {
      try { if (n.gain) n.gain.setTargetAtTime(0.0001, bbSfxCtx.currentTime, 0.012); } catch {}
      try { if (n.src) n.src.stop(bbSfxCtx.currentTime + 0.03); } catch {}
    });
    bbActiveSfxNodes = [];
  }

  function playBlackboardEraseSfx(isFullZ = false) {
    if (isBlackboardSfxMuted()) return;
    const ctx = getBbSfxContext();
    if (!ctx) return;
    stopBlackboardSfx();
    try {
      const dur = isFullZ ? 0.48 : 0.21;
      const sampleRate = ctx.sampleRate;
      const len = Math.floor(sampleRate * dur);
      const buf = ctx.createBuffer(1, len, sampleRate);
      const data = buf.getChannelData(0);
      // Warm brown/pink-tinted noise (soft felt cloth, never harsh white hiss)
      let lastOut = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        lastOut = (lastOut + 0.08 * white) / 1.08;
        data[i] = lastOut * 2.4;
      }

      const src = ctx.createBufferSource();
      src.buffer = buf;

      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 540;
      bp.Q.value = 0.75;

      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 1150;

      const gain = ctx.createGain();
      const t0 = ctx.currentTime;
      gain.gain.setValueAtTime(0.001, t0);
      if (isFullZ) {
        // 3 gentle rhythmic felt swooshes matching the Z trajectory
        gain.gain.linearRampToValueAtTime(0.17, t0 + 0.06);
        gain.gain.linearRampToValueAtTime(0.04, t0 + 0.16);
        gain.gain.linearRampToValueAtTime(0.16, t0 + 0.25);
        gain.gain.linearRampToValueAtTime(0.04, t0 + 0.34);
        gain.gain.linearRampToValueAtTime(0.15, t0 + 0.40);
        gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
      } else {
        gain.gain.linearRampToValueAtTime(0.15, t0 + 0.05);
        gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
      }

      src.connect(bp);
      bp.connect(lp);
      lp.connect(gain);
      gain.connect(ctx.destination);
      src.start(t0);
      src.stop(t0 + dur + 0.02);
      bbActiveSfxNodes.push({ src, gain: gain.gain });
    } catch {}
  }

  function playBlackboardChalkTapSfx() {
    if (isBlackboardSfxMuted()) return;
    const ctx = getBbSfxContext();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const offsets = [0, 0.075, 0.15];
      offsets.forEach((off, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const lp = ctx.createBiquadFilter();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(760 + idx * 90 + Math.random() * 60, t0 + off);
        osc.frequency.exponentialRampToValueAtTime(340, t0 + off + 0.022);
        lp.type = "lowpass";
        lp.frequency.value = 1250;
        gain.gain.setValueAtTime(0.001, t0 + off);
        gain.gain.linearRampToValueAtTime(0.10, t0 + off + 0.004);
        gain.gain.exponentialRampToValueAtTime(0.001, t0 + off + 0.026);
        osc.connect(lp);
        lp.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0 + off);
        osc.stop(t0 + off + 0.03);
        bbActiveSfxNodes.push({ src: osc, gain: gain.gain });
      });
    } catch {}
  }

  function formatShortTabLabel(name) {
    return String(name || "")
      .replace(/^(Blender|Antigravity|编程与编译|开发工具)\s*[·・-]\s*/i, "")
      .replace(/\s*\([^)]*\)/g, "")
      .trim() || name;
  }

  function clearBlackboardEraserTimers() {
    if (Array.isArray(state.blackboard.eraserTimers)) {
      state.blackboard.eraserTimers.forEach((id) => clearTimeout(id));
      state.blackboard.eraserTimers = [];
    }
  }

  // Dual-speed interruptible Chalkboard Eraser transition:
  // - mode="z" (~540ms 3-stroke Z wipe across full board): top tabs, left chapters, book switch, enter/exit Quiz
  // - mode="quick" (~260ms 1-stroke diagonal wipe):
  //     scope="detail": only wipes right detail pane (left directory stays rock-steady!)
  //     scope="board": wipes quiz stage for next question
  // Plan B: Single clean 380ms Chalkboard Eraser wipe (ONLY for entering/exiting Quiz)
  function runBlackboardEraserTransition(updateFn) {
    clearBlackboardEraserTimers();
    const mySeq = ++state.blackboard.eraserSeq;
    const overlay = document.getElementById("bb-eraser-overlay");
    const wipeTarget = document.getElementById("bb-stage-content");

    overlay?.classList.remove("active-wipe");
    wipeTarget?.classList.remove("bb-erasing-wipe");

    if (!overlay || !wipeTarget) {
      updateFn();
      renderBlackboardClassroom(false, false);
      return;
    }

    playBlackboardEraseSfx(false);
    void overlay.offsetWidth;
    void wipeTarget.offsetWidth;
    wipeTarget.classList.add("bb-erasing-wipe");
    overlay.classList.add("active-wipe");

    const tSwap = setTimeout(() => {
      if (state.blackboard.eraserSeq !== mySeq) return;
      updateFn();
      renderBlackboardClassroom(false, false);
    }, 310);

    const tDone = setTimeout(() => {
      if (state.blackboard.eraserSeq !== mySeq) return;
      document.getElementById("bb-eraser-overlay")?.classList.remove("active-wipe");
      document.getElementById("bb-stage-content")?.classList.remove("bb-erasing-wipe");
    }, 395);

    state.blackboard.eraserTimers.push(tSwap, tDone);
  }

  function buildBlackboardQuizOptions(cur, allPool) {
    const distractors = [];
    const seen = new Set([String(cur.meaning || "").trim()]);
    const curBook = normalizeBookId(cur.bookId || "");
    const curCat = String(cur.category || cur.uiSection || "").trim().toLowerCase();
    const pool = Array.isArray(allPool) ? allPool : [];

    const pickFrom = (candidates) => {
      const shuffled = [...candidates].sort(() => Math.random() - 0.5);
      for (const item of shuffled) {
        const m = String(item?.meaning || "").trim();
        if (!m || seen.has(m)) continue;
        seen.add(m);
        distractors.push(m);
        if (distractors.length >= 3) return;
      }
    };

    const sameBook = pool.filter((item) => item && item.meaning && normalizeBookId(item.bookId || "") === curBook);
    // Tier 1: same bookId + same category/uiSection
    if (curCat) {
      pickFrom(sameBook.filter((item) => String(item.category || item.uiSection || "").trim().toLowerCase() === curCat));
    }
    // Tier 2: same bookId
    if (distractors.length < 3) {
      pickFrom(sameBook);
    }
    // Tier 3: fallback only if current book has < 3 distinct distractors
    if (distractors.length < 3) {
      pickFrom(pool.filter((item) => item && item.meaning && normalizeBookId(item.bookId || "") !== curBook));
    }

    return [String(cur.meaning || "").trim(), ...distractors].sort(() => Math.random() - 0.5);
  }

  const BB_QUIZ_MODE_KEY = "harumate_bb_quiz_mode";
  const BB_SPELL_FIRST_HINT_KEY = "harumate_bb_spell_first_hint";
  const BB_SPELL_PHRASE_KW_KEY = "harumate_bb_spell_phrase_kw";
  const BB_SPELL_STOP_WORDS = new Set(["the", "and", "for", "with", "into", "from", "off", "out", "all", "new", "add", "set", "use", "run", "via", "per"]);

  function getBlackboardQuizMode() {
    try {
      const v = localStorage.getItem(BB_QUIZ_MODE_KEY);
      if (v === "choice" || v === "spell") return v;
      return "mixed";
    } catch {
      return "mixed";
    }
  }

  function setBlackboardQuizMode(mode) {
    try {
      const valid = mode === "choice" || mode === "spell" ? mode : "mixed";
      localStorage.setItem(BB_QUIZ_MODE_KEY, valid);
    } catch {}
  }

  function getSpellFirstHintEnabled() {
    try {
      return localStorage.getItem(BB_SPELL_FIRST_HINT_KEY) === "1";
    } catch {
      return false;
    }
  }

  function setSpellFirstHintEnabled(val) {
    try {
      localStorage.setItem(BB_SPELL_FIRST_HINT_KEY, val ? "1" : "0");
    } catch {}
  }

  function getSpellPhraseKeywordOnly() {
    try {
      return localStorage.getItem(BB_SPELL_PHRASE_KW_KEY) === "1";
    } catch {
      return false;
    }
  }

  function setSpellPhraseKeywordOnly(val) {
    try {
      localStorage.setItem(BB_SPELL_PHRASE_KW_KEY, val ? "1" : "0");
    } catch {}
  }

  function clearBlackboardQuizKeyHandler() {
    if (window._bbQuizKeyHandler) {
      document.removeEventListener("keydown", window._bbQuizKeyHandler);
      window._bbQuizKeyHandler = null;
    }
  }

  function normalizeSpellAnswer(raw) {
    return String(raw || "").trim().replace(/\s+/g, " ").toLowerCase();
  }

  function formatFirstLetterHint(target) {
    const clean = String(target || "").trim();
    if (!clean) return "";
    return clean
      .split(/\s+/)
      .map((tok) => {
        const m = tok.match(/[A-Za-z]/);
        return m ? `${m[0]}...` : tok;
      })
      .join(" ");
  }

  function buildSpellingTarget(rawWord, phraseKeywordOnly = false) {
    const clean = String(rawWord || "").trim().replace(/\s+/g, " ");
    if (!clean || clean.length < 2 || !/[A-Za-z]{2,}/.test(clean)) return null;
    const tokens = clean.split(" ");
    if (tokens.length === 1) {
      if (!/^[A-Za-z][A-Za-z'-]*[A-Za-z]$/.test(clean) || clean.length < 2) return null;
      return { prefix: "", target: clean, suffix: "", isPhrase: false, isKeywordOnly: false };
    }
    if (!phraseKeywordOnly) {
      // Hardcore default: full English blind dictation for phrases (e.g. "Reject Hunk", "Overview Panel")
      return { prefix: "", target: clean, suffix: "", isPhrase: true, isKeywordOnly: false };
    }
    // Optional pre-quiz toggle: blank ONLY 1 core alphabetic keyword for long phrases
    let bestIdx = -1;
    let bestScore = -1;
    tokens.forEach((tok, idx) => {
      if (!/^[A-Za-z]{3,}$/.test(tok)) return;
      const lower = tok.toLowerCase();
      const score = tok.length + (BB_SPELL_STOP_WORDS.has(lower) ? -4 : 3);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    });
    if (bestIdx < 0) {
      return { prefix: "", target: clean, suffix: "", isPhrase: true, isKeywordOnly: false };
    }
    return {
      prefix: tokens.slice(0, bestIdx).join(" "),
      target: tokens[bestIdx],
      suffix: tokens.slice(bestIdx + 1).join(" "),
      isPhrase: true,
      isKeywordOnly: true
    };
  }

  function buildSpellingDiffHtml(userRaw, target) {
    const u = String(userRaw || "").trim().replace(/\s+/g, " ");
    const t = String(target || "").trim().replace(/\s+/g, " ");
    if (!u) return `<span class="bb-diff-err">（未输入）</span>`;
    const uLow = u.toLowerCase();
    const tLow = t.toLowerCase();
    // Simple LCS alignment so shifted/missing letters are highlighted accurately
    const m = uLow.length;
    const n = tLow.length;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = uLow[i] === tLow[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const matchedUserIdx = new Set();
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (uLow[i] === tLow[j]) {
        matchedUserIdx.add(i);
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        i++;
      } else {
        j++;
      }
    }
    return Array.from(u)
      .map((ch, idx) => `<span class="${matchedUserIdx.has(idx) ? "bb-diff-ok" : "bb-diff-err"}">${escapeHtml(ch)}</span>`)
      .join("");
  }

  function prepareBlackboardQuestionMeta(bq, qIndex) {
    const q = bq.questions[qIndex];
    bq.spellAttempts = 0;
    if (!q) {
      bq.options = [];
      return;
    }
    if (q._qType === "spell_en" && q._spellInfo) {
      bq.options = [];
    } else {
      bq.options = buildBlackboardQuizOptions(q, bq.allPool);
    }
  }

  function startBlackboardQuiz(items, bookId, allPool, isRetryRound = false) {
    if (!items || !items.length) return;
    const mode = getBlackboardQuizMode();
    const firstHintEnabled = getSpellFirstHintEnabled();
    const phraseKwOnly = getSpellPhraseKeywordOnly();
    const preferSpell = isRetryRound || state.quizTrack === "review";
    const qs = items.slice(0, 12).map((x, idx) => {
      const spellInfo = buildSpellingTarget(x.word, phraseKwOnly);
      let qType = "choice";
      if (mode === "spell" && spellInfo) {
        qType = "spell_en";
      } else if (mode === "mixed" && spellInfo) {
        const prev = getWordProgress(x.word);
        const alreadySeen = !!(prev && (prev.seenCount > 0 || prev.streak > 0));
        if (preferSpell) {
          qType = idx % 3 !== 0 ? "spell_en" : "choice";
        } else if (alreadySeen || idx % 2 === 1) {
          qType = "spell_en";
        }
      }
      return { ...x, _isRetry: !!isRetryRound, _qType: qType, _spellInfo: spellInfo };
    });
    // Prewarm ALL quiz questions immediately so questions 7..12 never hit a cold WebSocket!
    if (typeof VoiceEngine.prewarm === "function") {
      VoiceEngine.prewarm(qs.map((x) => x.word).filter(Boolean), state.settings.voice);
    }
    runBlackboardEraserTransition(() => {
      state.blackboard.view = "quiz";
      const bq = {
        questions: qs,
        initialCount: qs.length,
        index: 0,
        correct: 0,
        missed: [],
        answered: false,
        spellAttempts: 0,
        firstHintEnabled,
        phraseKwOnly,
        allPool: allPool || [],
        bookId: bookId || "all",
        options: []
      };
      prepareBlackboardQuestionMeta(bq, 0);
      state.blackboard.quiz = bq;
    });
  }

  function buildDetailFocusHtml(cur, crispFade = false) {
    if (!cur) return `<div class="empty-state" style="color:#FAF6EE">当前章节暂无词条</div>`;
    const maskCls = state.blackboard.maskZh ? "bb-zh-masked" : "";
    const starred = isWordStarred(cur.word);
    return `
      <div class="bb-focus-bubble ${crispFade ? "bb-crisp-in" : ""}" id="bb-focus-bubble">
        <div class="bb-focus-head">
          <div class="bb-focus-term-group">
            <div class="bb-focus-word-row">
              <span class="bb-focus-word">${escapeHtml(cur.word)}</span>
              ${cur.shortcut ? `<kbd class="bb-keycap">${escapeHtml(cur.shortcut)}</kbd>` : ""}
            </div>
            ${cur.uiLocation ? `<div class="bb-focus-path">📍 ${escapeHtml(cur.uiLocation)}</div>` : ""}
          </div>
          <div class="bb-speak-actions">
            <button type="button" id="bb-star-word" class="bb-ghost-btn bb-star-btn ${starred ? "starred" : ""}" title="${starred ? "取消星标" : "加入星标词"}">${starred ? "★ 已星标" : "☆ 星标"}</button>
            <button type="button" id="bb-read-word" class="bb-lecture-pill">🔊 读词</button>
            ${cur.example ? `<button type="button" id="bb-read-example" class="bb-ghost-btn">🔊 读例句</button>` : ""}
          </div>
        </div>
        <div class="bb-focus-meaning ${maskCls}" data-bb-mask-toggle="1" role="button" tabindex="0" title="${state.blackboard.maskZh ? "点击揭晓释义" : ""}">
          <span class="bb-mask-text">${escapeHtml(cur.meaning)}</span>
          <span class="bb-mask-cover" aria-hidden="true">👁 点击揭晓释义</span>
        </div>
        ${cur.example ? `
          <div class="bb-focus-example">
            <div>例：${escapeHtml(cur.example)}</div>
            ${cur.exampleZh ? `<div class="bb-focus-example-zh ${maskCls}" data-bb-mask-toggle="1" role="button" tabindex="0" title="${state.blackboard.maskZh ? "点击揭晓例句翻译" : ""}"><span class="bb-mask-text">${escapeHtml(cur.exampleZh)}</span><span class="bb-mask-cover" aria-hidden="true">👁 点击揭晓例句翻译</span></div>` : ""}
          </div>
        ` : ""}
      </div>
    `;
  }

  // Updates ONLY the right detail card + active row + thumb card + pager (left directory stays 100% still!)
  function updateBlackboardDetailOnly(crispFade = true, autoSpeakWord = true) {
    const model = getBlackboardModel();
    const items = model.items || [];
    const total = Math.max(1, items.length);
    state.blackboard.pageIndex = Math.max(0, Math.min(state.blackboard.pageIndex, total - 1));
    const cur = items[state.blackboard.pageIndex] || items[0];

    const detailCol = document.getElementById("bb-detail-col");
    const focusWrap = document.getElementById("bb-focus-wrap");
    if (!detailCol || !focusWrap) {
      renderBlackboardClassroom(crispFade, false);
      return;
    }

    detailCol.classList.remove("bb-erasing-z", "bb-erasing-quick");
    focusWrap.innerHTML = buildDetailFocusHtml(cur, crispFade);

    // Sync active highlight in left directory without re-rendering left list
    const dirList = document.getElementById("bb-dir-list");
    dirList?.querySelectorAll("[data-bb-dir-idx]").forEach((el) => {
      const isAct = Number(el.dataset.bbDirIdx) === state.blackboard.pageIndex;
      el.classList.toggle("active", isAct);
      if (isAct && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    });

    // Sync active highlight in expanded right-side 3-col overview grid
    const thumbGrid = document.getElementById("bb-thumb-grid");
    thumbGrid?.querySelectorAll("[data-bb-thumb-idx]").forEach((el) => {
      const isAct = Number(el.dataset.bbThumbIdx) === state.blackboard.pageIndex;
      el.classList.toggle("active", isAct);
      if (isAct && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    });

    // Sync counter & pager disabled state
    const counter = document.getElementById("bb-counter");
    if (counter) counter.textContent = `${state.blackboard.pageIndex + 1} / ${total}`;
    const prevBtn = document.getElementById("bb-prev");
    const nextBtn = document.getElementById("bb-next");
    if (prevBtn) prevBtn.disabled = state.blackboard.pageIndex <= 0;
    if (nextBtn) nextBtn.disabled = state.blackboard.pageIndex >= total - 1;

    // Prewarm upcoming words so rapid next/click plays instantaneously
    if (typeof VoiceEngine.prewarm === "function") {
      const upcoming = items.slice(state.blackboard.pageIndex, state.blackboard.pageIndex + 4).map((x) => x.word);
      if (cur?.example) upcoming.push(cur.example);
      VoiceEngine.prewarm(upcoming.filter(Boolean), state.settings.voice);
    }

    wireBlackboardDetailEvents(focusWrap, cur);

    // Automatically pronounce the selected English word
    if (autoSpeakWord && cur?.word) {
      stopBlackboardSfx();
      const readBtn = document.getElementById("bb-read-word");
      speakWithButtonFeedback(readBtn, cur.word);
    }
  }

  function wireBlackboardDetailEvents(container, cur) {
    container.querySelectorAll("[data-bb-mask-toggle]").forEach((el) => {
      const toggleMask = (e) => {
        if (!el.classList.contains("bb-zh-masked")) return;
        e.stopPropagation();
        el.classList.toggle("revealed");
      };
      el.addEventListener("click", toggleMask);
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggleMask(e);
        }
      });
    });
    document.getElementById("bb-star-word")?.addEventListener("click", (e) => {
      if (!cur?.word) return;
      const nowStarred = toggleWordStarred(cur.word);
      const btn = e.currentTarget;
      btn.classList.toggle("starred", nowStarred);
      btn.textContent = nowStarred ? "★ 已星标" : "☆ 星标";
      btn.title = nowStarred ? "取消星标" : "加入星标词";
      if (state.quizTrack === "review" && state.blackboard.reviewSub === "starred") {
        renderBlackboardClassroom(false, false);
      }
    });
    document.getElementById("bb-read-word")?.addEventListener("click", (e) => {
      if (!cur?.word) return;
      stopBlackboardSfx();
      HaruPet.performAction("lecture");
      speakWithButtonFeedback(e.currentTarget, cur.word);
    });
    document.getElementById("bb-read-example")?.addEventListener("click", (e) => {
      if (!cur?.example) return;
      stopBlackboardSfx();
      HaruPet.performAction("lecture");
      speakWithButtonFeedback(e.currentTarget, cur.example);
    });
  }

  function buildFilterPillsHtml(filterBooks, activeBook, dataAttr) {
    const pills = [
      `<button type="button" class="bb-filter-pill ${activeBook === "all" ? "active" : ""}" ${dataAttr}="all">全部</button>`
    ];
    (filterBooks || []).forEach((b) => {
      pills.push(`<button type="button" class="bb-filter-pill ${activeBook === b ? "active" : ""}" ${dataAttr}="${escapeHtml(b)}">${escapeHtml(getBookShortLabel(b))}</button>`);
    });
    return `<div class="bb-filter-bar">${pills.join("")}</div>`;
  }

  function openBlackboardQuizSetupModal(items, bookId, allPool, batchTitle) {
    const surface = document.querySelector("#quiz-body .bb-surface");
    if (!surface || !items || !items.length) return;
    document.getElementById("bb-quiz-setup-overlay")?.remove();

    let selMode = getBlackboardQuizMode();
    let selFirstHint = getSpellFirstHintEnabled();
    let selPhraseKw = getSpellPhraseKeywordOnly();

    const overlay = document.createElement("div");
    overlay.id = "bb-quiz-setup-overlay";
    overlay.className = "bb-modal-overlay";
    overlay.innerHTML = `
      <div class="bb-setup-card" role="dialog" aria-modal="true" aria-label="测验模式设置">
        <div class="bb-setup-head">
          <div>
            <h3 class="bb-setup-title">测验模式设置</h3>
            <div class="bb-setup-sub">${escapeHtml(batchTitle || "本组词单")} · 共 ${items.length} 词</div>
          </div>
          <button type="button" id="bb-setup-close" class="bb-win-btn" title="关闭">×</button>
        </div>

        <div class="bb-setup-modes" role="radiogroup" aria-label="选择测验模式">
          <button type="button" class="bb-setup-mode-card ${selMode === "choice" ? "active" : ""}" data-setup-mode="choice">
            <span class="bb-setup-mode-icon">⚡</span>
            <strong>仅选择题</strong>
            <span>看英选汉，快速巩固词义</span>
          </button>
          <button type="button" class="bb-setup-mode-card ${selMode === "mixed" ? "active" : ""}" data-setup-mode="mixed">
            <span class="bb-setup-mode-icon">🎯</span>
            <strong>选+拼混合</strong>
            <span>选择与英文默写交替进阶</span>
          </button>
          <button type="button" class="bb-setup-mode-card ${selMode === "spell" ? "active" : ""}" data-setup-mode="spell">
            <span class="bb-setup-mode-icon">✍️</span>
            <strong>纯英文默写</strong>
            <span>无提示硬核全英文拼写挑战</span>
          </button>
        </div>

        <div class="bb-setup-switches" id="bb-setup-switches">
          <label class="bb-setup-switch-row">
            <div>
              <div class="bb-setup-sw-title">首字母提示</div>
              <div class="bb-setup-sw-desc">默认关闭以保持挑战性；开启后默写题展示首字母</div>
            </div>
            <span class="bb-toggle-switch">
              <input type="checkbox" id="bb-setup-first-hint" ${selFirstHint ? "checked" : ""} />
              <span class="bb-toggle-track"></span>
            </span>
          </label>
          <label class="bb-setup-switch-row">
            <div>
              <div class="bb-setup-sw-title">长短语仅填关键词</div>
              <div class="bb-setup-sw-desc">多词短语只挖空 1 个核心词，降低打字负担</div>
            </div>
            <span class="bb-toggle-switch">
              <input type="checkbox" id="bb-setup-phrase-kw" ${selPhraseKw ? "checked" : ""} />
              <span class="bb-toggle-track"></span>
            </span>
          </label>
        </div>

        <div class="bb-setup-footer">
          <button type="button" id="bb-setup-cancel" class="bb-ghost-btn">取消</button>
          <button type="button" id="bb-setup-go" class="bb-start-quiz-btn bb-amber-cta">进入测验 →</button>
        </div>
      </div>
    `;

    surface.appendChild(overlay);

    const syncSwitchState = () => {
      const swBox = document.getElementById("bb-setup-switches");
      if (swBox) swBox.classList.toggle("dimmed", selMode === "choice");
    };
    syncSwitchState();

    overlay.querySelectorAll("[data-setup-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        selMode = btn.dataset.setupMode || "mixed";
        overlay.querySelectorAll("[data-setup-mode]").forEach((b) => {
          b.classList.toggle("active", b.dataset.setupMode === selMode);
        });
        syncSwitchState();
      });
    });

    document.getElementById("bb-setup-first-hint")?.addEventListener("change", (e) => {
      selFirstHint = !!e.target.checked;
    });
    document.getElementById("bb-setup-phrase-kw")?.addEventListener("change", (e) => {
      selPhraseKw = !!e.target.checked;
    });

    const closeModal = () => overlay.remove();
    document.getElementById("bb-setup-close")?.addEventListener("click", closeModal);
    document.getElementById("bb-setup-cancel")?.addEventListener("click", closeModal);
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) closeModal();
    });

    document.getElementById("bb-setup-go")?.addEventListener("click", () => {
      setBlackboardQuizMode(selMode);
      setSpellFirstHintEnabled(selFirstHint);
      setSpellPhraseKeywordOnly(selPhraseKw);
      closeModal();
      stopBlackboardLecture();
      startBlackboardQuiz(items, bookId, allPool, false);
    });
  }

  function renderBlackboardClassroom(animateWrite = false, _fromErase = false) {
    const body = document.getElementById("quiz-body");
    if (!body) return;
    document.getElementById("btn-header-restudy")?.classList.add("hidden");
    const panelEl = document.getElementById("quiz-panel");
    if (panelEl) {
      panelEl.classList.add("blackboard-mode");
      panelEl.classList.toggle("bb-expanded", !!state.blackboard.expanded);
    }

    const model = getBlackboardModel();
    const {
      track,
      leftTabs = [],
      activeLeftTabId = "",
      items = [],
      allPool = [],
      bookId = "toefl",
      kicker = "",
      needsLazyLoad = null
    } = model;

    // Top 4 protruding sticky notes ONLY (no left protruding tabs!)
    const topTabs = [
      { id: "learn", label: "今日词单" },
      { id: "books", label: "词书精背" },
      { id: "atlas", label: "场景图鉴" },
      { id: "review", label: "专攻复习" }
    ];

    const isQuiz = state.blackboard.view === "quiz" && !!state.blackboard.quiz;
    const bq = state.blackboard.quiz;
    const sfxMuted = isBlackboardSfxMuted();

    let surface = body.querySelector(".bb-surface");
    if (!surface) {
      body.innerHTML = `
        <div class="bb-top-tabs hit-zone" id="bb-top-tabs" role="tablist" aria-label="黑板课堂模式切换"></div>
        <div class="bb-surface">
          <div class="bb-topbar" id="bb-topbar"></div>
          <div class="bb-stage-content" id="bb-stage-content"></div>
          <div class="bb-eraser-overlay" id="bb-eraser-overlay">
            <div class="bb-eraser-sweep">
              <div class="bb-eraser-trail"></div>
              ${BB_ERASER_SVG}
            </div>
          </div>
        </div>
      `;
    } else {
      // Ensure any legacy left-tabs container is removed
      document.getElementById("bb-left-tabs")?.remove();
    }

    const topTabsEl = document.getElementById("bb-top-tabs");
    const topbarEl = document.getElementById("bb-topbar");
    const stageEl = document.getElementById("bb-stage-content");
    if (!topTabsEl || !topbarEl || !stageEl) return;

    topTabsEl.innerHTML = topTabs.map((t) => `
      <button type="button" class="bb-top-tab ${state.quizTrack === t.id ? "active" : ""}" data-bb-track="${t.id}" role="tab">
        ${BB_TOP_TAB_SVG}
        <span>${t.label}</span>
      </button>
    `).join("");

    const rightControlsHtml = `
      <div class="bb-topbar-right">
        <button type="button" id="bb-sfx-toggle" class="bb-ghost-btn bb-icon-only ${sfxMuted ? "bb-sfx-muted" : ""}" title="${sfxMuted ? "开启黑板音效" : "静音黑板音效"}" aria-label="黑板音效开关">
          ${sfxMuted ? BB_SFX_OFF_SVG : BB_SFX_ON_SVG}
        </button>
        <button type="button" id="bb-shrink-btn" class="bb-ghost-btn" title="退出黑板模式，收回小窗">⤡ 小窗</button>
        <div class="bb-win-trio">
          <button type="button" id="bb-min-btn" class="bb-win-btn" title="最小化到任务栏">—</button>
          <button type="button" id="bb-max-btn" class="bb-win-btn" title="${state.blackboard.expanded ? "还原默认尺寸" : "舒展放大窗口（保留任务栏与 Haru）"}">${state.blackboard.expanded ? "❐" : "□"}</button>
          <button type="button" id="bb-close-btn" class="bb-win-btn bb-win-close" title="关闭黑板，返回桌面悬浮">×</button>
        </div>
      </div>
    `;

    if (needsLazyLoad) {
      topbarEl.innerHTML = `
        <div class="bb-topbar-left">
          <span class="bb-section-kicker">${escapeHtml(kicker || getBookDisplayName(needsLazyLoad))}</span>
        </div>
        ${rightControlsHtml}
      `;
      stageEl.innerHTML = `<div class="empty-state" style="color:#FAF6EE">正在按需加载「${escapeHtml(getBookDisplayName(needsLazyLoad))}」词库...</div>`;
      ensureBookLoaded(needsLazyLoad).then((loaded) => {
        if (!state.blackboard.active || state.activePanel !== "quiz") return;
        if (loaded && Array.isArray(loaded.entries) && loaded.entries.length > 0) {
          renderBlackboardClassroom(false, false);
        } else {
          stageEl.innerHTML = `<div class="empty-state" style="color:#FAF6EE">未能加载「${escapeHtml(getBookDisplayName(needsLazyLoad))}」词库，请检查词库文件或稍后重试。</div>`;
        }
      });
    } else if (isQuiz) {
      const doneQuiz = bq.index >= bq.questions.length;
      const curQ = !doneQuiz ? bq.questions[bq.index] : null;
      const typeLabel = curQ?._qType === "spell_en" ? "拼写默写" : "选择题";
      const badgeText = doneQuiz ? "测验完成" : `${typeLabel} · ${bq.index + 1} / ${bq.questions.length}`;
      topbarEl.innerHTML = `
        <div class="bb-topbar-left">
          <button type="button" id="bb-exit-quiz" class="bb-ghost-btn">← 退出测验</button>
          <span class="bb-quiz-badge">${badgeText}</span>
        </div>
        ${rightControlsHtml}
      `;
      stageEl.classList.remove("bb-erasing-z", "bb-erasing-quick");
      renderBlackboardQuizStage(stageEl, bq, items, bookId, allPool, animateWrite);
    } else {
      clearBlackboardQuizKeyHandler();
      const total = items.length;
      if (total > 0) {
        state.blackboard.pageIndex = Math.max(0, Math.min(state.blackboard.pageIndex, total - 1));
      } else {
        state.blackboard.pageIndex = 0;
      }
      const cur = items[state.blackboard.pageIndex] || null;

      topbarEl.innerHTML = `
        <div class="bb-topbar-left">
          <span class="bb-section-kicker">${escapeHtml(kicker)}</span>
        </div>
        ${rightControlsHtml}
      `;

      stageEl.classList.remove("bb-erasing-z", "bb-erasing-quick");

      const maskCls = state.blackboard.maskZh ? "bb-zh-masked" : "";

      // Internal sub-tabs bar + inline "+ 添加/管理词书 / 图鉴" or "+ 再来一批" button
      const canManageBooks = track === "books" || track === "atlas";
      const manageBtnLabel = track === "books" ? "+ 添加/管理词书" : "+ 添加/管理图鉴";
      const showAddBatchBtn = track === "learn";
      const subTabsBarHtml = (leftTabs.length > 0 || canManageBooks || showAddBatchBtn)
        ? `<div class="bb-sub-pills-bar" role="tablist">
             ${leftTabs.map((tab) => `
               <button type="button" class="bb-sub-pill ${tab.id === activeLeftTabId ? "active" : ""}" data-bb-left-id="${escapeHtml(tab.id)}" title="${escapeHtml(tab.title || tab.label)}">
                 ${escapeHtml(tab.label)}
               </button>
             `).join("")}
             ${showAddBatchBtn ? `<button type="button" id="bb-add-batch-btn" class="bb-sub-pill bb-manage-pill" title="为当前筛选板块再解锁新的一批单词">+ 再来一批</button>` : ""}
             ${canManageBooks ? `<button type="button" id="bb-manage-books-btn" class="bb-sub-pill bb-manage-pill ${state.blackboard.bookMgrOpen ? "open" : ""}">${manageBtnLabel}</button>` : ""}
           </div>`
        : "";

      const enabledSetNow = new Set(getEnabledBooks());
      const mgrCandidates = track === "books"
        ? ["primary", "junior", "senior", "cet4", "cet6", "kaoyan", "toefl", "ielts"]
        : ["antigravity", "blender", "dev_compiler"];
      const inlineMgrHtml = (canManageBooks && state.blackboard.bookMgrOpen)
        ? `
          <div class="bb-inline-mgr-popover" id="bb-inline-mgr-popover">
            <div class="bb-inline-mgr-head">
              <span>${track === "books" ? "勾选启用升学与考试词书" : "勾选启用桌面软件场景图鉴"}</span>
              <button type="button" id="bb-mgr-close" class="bb-mgr-done-btn">完成</button>
            </div>
            <div class="bb-inline-mgr-chips">
              ${mgrCandidates.map((id) => {
                const on = enabledSetNow.has(id);
                return `<button type="button" class="bb-mgr-chip ${on ? "active" : ""}" data-bb-mgr-book="${id}"><span>${on ? "✓" : "+"}</span><span>${escapeHtml(getBookShortLabel(id))}</span></button>`;
              }).join("")}
            </div>
            <div id="bb-mgr-warn" class="bb-mgr-warn hidden">至少需要保留 1 个已启用词库</div>
          </div>
        `
        : "";

      // Build left column header controls per track
      let leftTopHtml = "";
      if (track === "learn") {
        leftTopHtml = `
          ${subTabsBarHtml}
          ${buildFilterPillsHtml(model.filterBooks, model.activeFilterBook, "data-bb-learn-filter")}
        `;
      } else if (track === "books") {
        const pickerOpen = !!state.blackboard.vocabPickerOpen;
        const gridHtml = pickerOpen
          ? `<div class="bb-unit-grid-popover" id="bb-unit-grid-popover">
               ${(model.unitsMeta || []).map((u) => `
                 <button type="button" class="bb-unit-num-btn status-${u.status} ${u.index === model.unitIdx ? "active" : ""}" data-bb-unit-jump="${u.index}" title="第 ${u.index + 1} 组 (${u.start}-${u.end}) · 已学 ${u.learned}/${u.count}">
                   <span>${u.index + 1}</span>
                 </button>
               `).join("")}
             </div>`
          : "";
        leftTopHtml = `
          ${subTabsBarHtml}
          ${inlineMgrHtml}
          <div class="bb-unit-selector-wrap">
            <div class="bb-unit-selector-bar">
              <button type="button" class="bb-unit-arrow" id="bb-unit-prev" ${model.unitIdx <= 0 ? "disabled" : ""} title="上一组">‹</button>
              <button type="button" class="bb-unit-dropdown-btn ${pickerOpen ? "open" : ""}" id="bb-unit-dropdown" title="点击展开组号网格快速跳转">
                <span>${escapeHtml(model.unitRangeLabel || "第 1 组")}</span>
                <span class="bb-unit-caret">▾</span>
              </button>
              <button type="button" class="bb-unit-arrow" id="bb-unit-next" ${model.unitIdx >= (model.totalUnits || 1) - 1 ? "disabled" : ""} title="下一组">›</button>
            </div>
            ${gridHtml}
          </div>
        `;
      } else if (track === "atlas") {
        leftTopHtml = `
          ${subTabsBarHtml}
          ${inlineMgrHtml}
        `;
      } else if (track === "review") {
        const filterHtml = buildFilterPillsHtml(model.filterBooks, model.activeFilterBook, "data-bb-review-filter");
        if (model.reviewSub === "calendar") {
          const days = model.studiedDays || [];
          const studiedMap = new Map(days.map((d) => [d.dateKey, d]));
          const datePills = days.length
            ? days.map((d) => `
                <button type="button" class="bb-date-pill ${d.dateKey === model.selectedDate ? "active" : ""} ${d.isDueReview ? "due" : ""}" data-bb-cal-pill="${d.dateKey}" title="${d.dateKey} · 学过 ${d.words.length} 词${d.isDueReview ? "（1/3/7天到期建议复习）" : ""}">
                  <span>${escapeHtml(d.label)}</span>
                  <span class="bb-date-cnt">${d.words.length}</span>
                  ${d.isDueReview ? `<span class="bb-date-due-dot"></span>` : ""}
                </button>
              `).join("")
            : `<span class="bb-date-empty-tip">暂无打卡日期</span>`;
          const calGrid = state.blackboard.reviewCalOpen
            ? buildBbCalendarGridHtml(state.blackboard.reviewCalYear, state.blackboard.reviewCalMonth, studiedMap, model.selectedDate)
            : "";
          leftTopHtml = `
            ${subTabsBarHtml}
            ${filterHtml}
            <div class="bb-cal-strip-row">
              <div class="bb-date-pills-scroll">${datePills}</div>
              <button type="button" id="bb-cal-toggle" class="bb-cal-toggle-btn ${state.blackboard.reviewCalOpen ? "active" : ""}" title="展开或收起北京时间月历">📅 月历</button>
            </div>
            ${calGrid}
          `;
        } else {
          leftTopHtml = `
            ${subTabsBarHtml}
            ${filterHtml}
          `;
        }
      }

      const renderDirWordRow = (it, idx) => `
        <div class="bb-dir-item ${idx === state.blackboard.pageIndex ? "active" : ""} ${state.blackboard.maskZh ? "is-masked" : ""}" data-bb-dir-idx="${idx}" role="button" tabindex="0">
          <div class="bb-dir-top">
            <span class="bb-dir-word">${escapeHtml(it.word)}</span>
            ${it.shortcut
              ? `<span class="bb-dir-kbd">${escapeHtml(it.shortcut)}</span>`
              : (it.wrongCount && track === "review" && model.reviewSub === "mistakes"
                ? `<span class="bb-dir-err">错${it.wrongCount}次</span>`
                : (state.blackboard.maskZh ? `<span class="bb-dir-mask-dot" title="自测模式：在右侧点击揭晓释义" aria-hidden="true"></span>` : ""))}
          </div>
          ${state.blackboard.maskZh ? "" : `<div class="bb-dir-zh">${escapeHtml(it.meaning)}</div>`}
        </div>
      `;

      // Build left directory list HTML (atlas uses section accordion; others use flat word rows)
      let dirListHtml = "";
      if (track === "atlas" && Array.isArray(model.sections) && model.sections.length > 0) {
        dirListHtml = model.sections.map((sec) => {
          const isSecActive = sec.name === model.activeSectionName;
          return `
            <div class="bb-atlas-sec-group ${isSecActive ? "active" : ""}">
              <button type="button" class="bb-atlas-sec-head ${isSecActive ? "active" : ""}" data-bb-atlas-sec="${escapeHtml(sec.name)}" title="${escapeHtml(sec.name)}">
                <span class="bb-atlas-sec-name">${escapeHtml(sec.name)}</span>
                <span class="bb-atlas-sec-cnt">${sec.items.length}</span>
              </button>
              ${isSecActive ? `
                <div class="bb-atlas-sec-items">
                  ${sec.items.map((it, idx) => renderDirWordRow(it, idx)).join("")}
                </div>
              ` : ""}
            </div>
          `;
        }).join("");
      } else if (items.length > 0) {
        dirListHtml = items.map((it, idx) => renderDirWordRow(it, idx)).join("");
      } else {
        dirListHtml = `<div class="bb-dir-empty">${escapeHtml(model.emptyHint || "当前暂无词条")}</div>`;
      }

      // Expanded mode right-bottom 3-column compact overview grid (`本组词板一览`)
      const expandedGridHtml = (state.blackboard.expanded && items.length > 0)
        ? `
          <div class="bb-overview-grid-wrap" id="bb-overview-grid-wrap">
            <div class="bb-overview-grid-head">
              <span class="bb-overview-grid-title">本组词板一览（${items.length} 词 · 点击切入上方详情）</span>
            </div>
            <div class="bb-thumb-grid" id="bb-thumb-grid">
              ${items.map((it, idx) => `
                <div class="bb-thumb-card ${idx === state.blackboard.pageIndex ? "active" : ""}" data-bb-thumb-idx="${idx}" role="button" tabindex="0">
                  <div class="bb-thumb-top">
                    <span class="bb-thumb-word">${escapeHtml(it.word)}</span>
                    ${it.shortcut ? `<span class="bb-dir-kbd">${escapeHtml(it.shortcut)}</span>` : (state.blackboard.maskZh ? `<span class="bb-dir-mask-dot" aria-hidden="true"></span>` : "")}
                  </div>
                  ${state.blackboard.maskZh ? "" : `<div class="bb-thumb-zh">${escapeHtml(it.meaning)}</div>`}
                </div>
              `).join("")}
            </div>
          </div>
        `
        : "";

      stageEl.innerHTML = `
        <div class="bb-split ${state.blackboard.expanded ? "is-expanded" : ""}">
          <div class="bb-dir-col">
            ${leftTopHtml}
            <div class="bb-dir-list" id="bb-dir-list">
              ${dirListHtml}
            </div>
          </div>

          <div class="bb-detail-col" id="bb-detail-col">
            <div class="bb-focus-wrap" id="bb-focus-wrap">
              ${cur ? buildDetailFocusHtml(cur, animateWrite) : `<div class="empty-state" style="color:rgba(250,246,238,0.72)">${escapeHtml(model.emptyHint || "当前暂无词条")}</div>`}
            </div>
            ${expandedGridHtml}
          </div>
        </div>

        <div class="bb-overview-footer">
          <div class="bb-overview-left">
            <button type="button" id="bb-toggle-mask" class="bb-mask-btn ${state.blackboard.maskZh ? "active" : ""}">${state.blackboard.maskZh ? "👁 显示全部中文" : "👁 遮住中文自测"}</button>
          </div>
          <div class="bb-footer-right">
            <div class="bb-pager">
              <span class="bb-counter" id="bb-counter">${total > 0 ? `${state.blackboard.pageIndex + 1} / ${total}` : "0 / 0"}</span>
              <button type="button" id="bb-prev" class="bb-page-btn" ${state.blackboard.pageIndex <= 0 || total === 0 ? "disabled" : ""} title="上一条">←</button>
              <button type="button" id="bb-next" class="bb-page-btn" ${state.blackboard.pageIndex >= total - 1 || total === 0 ? "disabled" : ""} title="下一条">→</button>
            </div>
            <div class="bb-mode-mini-wrap" id="bb-mode-mini-wrap">
              <button type="button" id="bb-mode-mini-btn" class="bb-mode-mini-pill" title="点击切换测验题型与提示开关（自动记忆）">
                <span id="bb-mode-mini-label">${getBlackboardQuizMode() === "choice" ? "⚡ 仅选择" : (getBlackboardQuizMode() === "spell" ? "✍️ 纯默写" : "⚡ 选+拼")}</span>
                <span class="bb-mode-mini-caret">▾</span>
              </button>
              <div class="bb-mode-popover hidden" id="bb-mode-popover" role="dialog" aria-label="快捷测验模式设置">
                <div class="bb-mode-pop-title">测验模式</div>
                <div class="bb-mode-pop-seg">
                  <button type="button" class="bb-mode-pop-opt ${getBlackboardQuizMode() === "choice" ? "active" : ""}" data-bb-pop-mode="choice">仅选择题</button>
                  <button type="button" class="bb-mode-pop-opt ${getBlackboardQuizMode() === "mixed" ? "active" : ""}" data-bb-pop-mode="mixed">选+拼混合</button>
                  <button type="button" class="bb-mode-pop-opt ${getBlackboardQuizMode() === "spell" ? "active" : ""}" data-bb-pop-mode="spell">纯英文默写</button>
                </div>
                <div class="bb-mode-pop-switches ${getBlackboardQuizMode() === "choice" ? "dimmed" : ""}" id="bb-mode-pop-switches">
                  <label class="bb-mode-pop-sw-row">
                    <span>首字母提示</span>
                    <span class="bb-toggle-switch sm">
                      <input type="checkbox" id="bb-pop-first-hint" ${getSpellFirstHintEnabled() ? "checked" : ""} />
                      <span class="bb-toggle-track"></span>
                    </span>
                  </label>
                  <label class="bb-mode-pop-sw-row">
                    <span>长短语仅填关键词</span>
                    <span class="bb-toggle-switch sm">
                      <input type="checkbox" id="bb-pop-phrase-kw" ${getSpellPhraseKeywordOnly() ? "checked" : ""} />
                      <span class="bb-toggle-track"></span>
                    </span>
                  </label>
                </div>
              </div>
            </div>
            <button type="button" id="bb-start-quiz" class="bb-start-quiz-btn bb-accent-cta" ${total === 0 ? "disabled" : ""}>开始本组测验 →</button>
          </div>
        </div>
      `;

      const activeDir = stageEl.querySelector(".bb-dir-item.active");
      if (activeDir && typeof activeDir.scrollIntoView === "function") {
        activeDir.scrollIntoView({ behavior: "auto", block: "nearest" });
      }
      if (typeof VoiceEngine.prewarm === "function" && items.length > 0) {
        const batchWords = items.slice(0, 12).map((x) => x.word);
        if (cur?.example) batchWords.push(cur.example);
        VoiceEngine.prewarm(batchWords.filter(Boolean), state.settings.voice);
      }

      // Wire word selection (left list + expanded right 3-col cards)
      const selectWordIdx = (nextIdx) => {
        stopBlackboardLecture();
        if (nextIdx === state.blackboard.pageIndex) {
          const sameItem = items[nextIdx];
          if (sameItem?.word) {
            stopBlackboardSfx();
            speakWithButtonFeedback(document.getElementById("bb-read-word"), sameItem.word);
          }
          return;
        }
        state.blackboard.pageIndex = nextIdx;
        updateBlackboardDetailOnly(true, true);
      };

      stageEl.querySelectorAll("[data-bb-dir-idx]").forEach((btn) => {
        btn.addEventListener("click", () => selectWordIdx(Number(btn.dataset.bbDirIdx) || 0));
      });
      stageEl.querySelectorAll("[data-bb-thumb-idx]").forEach((btn) => {
        btn.addEventListener("click", () => selectWordIdx(Number(btn.dataset.bbThumbIdx) || 0));
      });

      // Right detail card mask toggle is wired exclusively inside wireBlackboardDetailEvents (no duplicate listeners!)

      // Wire internal sub-tabs bar (batches / exam books / software / review sub-views)
      stageEl.querySelectorAll("[data-bb-left-id]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const nextId = btn.dataset.bbLeftId;
          if (nextId === activeLeftTabId && state.blackboard.view === "split") return;
          stopBlackboardLecture();
          state.blackboard.view = "split";
          state.blackboard.quiz = null;
          state.blackboard.pageIndex = 0;
          state.blackboard.vocabPickerOpen = false;
          if (track === "books") {
            state.blackboard.vocabBook = nextId;
            state.blackboard.vocabUnitIndex = 0;
            await ensureBookLoaded(nextId);
          } else if (track === "atlas") {
            state.blackboard.book = nextId;
            state.blackboard.section = "";
            await ensureBookLoaded(nextId);
          } else if (track === "review") {
            state.blackboard.reviewSub = nextId;
            state.blackboard.reviewCalOpen = false;
          } else {
            state.blackboard.section = nextId;
          }
          renderBlackboardClassroom(false, false);
        });
      });

      // Wire track-specific left-column controls
      stageEl.querySelectorAll("[data-bb-learn-filter]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          stopBlackboardLecture();
          const nextFilter = btn.dataset.bbLearnFilter || "all";
          state.blackboard.learnFilterBook = nextFilter;
          state.blackboard.section = "";
          state.blackboard.pageIndex = 0;
          if (nextFilter !== "all") await ensureBookLoaded(nextFilter);
          renderBlackboardClassroom(false, false);
        });
      });

      stageEl.querySelectorAll("[data-bb-review-filter]").forEach((btn) => {
        btn.addEventListener("click", () => {
          stopBlackboardLecture();
          state.blackboard.reviewFilterBook = btn.dataset.bbReviewFilter || "all";
          state.blackboard.pageIndex = 0;
          renderBlackboardClassroom(false, false);
        });
      });

      document.getElementById("bb-unit-prev")?.addEventListener("click", () => {
        if ((state.blackboard.vocabUnitIndex || 0) <= 0) return;
        stopBlackboardLecture();
        state.blackboard.vocabUnitIndex--;
        state.blackboard.vocabPickerOpen = false;
        state.blackboard.pageIndex = 0;
        renderBlackboardClassroom(false, false);
      });
      document.getElementById("bb-unit-next")?.addEventListener("click", () => {
        if ((state.blackboard.vocabUnitIndex || 0) >= (model.totalUnits || 1) - 1) return;
        stopBlackboardLecture();
        state.blackboard.vocabUnitIndex++;
        state.blackboard.vocabPickerOpen = false;
        state.blackboard.pageIndex = 0;
        renderBlackboardClassroom(false, false);
      });
      document.getElementById("bb-unit-dropdown")?.addEventListener("click", () => {
        state.blackboard.vocabPickerOpen = !state.blackboard.vocabPickerOpen;
        renderBlackboardClassroom(false, false);
      });
      stageEl.querySelectorAll("[data-bb-unit-jump]").forEach((btn) => {
        btn.addEventListener("click", () => {
          stopBlackboardLecture();
          state.blackboard.vocabUnitIndex = Number(btn.dataset.bbUnitJump) || 0;
          state.blackboard.vocabPickerOpen = false;
          state.blackboard.pageIndex = 0;
          renderBlackboardClassroom(false, false);
        });
      });

      stageEl.querySelectorAll("[data-bb-atlas-sec]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const nextSec = btn.dataset.bbAtlasSec;
          if (nextSec === state.blackboard.section) return;
          stopBlackboardLecture();
          state.blackboard.section = nextSec;
          state.blackboard.pageIndex = 0;
          renderBlackboardClassroom(false, false);
        });
      });

      stageEl.querySelectorAll("[data-bb-cal-pill]").forEach((btn) => {
        btn.addEventListener("click", () => {
          stopBlackboardLecture();
          state.blackboard.reviewSelectedDate = btn.dataset.bbCalPill || "";
          state.blackboard.pageIndex = 0;
          renderBlackboardClassroom(false, false);
        });
      });
      document.getElementById("bb-cal-toggle")?.addEventListener("click", () => {
        state.blackboard.reviewCalOpen = !state.blackboard.reviewCalOpen;
        renderBlackboardClassroom(false, false);
      });
      document.getElementById("bb-cal-prev")?.addEventListener("click", () => {
        state.blackboard.reviewCalMonth--;
        if (state.blackboard.reviewCalMonth < 0) {
          state.blackboard.reviewCalMonth = 11;
          state.blackboard.reviewCalYear--;
        }
        renderBlackboardClassroom(false, false);
      });
      document.getElementById("bb-cal-next")?.addEventListener("click", () => {
        state.blackboard.reviewCalMonth++;
        if (state.blackboard.reviewCalMonth > 11) {
          state.blackboard.reviewCalMonth = 0;
          state.blackboard.reviewCalYear++;
        }
        renderBlackboardClassroom(false, false);
      });
      stageEl.querySelectorAll("[data-bb-cal-day]").forEach((btn) => {
        btn.addEventListener("click", () => {
          stopBlackboardLecture();
          state.blackboard.reviewSelectedDate = btn.dataset.bbCalDay || "";
          state.blackboard.reviewCalOpen = false;
          state.blackboard.pageIndex = 0;
          renderBlackboardClassroom(false, false);
        });
      });

      const focusWrap = document.getElementById("bb-focus-wrap");
      if (focusWrap && cur) wireBlackboardDetailEvents(focusWrap, cur);

      document.getElementById("bb-toggle-mask")?.addEventListener("click", () => {
        state.blackboard.maskZh = !state.blackboard.maskZh;
        renderBlackboardClassroom(false, false);
      });
      document.getElementById("bb-prev")?.addEventListener("click", () => {
        if (state.blackboard.pageIndex <= 0) return;
        stopBlackboardLecture();
        state.blackboard.pageIndex--;
        updateBlackboardDetailOnly(true);
      });
      document.getElementById("bb-next")?.addEventListener("click", () => {
        if (state.blackboard.pageIndex >= total - 1) return;
        stopBlackboardLecture();
        state.blackboard.pageIndex++;
        updateBlackboardDetailOnly(true);
      });
      // Wire "+ 再来一批" in 今日词单 (works both for 全部 and single filtered book like 托福)
      document.getElementById("bb-add-batch-btn")?.addEventListener("click", async () => {
        stopBlackboardLecture();
        const batchSize = getDailyBatchSize();
        const targetBook = model.activeFilterBook && model.activeFilterBook !== "all" ? model.activeFilterBook : "all";
        if (targetBook !== "all") await ensureBookLoaded(targetBook);
        const added = unlockExtraDailyWords(batchSize, targetBook);
        if (added > 0) {
          const nextBatchIdx = leftTabs.length;
          state.blackboard.section = `batch_${nextBatchIdx}`;
          state.blackboard.pageIndex = 0;
        }
        renderBlackboardClassroom(false, false);
      });

      // Wire inline "+ 添加/管理词书 / 图鉴" button & live bidirectional book toggle
      document.getElementById("bb-manage-books-btn")?.addEventListener("click", () => {
        state.blackboard.bookMgrOpen = !state.blackboard.bookMgrOpen;
        state.blackboard.vocabPickerOpen = false;
        renderBlackboardClassroom(false, false);
      });
      document.getElementById("bb-mgr-close")?.addEventListener("click", () => {
        state.blackboard.bookMgrOpen = false;
        renderBlackboardClassroom(false, false);
      });
      stageEl.querySelectorAll("[data-bb-mgr-book]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.bbMgrBook;
          if (!id) return;
          const current = getEnabledBooks();
          const has = current.includes(id);
          let next;
          if (has) {
            if (current.length <= 1) {
              document.getElementById("bb-mgr-warn")?.classList.remove("hidden");
              return;
            }
            next = current.filter((x) => x !== id);
          } else {
            next = [...current, id];
          }
          state.settings.enabledBooks = next;
          state.settings.dailyFocusBooks = [...next];
          if (!next.includes(state.settings.quizPackId) && state.settings.quizPackId !== "all" && state.settings.quizPackId !== "weak") {
            state.settings.quizPackId = next.length === 1 ? next[0] : "all";
          }
          if (!has) {
            await ensureBookLoaded(id);
            if (track === "books") {
              state.blackboard.vocabBook = id;
              state.blackboard.vocabUnitIndex = 0;
            } else if (track === "atlas") {
              state.blackboard.book = id;
              state.blackboard.section = "";
            }
          } else {
            unloadDisabledBuiltInPacks(next);
          }
          applyEnabledBooksVisibility();
          rebuildUntaughtDailyQueue();
          await HostBridge.rpc("saveSettings", state.settings);
          renderBlackboardClassroom(false, false);
        });
      });

      // Wire mini mode capsule popover + direct quiz launch (NO modal interruption!)
      const modePopEl = document.getElementById("bb-mode-popover");
      const modeMiniBtn = document.getElementById("bb-mode-mini-btn");
      const modeMiniLabel = document.getElementById("bb-mode-mini-label");
      const modePopSwitches = document.getElementById("bb-mode-pop-switches");
      modeMiniBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        modePopEl?.classList.toggle("hidden");
      });
      modePopEl?.addEventListener("click", (e) => e.stopPropagation());
      stageEl.querySelectorAll("[data-bb-pop-mode]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const nextMode = btn.dataset.bbPopMode || "mixed";
          setBlackboardQuizMode(nextMode);
          stageEl.querySelectorAll("[data-bb-pop-mode]").forEach((b) => {
            b.classList.toggle("active", b.dataset.bbPopMode === nextMode);
          });
          if (modeMiniLabel) {
            modeMiniLabel.textContent = nextMode === "choice" ? "⚡ 仅选择" : (nextMode === "spell" ? "✍️ 纯默写" : "⚡ 选+拼");
          }
          if (modePopSwitches) modePopSwitches.classList.toggle("dimmed", nextMode === "choice");
          modePopEl?.classList.add("hidden");
        });
      });
      document.getElementById("bb-pop-first-hint")?.addEventListener("change", (e) => {
        setSpellFirstHintEnabled(!!e.target.checked);
      });
      document.getElementById("bb-pop-phrase-kw")?.addEventListener("change", (e) => {
        setSpellPhraseKeywordOnly(!!e.target.checked);
      });
      if (window._bbModePopClose) {
        document.removeEventListener("click", window._bbModePopClose);
      }
      window._bbModePopClose = () => {
        document.getElementById("bb-mode-popover")?.classList.add("hidden");
      };
      document.addEventListener("click", window._bbModePopClose);

      document.getElementById("bb-start-quiz")?.addEventListener("click", () => {
        if (!items.length) return;
        modePopEl?.classList.add("hidden");
        stopBlackboardLecture();
        startBlackboardQuiz(items, bookId, allPool, false);
      });
    }

    // High-frequency top tab switching: instant zero-lag switch (no eraser!)
    topTabsEl.querySelectorAll("[data-bb-track]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextTrack = btn.dataset.bbTrack;
        if (nextTrack === state.quizTrack && state.blackboard.view === "split") return;
        stopBlackboardLecture();
        syncQuizModeTabs(nextTrack);
        state.blackboard.view = "split";
        state.blackboard.quiz = null;
        state.blackboard.section = "";
        state.blackboard.vocabPickerOpen = false;
        state.blackboard.bookMgrOpen = false;
        state.blackboard.pageIndex = 0;
        renderBlackboardClassroom(false, false);
      });
    });

    // Exit Quiz -> trigger Plan B 380ms eraser transition back to study sheet
    document.getElementById("bb-exit-quiz")?.addEventListener("click", () => {
      stopBlackboardLecture();
      runBlackboardEraserTransition(() => {
        state.blackboard.view = "split";
        state.blackboard.quiz = null;
      });
    });

    document.getElementById("bb-sfx-toggle")?.addEventListener("click", (e) => {
      const nextMuted = !isBlackboardSfxMuted();
      setBlackboardSfxMuted(nextMuted);
      const btn = e.currentTarget;
      btn.classList.toggle("bb-sfx-muted", nextMuted);
      btn.title = nextMuted ? "开启黑板音效" : "静音黑板音效";
      btn.innerHTML = nextMuted ? BB_SFX_OFF_SVG : BB_SFX_ON_SVG;
    });

    // Bidirectional drag: dragging Blackboard topbar moves BOTH Blackboard & Haru together smoothly (zero resize/flicker!)
    if (!topbarEl.dataset.bbDragWired) {
      topbarEl.dataset.bbDragWired = "1";
      let bbDragging = false;
      let startX = 0, startY = 0;
      let baseBoardLeft = 0, baseBoardTop = 0;
      let basePetX = 0, basePetY = 0;

      topbarEl.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || e.target.closest("button, input, select")) return;
        bbDragging = true;
        startX = e.clientX;
        startY = e.clientY;
        baseBoardLeft = state.blackboard.boardLeft ?? 0;
        baseBoardTop = state.blackboard.boardTop ?? 0;
        basePetX = state.petPos.x;
        basePetY = state.petPos.y;
        try { topbarEl.setPointerCapture(e.pointerId); } catch {}
      });

      topbarEl.addEventListener("pointermove", (e) => {
        if (!bbDragging || !state.blackboard.active) return;
        const activeScale = getActiveScale();
        const { width: petW, height: petH } = getPetDimensions(activeScale);
        const { dockW } = getDockMetrics(activeScale);
        const workW = state.workArea.width || 1920;
        const workH = state.workArea.height || 1032;
        const bbW = state.blackboard.width || 760;
        const bbH = state.blackboard.height || 500;

        const rawDx = e.clientX - startX;
        const rawDy = e.clientY - startY;
        const groupMinX = Math.min(basePetX, baseBoardLeft);
        const groupMaxX = Math.max(basePetX + petW + dockW, baseBoardLeft + bbW);
        const groupMinY = Math.min(basePetY, baseBoardTop - 36);
        const groupMaxY = Math.max(basePetY + petH, baseBoardTop + bbH);
        const dx = Math.max(12 - groupMinX, Math.min((workW - 12) - groupMaxX, rawDx));
        const dy = Math.max(8 - groupMinY, Math.min((workH - 12) - groupMaxY, rawDy));

        state.blackboard.boardLeft = Math.round(baseBoardLeft + dx);
        state.blackboard.boardTop = Math.round(baseBoardTop + dy);
        state.petPos = { x: Math.round(basePetX + dx), y: Math.round(basePetY + dy) };
        syncWindowBounds();
      });

      const endBbDrag = (e) => {
        if (!bbDragging) return;
        bbDragging = false;
        try { topbarEl.releasePointerCapture(e.pointerId); } catch {}
        HostBridge.reportHitRects();
      };
      topbarEl.addEventListener("pointerup", endBbDrag);
      topbarEl.addEventListener("pointercancel", endBbDrag);
    }

    document.getElementById("bb-shrink-btn")?.addEventListener("click", () => exitBlackboardMode(false));
    document.getElementById("bb-min-btn")?.addEventListener("click", () => {
      HostBridge.rpc("setBlackboardWindowState", { action: "minimize" });
    });
    document.getElementById("bb-max-btn")?.addEventListener("click", toggleBlackboardExpand);
    document.getElementById("bb-close-btn")?.addEventListener("click", () => closeFloatingPanels());
  }

  function renderBlackboardQuizStage(stageEl, bq, chapterItems, bookId, allPool, animateWrite = false) {
    clearBlackboardQuizKeyHandler();

    const advanceToNextQuestion = () => {
      if (!state.blackboard.active || state.blackboard.view !== "quiz") return;
      clearBlackboardQuizKeyHandler();
      bq.index++;
      bq.answered = false;
      prepareBlackboardQuestionMeta(bq, bq.index);
      renderBlackboardClassroom(false, false);
    };

    if (bq.index >= bq.questions.length) {
      if (!bq._finishedRecorded) {
        bq._finishedRecorded = true;
        state.stats.quizzesCompleted = (state.stats.quizzesCompleted || 0) + 1;
        saveStats();
        maybeCelebrateDailyGoal();
        maybeAutoCloudSync();
      }
      const acc = bq.initialCount > 0 ? Math.round((bq.correct / bq.initialCount) * 100) : 100;
      const uniqueMissed = [];
      const seenM = new Set();
      (bq.missed || []).forEach((m) => {
        const k = (m.word || "").toLowerCase();
        if (k && !seenM.has(k)) { seenM.add(k); uniqueMissed.push(m); }
      });

      stageEl.innerHTML = `
        <div class="bb-quiz-summary">
          <div class="bb-summary-hero ${animateWrite ? "bb-write-1" : ""}">
            <div class="bb-summary-score">${bq.correct} / ${bq.initialCount}（${acc}%）</div>
            <div class="bb-summary-sub">${acc >= 85 ? "太棒了！这一组已经牢牢刻在脑海里了 ✨" : "完成本组测验！把错题再巩固一遍就彻底过关啦"}</div>
          </div>
          ${uniqueMissed.length ? `
            <div class="bb-missed-list ${animateWrite ? "bb-quiz-opts-fade" : ""}">
              ${uniqueMissed.map((m, idx) => `
                <div class="bb-missed-row">
                  <span><strong>${escapeHtml(m.word)}</strong>${m.shortcut ? ` <kbd class="bb-dir-kbd">${escapeHtml(m.shortcut)}</kbd>` : ""} — ${escapeHtml(m.meaning)}</span>
                  <button type="button" class="bb-page-btn" data-bb-miss-say="${idx}" title="读词">🔊</button>
                </div>
              `).join("")}
            </div>
          ` : ""}
          <div class="bb-summary-actions">
            ${uniqueMissed.length ? `<button type="button" id="bb-retry-missed" class="bb-start-quiz-btn">重练这 ${uniqueMissed.length} 个错题 →</button>` : ""}
            <button type="button" id="bb-finish-back" class="bb-ghost-btn">← 返回本批词单</button>
          </div>
        </div>
      `;

      stageEl.querySelectorAll("[data-bb-miss-say]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const m = uniqueMissed[Number(btn.dataset.bbMissSay)];
          if (m?.word) speakWithButtonFeedback(btn, m.word);
        });
      });
      document.getElementById("bb-retry-missed")?.addEventListener("click", () => {
        startBlackboardQuiz(uniqueMissed, bookId, allPool, true);
      });
      document.getElementById("bb-finish-back")?.addEventListener("click", () => {
        runBlackboardEraserTransition(() => {
          state.blackboard.view = "split";
          state.blackboard.quiz = null;
        }, "z", "board");
      });
      return;
    }

    const cur = bq.questions[bq.index];

    // Rolling prewarm upcoming questions
    if (typeof VoiceEngine.prewarm === "function") {
      const upcoming = bq.questions.slice(bq.index + 1, bq.index + 6).map((x) => x.word).filter(Boolean);
      if (upcoming.length) VoiceEngine.prewarm(upcoming, state.settings.voice);
    }

    // ==================== SPELL-ENGLISH QUESTION (硬核全英文盲写默写) ====================
    if (cur._qType === "spell_en" && cur._spellInfo) {
      const info = cur._spellInfo;
      const showFirstHint = !!bq.firstHintEnabled;

      const inputSlotHtml = info.isKeywordOnly
        ? `
          <div class="bb-spell-input-row">
            ${info.prefix ? `<span class="bb-spell-context">${escapeHtml(info.prefix)}</span>` : ""}
            <input type="text" id="bb-spell-input" class="bb-spell-input bb-spell-input-inline" style="width:${Math.max(130, info.target.length * 16 + 34)}px" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="输入关键词..." />
            ${info.suffix ? `<span class="bb-spell-context">${escapeHtml(info.suffix)}</span>` : ""}
            <button type="button" id="bb-spell-submit" class="bb-start-quiz-btn">提交 ↵</button>
          </div>
        `
        : `
          <div class="bb-spell-input-row">
            <input type="text" id="bb-spell-input" class="bb-spell-input" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="${info.isPhrase ? "独立盲写完整英文短语，按 Enter 提交..." : "独立盲写完整英文单词，按 Enter 提交..."}" />
            <button type="button" id="bb-spell-submit" class="bb-start-quiz-btn">提交 ↵</button>
          </div>
        `;

      const firstHintText = formatFirstLetterHint(info.target);

      stageEl.innerHTML = `
        <div class="bb-quiz-stage bb-crisp-in">
          <div class="bb-quiz-prompt">
            <div class="bb-quiz-prompt-top">
              <div class="bb-spell-meaning">
                ${cur.pos ? `<span class="bb-spell-pos">${escapeHtml(cur.pos)}</span>` : ""}${escapeHtml(cur.meaning)}
              </div>
              <div class="bb-speak-actions">
                <button type="button" id="bb-quiz-say" class="bb-lecture-pill">🔊 读音</button>
              </div>
            </div>
            <div class="bb-spell-meta-row" id="bb-spell-meta-row">
              ${cur.shortcut ? `<kbd class="bb-keycap">${escapeHtml(cur.shortcut)}</kbd>` : ""}
              ${showFirstHint ? `<span class="bb-spell-first-hint" id="bb-spell-first-hint">首字母提示：${escapeHtml(firstHintText)}</span>` : `<span class="bb-spell-first-hint hidden" id="bb-spell-first-hint"></span>`}
            </div>
            ${cur.uiLocation ? `<div class="bb-focus-path">📍 ${escapeHtml(cur.uiLocation)}</div>` : ""}
          </div>

          <div class="bb-spell-box">
            ${inputSlotHtml}
            <div class="bb-spell-kbd-tip">
              <span>${info.isKeywordOnly ? "补全挖空的关键词（忽略大小写与多余空格）" : "看中文释义独立盲写完整英文（忽略大小写与多余空格）"}</span>
              <span>Enter 提交 / 答错可重输 1 次</span>
            </div>
          </div>

          <div id="bb-quiz-feedback" class="bb-quiz-feedback hidden"></div>
        </div>
      `;

      if (state.settings.autoSpeak && cur.word) {
        stopBlackboardSfx();
        VoiceEngine.speak(cur.word, state.settings.voice);
      }

      const inputEl = document.getElementById("bb-spell-input");
      const submitBtn = document.getElementById("bb-spell-submit");
      const firstHintEl = document.getElementById("bb-spell-first-hint");
      const fbEl = document.getElementById("bb-quiz-feedback");

      requestAnimationFrame(() => {
        try { inputEl?.focus(); } catch {}
      });

      document.getElementById("bb-quiz-say")?.addEventListener("click", (e) => {
        if (cur.word) speakWithButtonFeedback(e.currentTarget, cur.word);
        inputEl?.focus();
      });

      const submitSpelling = () => {
        if (bq.answered) {
          advanceToNextQuestion();
          return;
        }
        markUserInteraction();
        recordActiveStudySeconds(25);

        const rawUser = String(inputEl?.value || "").trim();
        const isCorrect = normalizeSpellAnswer(rawUser) === normalizeSpellAnswer(info.target);
        const now = Date.now();
        const prev = getWordProgress(cur.word);

        if (isCorrect) {
          bq.answered = true;
          if (inputEl) {
            inputEl.readOnly = true;
            inputEl.classList.remove("bb-spell-wrong");
            inputEl.classList.add("bb-spell-correct");
          }
          if (submitBtn) submitBtn.disabled = true;

          bq.correct++;
          state.stats.totalQuizCorrect++;
          const nextStreak = (prev?.streak || 0) + 1;
          upsertWordProgress(cur, {
            status: nextStreak >= 3 ? "mastered" : "reviewing",
            streak: nextStreak,
            correctCount: (prev?.correctCount || 0) + 1,
            wrongCount: cur._isRetry || state.quizTrack === "review" ? 0 : Math.max(0, (prev?.wrongCount || 0) - 1),
            nextReviewAt: now + (nextStreak >= 3 ? SRS_SEVEN_DAYS_MS : SRS_ONE_DAY_MS),
            lastReviewedAt: new Date().toISOString()
          });
          const weakMatch = state.weakWords.find((w) => (w.word || "").toLowerCase() === (cur.word || "").toLowerCase());
          if (weakMatch) {
            weakMatch.correctCount = (weakMatch.correctCount || 0) + 1;
            weakMatch.lastReviewedAt = new Date().toISOString();
            if (nextStreak >= 3 || cur._isRetry || state.quizTrack === "review") weakMatch.mastered = true;
            saveWeakWords();
          }
          recordDailyStudyLog([cur], todayStr());
          saveVocabProgress();
          saveStats();
          HaruPet.performAction(nextStreak >= 3 ? "cheer" : "nod");

          if (fbEl) {
            fbEl.classList.remove("hidden");
            fbEl.innerHTML = `
              <span style="color:#6EE7B7;font-weight:700;">✓ ${bq.spellAttempts > 0 ? "重输正确！" : "盲写全对！"}${escapeHtml(cur.word)} — ${escapeHtml(cur.meaning)}</span>
              <button type="button" id="bb-quiz-next-btn" class="bb-start-quiz-btn">下一题 ↵</button>
            `;
            document.getElementById("bb-quiz-next-btn")?.addEventListener("click", advanceToNextQuestion);
          }
          return;
        }

        // First wrong attempt: show red diff + gently reveal first letter + grant 1 retry chance!
        if ((bq.spellAttempts || 0) === 0) {
          bq.spellAttempts = 1;
          const isStrict = state.settings?.correctionStyle === "strict";
          if (firstHintEl) {
            firstHintEl.textContent = `首字母提示：${firstHintText}`;
            firstHintEl.classList.remove("hidden");
          }
          if (inputEl) {
            inputEl.classList.add("bb-spell-wrong");
            inputEl.focus();
            inputEl.select();
          }
          HaruPet.performAction(isStrict ? "strictWarn" : "shake");
          if (fbEl) {
            fbEl.classList.remove("hidden");
            fbEl.innerHTML = `
              <div class="bb-spell-diff-panel">
                <div class="bb-diff-row">
                  <span class="bb-diff-label">${isStrict ? "拼写错误：" : "差一点点："}</span>
                  <span class="bb-diff-letters">${buildSpellingDiffHtml(rawUser, info.target)}</span>
                </div>
                <div class="bb-diff-row" style="color:${isStrict ? "#FDA4AF" : "#FDE68A"};font-size:12.5px;">
                  ${isStrict
                    ? `⚠️ 严格纠错：请立刻核对红字错误位置，已亮出首字母（${escapeHtml(firstHintText)}），再重输 1 次纠正！`
                    : `💡 没关系，已为你亮出首字母提示（${escapeHtml(firstHintText)}），再重输 1 次吧 ✨`}
                </div>
              </div>
            `;
          }
          return;
        }

        // Second wrong attempt: finalize question, reveal full answer & record to weak words
        bq.answered = true;
        if (inputEl) {
          inputEl.readOnly = true;
          inputEl.classList.add("bb-spell-wrong");
        }
        if (submitBtn) submitBtn.disabled = true;

        bq.missed.push(cur);
        state.stats.totalQuizWrong++;
        upsertWordProgress(cur, {
          status: "learning",
          streak: 0,
          wrongCount: (prev?.wrongCount || 0) + 1,
          nextReviewAt: now + SRS_TEN_MIN_MS,
          lastReviewedAt: new Date().toISOString()
        });
        addOrUpdateWeakWord({ ...cur, source: "blackboard_spell" });
        saveVocabProgress();
        saveWeakWords();
        saveStats();
        const isStrict = state.settings?.correctionStyle === "strict";
        HaruPet.performAction(isStrict ? "strictWarn" : "shake");

        if (fbEl) {
          fbEl.classList.remove("hidden");
          fbEl.innerHTML = `
            <div class="bb-spell-diff-panel">
              ${isStrict ? `<div class="bb-diff-row" style="color:#FDA4AF;font-weight:700;font-size:12.5px;">⚠️ 拼写有误，已加入专攻错题本</div>` : `<div class="bb-diff-row" style="color:#FDE68A;font-size:12.5px;">✨ 没关系，记住正确拼写下次一定过关！</div>`}
              <div class="bb-diff-row">
                <span class="bb-diff-label">你的输入：</span>
                <span class="bb-diff-letters">${buildSpellingDiffHtml(rawUser, info.target)}</span>
              </div>
              <div class="bb-diff-row">
                <span class="bb-diff-label">正确拼写：</span>
                <span class="bb-diff-ans">${escapeHtml(info.isKeywordOnly ? `${info.prefix ? info.prefix + " " : ""}${info.target}${info.suffix ? " " + info.suffix : ""}` : info.target)}</span>
              </div>
            </div>
            <button type="button" id="bb-quiz-next-btn" class="bb-start-quiz-btn bb-amber-cta">下一题 ↵</button>
          `;
          document.getElementById("bb-quiz-next-btn")?.addEventListener("click", advanceToNextQuestion);
        }
      };

      submitBtn?.addEventListener("click", submitSpelling);

      window._bbQuizKeyHandler = (ev) => {
        if (!state.blackboard.active || state.blackboard.view !== "quiz") {
          clearBlackboardQuizKeyHandler();
          return;
        }
        if (ev.key === "Enter" && !ev.isComposing) {
          ev.preventDefault();
          submitSpelling();
        }
      };
      document.addEventListener("keydown", window._bbQuizKeyHandler);
      return;
    }

    // ==================== MULTIPLE-CHOICE QUESTION (英译中选择题) ====================
    const letters = ["A", "B", "C", "D"];
    const opts = (bq.options && bq.options.length) ? bq.options : buildBlackboardQuizOptions(cur, bq.allPool);
    bq.options = opts;

    stageEl.innerHTML = `
      <div class="bb-quiz-stage bb-crisp-in">
        <div class="bb-quiz-prompt">
          <div class="bb-quiz-prompt-top">
            <div class="bb-focus-word-row">
              <span class="bb-quiz-word">${escapeHtml(cur.word)}</span>
              ${cur.shortcut ? `<kbd class="bb-keycap">${escapeHtml(cur.shortcut)}</kbd>` : ""}
              ${cur.phonetic ? `<span class="bb-quiz-sub">${escapeHtml(cur.phonetic)}</span>` : ""}
            </div>
            <button type="button" id="bb-quiz-say" class="bb-lecture-pill">🔊 读词</button>
          </div>
          ${cur.uiLocation ? `<div class="bb-focus-path">📍 ${escapeHtml(cur.uiLocation)}</div>` : ""}
          ${cur.example ? `<div class="bb-quiz-sub">例：${escapeHtml(cur.example)}</div>` : ""}
        </div>

        <div class="bb-quiz-grid-2x2" id="bb-quiz-opts">
          ${opts.map((optText, idx) => `
            <button type="button" class="bb-quiz-opt" data-bb-opt="${idx}">
              <span class="bb-opt-letter">${letters[idx] || idx + 1}</span>
              <span>${escapeHtml(optText)}</span>
            </button>
          `).join("")}
        </div>

        <div id="bb-quiz-feedback" class="bb-quiz-feedback hidden"></div>
      </div>
    `;

    if (state.settings.autoSpeak && cur.word) {
      stopBlackboardSfx();
      VoiceEngine.speak(cur.word, state.settings.voice);
    }

    document.getElementById("bb-quiz-say")?.addEventListener("click", (e) => {
      if (cur.word) speakWithButtonFeedback(e.currentTarget, cur.word);
    });

    const optsWrap = document.getElementById("bb-quiz-opts");
    const fbEl = document.getElementById("bb-quiz-feedback");
    const correctAns = String(cur.meaning || "").trim();

    optsWrap?.querySelectorAll("[data-bb-opt]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (bq.answered) return;
        bq.answered = true;
        markUserInteraction();
        recordActiveStudySeconds(20);

        const picked = opts[Number(btn.dataset.bbOpt)];
        const isCorrect = picked === correctAns;
        const now = Date.now();
        const prev = getWordProgress(cur.word);

        optsWrap.querySelectorAll("button").forEach((b, i) => {
          b.disabled = true;
          if (opts[i] === correctAns) b.classList.add("correct");
        });

        if (isCorrect) {
          bq.correct++;
          state.stats.totalQuizCorrect++;
          const nextStreak = (prev?.streak || 0) + 1;
          upsertWordProgress(cur, {
            status: nextStreak >= 3 ? "mastered" : "reviewing",
            streak: nextStreak,
            correctCount: (prev?.correctCount || 0) + 1,
            wrongCount: cur._isRetry || state.quizTrack === "review" ? 0 : Math.max(0, (prev?.wrongCount || 0) - 1),
            nextReviewAt: now + (nextStreak >= 3 ? SRS_SEVEN_DAYS_MS : SRS_ONE_DAY_MS),
            lastReviewedAt: new Date().toISOString()
          });
          const weakMatch = state.weakWords.find((w) => (w.word || "").toLowerCase() === (cur.word || "").toLowerCase());
          if (weakMatch) {
            weakMatch.correctCount = (weakMatch.correctCount || 0) + 1;
            weakMatch.lastReviewedAt = new Date().toISOString();
            if (nextStreak >= 3 || cur._isRetry || state.quizTrack === "review") weakMatch.mastered = true;
            saveWeakWords();
          }
          recordDailyStudyLog([cur], todayStr());
          saveVocabProgress();
          saveStats();
          HaruPet.performAction(nextStreak >= 3 ? "cheer" : "nod");

          if (fbEl) {
            fbEl.classList.remove("hidden");
            fbEl.innerHTML = `<span style="color:#6EE7B7;font-weight:700;">✓ 回答正确！${escapeHtml(cur.word)} — ${escapeHtml(correctAns)}</span>`;
          }
          // Plan B: crisp 300ms highlight then instant smooth advance to next question (zero eraser!)
          setTimeout(advanceToNextQuestion, 300);
        } else {
          btn.classList.add("wrong");
          bq.missed.push(cur);
          state.stats.totalQuizWrong++;
          upsertWordProgress(cur, {
            status: "learning",
            streak: 0,
            wrongCount: (prev?.wrongCount || 0) + 1,
            nextReviewAt: now + SRS_TEN_MIN_MS,
            lastReviewedAt: new Date().toISOString()
          });
          addOrUpdateWeakWord({ ...cur, source: "blackboard_quiz" });
          saveVocabProgress();
          saveWeakWords();
          saveStats();
          const isStrict = state.settings?.correctionStyle === "strict";
          HaruPet.performAction(isStrict ? "strictWarn" : "shake");

          if (fbEl) {
            fbEl.classList.remove("hidden");
            fbEl.innerHTML = `
              <span>${isStrict ? "⚠️ 严格纠错：回答有误，已加入专攻错题本！正确：" : "💡 没关系，记住这个意思："}<strong>${escapeHtml(cur.word)}</strong> — ${escapeHtml(correctAns)}</span>
              <button type="button" id="bb-quiz-next-btn" class="bb-start-quiz-btn bb-amber-cta">下一题 →</button>
            `;
            document.getElementById("bb-quiz-next-btn")?.addEventListener("click", advanceToNextQuestion);
          }
        }
      });
    });
  }

  async function toggleBlackboardLecture(slideItems) {
    if (state.blackboard.lecturing) {
      stopBlackboardLecture();
      return;
    }
    if (!Array.isArray(slideItems) || !slideItems.length) return;
    const mySeq = ++state.blackboard.lectureSeq;
    state.blackboard.lecturing = true;
    const lecBtn = document.getElementById("bb-lecture");
    if (lecBtn) {
      lecBtn.classList.add("lecturing");
      lecBtn.textContent = "⏹ 停止讲解";
    }

    try {
      for (let i = 0; i < slideItems.length; i++) {
        if (state.blackboard.lectureSeq !== mySeq) break;
        const it = slideItems[i];
        document.getElementById("bb-focus-bubble")?.classList.add("bb-card-speaking");
        HaruPet.performAction("lecture");
        await VoiceEngine.speak(it.word, state.settings.voice);
        if (state.blackboard.lectureSeq !== mySeq) break;

        const zhExplain = it.shortcut
          ? `${it.meaning}，快捷键是 ${it.shortcut.replace(/\+/g, " 加 ")}。`
          : `${it.meaning}。`;
        await VoiceEngine.speak(zhExplain, state.settings.voice);
      }
    } finally {
      if (state.blackboard.lectureSeq === mySeq) {
        state.blackboard.lecturing = false;
        document.getElementById("bb-focus-bubble")?.classList.remove("bb-card-speaking");
        const btn = document.getElementById("bb-lecture");
        if (btn) {
          btn.classList.remove("lecturing");
          btn.textContent = "🔊 Haru 开讲";
        }
      }
    }
  }

  function setupQuizPanel() {
    document.getElementById("btn-header-restudy")?.addEventListener("click", triggerRestudyCurrentBatch);
    document.getElementById("btn-quiz-blackboard")?.addEventListener("click", () => {
      if (state.blackboard.active) exitBlackboardMode(false);
      else enterBlackboardMode();
    });

    document.querySelectorAll("[data-quiz-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        stopBlackboardLecture();
        const raw = btn.dataset.quizMode;
        const nextTrack = raw === "review" ? "review" : (raw === "atlas" ? "atlas" : "learn");
        syncQuizModeTabs(nextTrack);
        const curBook = resolveActiveQuizBook();
        if (state.blackboard.active) {
          state.blackboard.pageIndex = 0;
          renderBlackboardClassroom();
          return;
        }
        if (nextTrack === "review") {
          startReviewMode(curBook);
        } else if (nextTrack === "atlas") {
          renderQuizAtlasStage(curBook);
        } else {
          startWordQuiz(false, false, curBook);
        }
      });
    });

    document.getElementById("quiz-book-select")?.addEventListener("change", (e) => {
      stopBlackboardLecture();
      const nextBook = resolveActiveQuizBook(e.target.value);
      state.settings.quizPackId = nextBook;
      syncQuizBookButtons(nextBook);
      HostBridge.rpc("saveSettings", state.settings);
      if (state.blackboard.active) {
        if (["blender", "antigravity", "dev_compiler"].includes(nextBook)) {
          state.blackboard.book = nextBook;
        }
        state.blackboard.section = "";
        state.blackboard.pageIndex = 0;
        renderBlackboardClassroom();
        return;
      }
      if (state.quizTrack === "review") {
        startReviewMode(nextBook);
      } else if (state.quizTrack === "atlas") {
        renderQuizAtlasStage(nextBook);
      } else {
        startWordQuiz(false, false, nextBook);
      }
    });

    const miniEl = document.getElementById("mini-idle-bubble");
    miniEl?.addEventListener("mouseenter", () => {
      state.miniIdleHovered = true;
      if (state.miniIdleTimer) {
        clearTimeout(state.miniIdleTimer);
        state.miniIdleTimer = null;
      }
      miniEl.classList.remove("fading");
    });
    miniEl?.addEventListener("mouseleave", () => {
      state.miniIdleHovered = false;
      scheduleMiniIdleAutoFade();
    });
    document.getElementById("btn-mini-close")?.addEventListener("click", (e) => {
      e.stopPropagation();
      hideMiniIdleBubble(true);
    });
    document.getElementById("btn-mini-snooze")?.addEventListener("click", (e) => {
      e.stopPropagation();
      state.idleSnoozeUntil = Date.now() + 2 * 60 * 60 * 1000;
      hideMiniIdleBubble(true);
      showBubble(
        "Got it! I'll stay quiet for the next 2 hours.",
        "好的！2 小时内不再主动待机冒泡打扰你，明天会自动恢复哦～",
        { badge: "🔕 勿扰 2 小时", speak: false, duration: 3500 }
      );
    });
  }

  function collectDueReviewItems(activeBook, allowEarly = false) {
    const now = Date.now();
    const { map } = buildAllEntriesIndex();
    const vp = state.vocabProgress;
    const due = [];

    if (activeBook === "weak") {
      // Weak words have already been seen/missed by the user
      (state.weakWords || [])
        .filter((w) => !w.mastered && w.word && w.meaning)
        .forEach((w) => {
          const k = w.word.trim().toLowerCase();
          const prog = vp.items[k];
          const base = map.get(k) || {
            id: w.id || "",
            bookId: w.bookId || "weak",
            word: w.word,
            phonetic: w.phonetic || "",
            pos: w.pos || "",
            meaning: w.meaning,
            category: w.category || "",
            shortcut: w.shortcut || "",
            example: w.example || "",
            exampleZh: w.exampleZh || ""
          };
          due.push({
            ...base,
            streak: prog?.streak || 0,
            status: prog?.status || "learning",
            nextReviewAt: prog?.nextReviewAt || 0,
            isWeak: true
          });
        });
      return due;
    }

    Object.values(vp.items || {}).forEach((p) => {
      if (!p || (p.status !== "learning" && p.status !== "reviewing")) return;
      const entry = map.get(p.key);
      if (!entry) return;
      if (activeBook !== "all" && entry.bookId !== activeBook) return;
      const nextAt = Number(p.nextReviewAt) || 0;
      if (allowEarly || nextAt <= now) {
        due.push({
          ...entry,
          streak: p.streak || 0,
          status: p.status,
          nextReviewAt: nextAt,
          isWeak: (p.wrongCount || 0) > 0
        });
      }
    });

    due.sort((a, b) => (a.nextReviewAt || 0) - (b.nextReviewAt || 0));
    return due;
  }

  function collectUnseenDailyItems(activeBook) {
    const { map } = buildAllEntriesIndex();
    const vp = state.vocabProgress;
    const focusSet = new Set(getActiveFocusBooks());
    const list = [];
    for (const k of vp.dailyQueue || []) {
      const entry = map.get(k);
      if (!entry) continue;
      if (activeBook === "all") {
        if (focusSet.size > 0 && !focusSet.has(entry.bookId)) continue;
      } else if (activeBook !== "weak" && entry.bookId !== activeBook) {
        continue;
      }
      const prog = vp.items[k];
      if (!prog || prog.status === "unseen") {
        list.push(entry);
      }
    }
    return list;
  }

  function ensureTodayBatch(bookOverride = null) {
    ensureDailyActivePool(false);
    const activeBook = resolveActiveQuizBook(bookOverride);
    const { batches, batchSize, totalWordsInBook, learnedOrMasteredCount } = getDailyBatchesForBook(activeBook, true);
    updateDailyProgressBadges();
    return { activeBook, batches, batchSize, totalWordsInBook, learnedOrMasteredCount };
  }

  function getDailyBatchesForBook(activeBook, ensureFirstBatch = true) {
    const normActive = normalizeBookId(activeBook);
    const batchSize = getDailyBatchSize();
    const { map, byBook } = buildAllEntriesIndex(true);
    const vp = state.vocabProgress || normalizeVocabProgress(null);
    state.vocabProgress = vp;

    const collectBookQueue = () => {
      const seen = new Set();
      const items = [];
      for (const k of vp.dailyQueue || []) {
        if (seen.has(k)) continue;
        const entry = map.get(k);
        if (!entry || normalizeBookId(entry.bookId) !== normActive) continue;
        seen.add(k);
        items.push(entry);
      }
      return items;
    };

    let items = collectBookQueue();
    if (ensureFirstBatch && items.length < batchSize) {
      unlockExtraDailyWords(batchSize - items.length, normActive);
      items = collectBookQueue();
    }

    // Strict guard: never return empty batches if the book still has unseen/available words!
    const bookEntries = byBook[normActive] || [];
    const totalWordsInBook = bookEntries.length;
    const learnedOrMasteredCount = bookEntries.reduce((n, e) => {
      const p = getWordProgress(e.word);
      return n + (p && p.status !== "unseen" ? 1 : 0);
    }, 0);

    if (ensureFirstBatch && items.length === 0 && totalWordsInBook > 0 && learnedOrMasteredCount < totalWordsInBook) {
      const unseenFallback = bookEntries.filter((e) => {
        const p = getWordProgress(e.word);
        return !p || p.status === "unseen";
      }).slice(0, batchSize);
      const today = todayStr();
      unseenFallback.forEach((e) => {
        const k = e.word.toLowerCase();
        if (!vp.dailyQueue.includes(k)) vp.dailyQueue.push(k);
        upsertWordProgress(e, { status: "unseen", unlockedDate: today });
      });
      if (unseenFallback.length > 0) saveVocabProgress();
      items = unseenFallback;
    }

    const batches = [];
    for (let i = 0; i < items.length; i += batchSize) {
      batches.push(items.slice(i, i + batchSize));
    }
    return { batches, batchSize, totalWordsInBook, learnedOrMasteredCount };
  }

  const reviewUiState = {
    subMode: "mistakes", // "mistakes" | "calendar"
    selectedDate: "",
    calOpen: false,
    calYear: 0,
    calMonth: 0, // 0-11
    maskZh: false
  };

  function collectMistakeItems() {
    const { map } = buildAllEntriesIndex(true);
    const vp = state.vocabProgress || normalizeVocabProgress(null);
    const out = [];
    const seen = new Set();

    // 1. Unmastered weakWords
    (state.weakWords || [])
      .filter((w) => !w.mastered && w.word && w.meaning)
      .forEach((w) => {
        const k = w.word.trim().toLowerCase();
        if (seen.has(k)) return;
        seen.add(k);
        const base = map.get(k);
        const prog = vp.items?.[k];
        out.push({
          ...(base || {
            id: w.id || "",
            bookId: normalizeBookId(w.bookId || "toefl"),
            word: w.word.trim(),
            phonetic: w.phonetic || "",
            pos: w.pos || "",
            meaning: w.meaning,
            category: w.category || "",
            uiLocation: w.uiLocation || "",
            shortcut: w.shortcut || "",
            example: w.example || "",
            exampleZh: w.exampleZh || ""
          }),
          wrongCount: Math.max(1, Number(w.wrongCount) || 0, Number(prog?.wrongCount) || 0),
          streak: prog?.streak || 0,
          status: prog?.status || "learning",
          isWeak: true
        });
      });

    // 2. Any vocabProgress items with wrongCount > 0 and not yet mastered
    Object.values(vp.items || {}).forEach((p) => {
      if (!p || !p.key || (p.wrongCount || 0) <= 0 || p.status === "mastered") return;
      const k = p.key.toLowerCase();
      if (seen.has(k)) return;
      const entry = map.get(k);
      if (!entry) return;
      seen.add(k);
      out.push({
        ...entry,
        wrongCount: p.wrongCount || 1,
        streak: p.streak || 0,
        status: p.status || "learning",
        isWeak: true
      });
    });

    out.sort((a, b) => (b.wrongCount || 0) - (a.wrongCount || 0));
    return out;
  }

  function getStudiedDateEntries() {
    const { map } = buildAllEntriesIndex(true);
    const vp = state.vocabProgress || normalizeVocabProgress(null);
    const logs = vp.dailyStudyLogs || {};
    const today = todayStr();
    const list = [];

    Object.entries(logs).forEach(([dateKey, keys]) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || !Array.isArray(keys)) return;
      const words = [];
      const seen = new Set();
      keys.forEach((rawK) => {
        const k = String(rawK || "").trim().toLowerCase();
        if (!k || seen.has(k)) return;
        const entry = map.get(k);
        if (!entry) return;
        seen.add(k);
        words.push(entry);
      });
      if (words.length === 0) return;

      const diff = daysBetween(dateKey, today);
      const mmdd = `${Number(dateKey.slice(5, 7))}/${Number(dateKey.slice(8, 10))}`;
      const label = diff === 0 ? `${mmdd} 今天` : diff === 1 ? `${mmdd} 昨天` : mmdd;
      const isDueReview = diff === 1 || diff === 3 || diff === 7;
      list.push({ dateKey, label, diff, isDueReview, words });
    });

    list.sort((a, b) => b.dateKey.localeCompare(a.dateKey));
    return list;
  }

  function buildReviewWordRowsHtml(words, opts = {}) {
    const showMistakeBadge = !!opts.showMistakeBadge;
    return words.map((item, idx) => {
      const isSoftwareBook = item.bookId === "blender" || item.bookId === "antigravity" || (item.bookId === "dev_compiler" && !!item.shortcut);
      const badgeHtml = item.shortcut
        ? `<kbd class="word-kbd" title="快捷键 / 命令">${escapeHtml(item.shortcut)}</kbd>`
        : (!isSoftwareBook && item.phonetic ? `<span class="wordlist-phonetic">${escapeHtml(item.phonetic)}</span>` : "");
      const bookShort = item.bookId === "toefl" ? "托福"
        : item.bookId === "blender" ? "Blender"
        : item.bookId === "antigravity" ? "AGY"
        : item.bookId === "dev_compiler" ? "编程" : "";
      const bookTag = bookShort ? `<span class="wl-mini-tag">${bookShort}</span>` : "";
      const errTag = showMistakeBadge && item.wrongCount
        ? `<span class="wl-mini-tag mistake">错${item.wrongCount}次</span>` : "";
      return `
        <div class="wordlist-item" data-wl-idx="${idx}">
          <div class="wordlist-main">
            <div class="wordlist-top">
              <span class="wordlist-word" data-wl-word="${idx}" title="点击朗读发音">${escapeHtml(item.word)}</span>
              ${badgeHtml}
              ${bookTag}
              ${errTag}
            </div>
            <div class="wordlist-zh-box" data-wl-zh="${idx}" title="点击切换显示中文释义">
              <div class="wordlist-zh">${escapeHtml(item.meaning || "")}</div>
            </div>
          </div>
          <button type="button" class="wordlist-say-btn" data-wl-say="${idx}" title="朗读发音">${SPEAKER_SVG}</button>
        </div>
      `;
    }).join("");
  }

  function wireReviewWordListInteractions(body, words, maskStateHolder) {
    body.querySelectorAll(".wordlist-zh-box").forEach((box) => {
      box.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!maskStateHolder.maskZh) return;
        const row = box.closest(".wordlist-item");
        if (row) row.classList.toggle("revealed");
      });
    });
    body.querySelectorAll(".wordlist-word").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        const item = words[Number(el.dataset.wlWord)];
        if (item) VoiceEngine.speak(item.word, state.settings.voice);
      });
    });
    body.querySelectorAll(".wordlist-say-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const item = words[Number(btn.dataset.wlSay)];
        if (item) VoiceEngine.speak(item.word, state.settings.voice);
      });
    });
    document.getElementById("btn-toggle-mask-zh")?.addEventListener("click", () => {
      maskStateHolder.maskZh = !maskStateHolder.maskZh;
      const shell = document.getElementById("wordlist-shell");
      const btn = document.getElementById("btn-toggle-mask-zh");
      if (shell) shell.classList.toggle("mask-zh", maskStateHolder.maskZh);
      if (btn) {
        btn.classList.toggle("active", maskStateHolder.maskZh);
        btn.textContent = maskStateHolder.maskZh ? "👁 显示中文" : "🙈 遮住中文自测";
      }
      if (!maskStateHolder.maskZh) {
        body.querySelectorAll(".wordlist-item.revealed").forEach((el) => el.classList.remove("revealed"));
      }
    });
  }

  function buildMonthCalendarHtml(year, monthIdx, studiedMap, selectedDate) {
    const firstDow = new Date(year, monthIdx, 1).getDay(); // 0=Sun..6=Sat
    const daysInMonth = new Date(year, monthIdx + 1, 0).getDate();
    const cells = [];
    for (let i = 0; i < firstDow; i++) {
      cells.push(`<span class="cal-day-cell"></span>`);
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const dk = `${year}-${String(monthIdx + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      const info = studiedMap.get(dk);
      if (info) {
        const cls = [
          "cal-day-cell studied",
          info.isDueReview ? "due-review" : "",
          dk === selectedDate ? "selected" : ""
        ].filter(Boolean).join(" ");
        const tip = info.isDueReview
          ? `${dk} · 学过 ${info.words.length} 词（到期建议复习）`
          : `${dk} · 学过 ${info.words.length} 词`;
        cells.push(`<button type="button" class="${cls}" data-cal-day="${dk}" title="${tip}">${d}</button>`);
      } else {
        cells.push(`<button type="button" class="cal-day-cell" disabled>${d}</button>`);
      }
    }
    return `
      <div class="cal-month-head">
        <button type="button" id="btn-cal-prev-m" class="cal-month-nav" title="上个月">‹</button>
        <span class="cal-month-title">${year}年 ${monthIdx + 1}月</span>
        <button type="button" id="btn-cal-next-m" class="cal-month-nav" title="下个月">›</button>
      </div>
      <div class="cal-weekdays"><span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span></div>
      <div class="cal-days-grid">${cells.join("")}</div>
    `;
  }

  function renderReviewHub(activeBook) {
    if (state.blackboard?.active) {
      syncQuizModeTabs("review");
      renderBlackboardClassroom(false, false);
      return;
    }
    const body = document.getElementById("quiz-body");
    const prog = document.getElementById("quiz-progress-text");
    const titleEl = document.getElementById("quiz-card-title");
    if (!body) return;

    const mistakes = collectMistakeItems();
    const studiedDays = getStudiedDateEntries();
    const studiedMap = new Map(studiedDays.map((d) => [d.dateKey, d]));

    const sub = reviewUiState.subMode === "calendar" ? "calendar" : "mistakes";
    if (titleEl) titleEl.textContent = sub === "mistakes" ? "专攻复习 · 错题本" : "专攻复习 · 按日历复习";
    setHeaderRestudyVisible(false);

    const subTabsHtml = `
      <div class="review-sub-tabs" role="tablist" aria-label="专攻复习子模式">
        <button type="button" class="review-sub-btn${sub === "mistakes" ? " active" : ""}" data-review-sub="mistakes" role="tab">
          错题本 <span class="review-sub-count">${mistakes.length}</span>
        </button>
        <button type="button" class="review-sub-btn${sub === "calendar" ? " active" : ""}" data-review-sub="calendar" role="tab">
          按日历复习 <span class="review-sub-count">${studiedDays.length}天</span>
        </button>
      </div>
    `;

    let innerHtml = "";
    let previewWords = [];
    let isMistakeDrill = false;

    if (sub === "mistakes") {
      if (prog) prog.textContent = mistakes.length > 0 ? `共 ${mistakes.length} 个错题 · 先速览再重练` : "暂无错题记录";
      if (mistakes.length === 0) {
        innerHtml = `
          <div class="quiz-caughtup-box">
            <div class="quiz-caughtup-title">✨ 错题本已清空</div>
            <div class="quiz-caughtup-sub">目前没有答错过的词条，可去「今日词单」学新词或「按日历复习」回看已学记录！</div>
            <div class="toolbar-row" style="justify-content:center;gap:8px;flex-wrap:wrap;">
              <button type="button" id="btn-go-learn" class="primary-btn">去今日词单</button>
              ${studiedDays.length > 0 ? `<button type="button" id="btn-switch-to-cal" class="secondary-btn">按日历复习</button>` : ""}
            </div>
          </div>
        `;
      } else {
        previewWords = mistakes;
        isMistakeDrill = true;
        if (typeof VoiceEngine.prewarm === "function") {
          VoiceEngine.prewarm(previewWords.slice(0, 12).map((x) => x.word), state.settings.voice);
        }
        innerHtml = `
          <div class="wordlist-toolbar">
            <span class="wl-batch-label">历史错题 · 共 ${previewWords.length} 词</span>
            <button type="button" id="btn-toggle-mask-zh" class="wl-mask-toggle${reviewUiState.maskZh ? " active" : ""}" title="遮住中文释义自测，仅点击中文区域时切换显示">
              ${reviewUiState.maskZh ? "👁 显示中文" : "🙈 遮住中文自测"}
            </button>
          </div>
          <div class="wordlist-scroll">${buildReviewWordRowsHtml(previewWords, { showMistakeBadge: true })}</div>
          <div class="wordlist-footer">
            <button type="button" id="btn-start-review-quiz" class="primary-btn">过完了，重练这 ${previewWords.length} 个错题</button>
          </div>
        `;
      }
    } else {
      // Calendar sub-mode
      if (studiedDays.length === 0) {
        if (prog) prog.textContent = "暂无已学日期记录";
        innerHtml = `
          <div class="quiz-caughtup-box">
            <div class="quiz-caughtup-title">📅 暂无打卡学习记录</div>
            <div class="quiz-caughtup-sub">先去「今日词单」学完第一批单词，这里就会按北京时间自动记录你的学习轨迹！</div>
            <div class="toolbar-row" style="justify-content:center;gap:8px;">
              <button type="button" id="btn-go-learn" class="primary-btn">去今日词单</button>
            </div>
          </div>
        `;
      } else {
        if (!reviewUiState.selectedDate || !studiedMap.has(reviewUiState.selectedDate)) {
          reviewUiState.selectedDate = studiedDays[0].dateKey;
        }
        const curDay = studiedMap.get(reviewUiState.selectedDate) || studiedDays[0];
        if (!reviewUiState.calYear) {
          reviewUiState.calYear = Number(curDay.dateKey.slice(0, 4));
          reviewUiState.calMonth = Number(curDay.dateKey.slice(5, 7)) - 1;
        }
        previewWords = curDay.words;
        if (prog) prog.textContent = `${curDay.dateKey} · 共 ${previewWords.length} 词${curDay.isDueReview ? " · 到期建议复习" : ""}`;
        if (typeof VoiceEngine.prewarm === "function") {
          VoiceEngine.prewarm(previewWords.slice(0, 12).map((x) => x.word), state.settings.voice);
        }

        const datePillsHtml = studiedDays.map((d) => `
          <button type="button" class="cal-date-pill${d.dateKey === curDay.dateKey ? " active" : ""}" data-cal-pill="${d.dateKey}" title="${d.isDueReview ? `${d.dateKey}（到期建议复习）` : d.dateKey}">
            <span>${escapeHtml(d.label)}</span>
            ${d.isDueReview ? `<span class="cal-due-dot" title="到期建议复习"></span>` : ""}
          </button>
        `).join("");

        innerHtml = `
          <div class="cal-strip-row">
            <div class="cal-pills-scroll">${datePillsHtml}</div>
            <button type="button" id="btn-toggle-cal-grid" class="cal-toggle-btn${reviewUiState.calOpen ? " active" : ""}">📅 月历</button>
          </div>
          <div id="review-cal-panel" class="cal-month-panel${reviewUiState.calOpen ? "" : " hidden"}">
            ${buildMonthCalendarHtml(reviewUiState.calYear, reviewUiState.calMonth, studiedMap, curDay.dateKey)}
          </div>
          <div class="wordlist-toolbar">
            <span class="wl-batch-label">${curDay.dateKey} · ${previewWords.length} 词</span>
            <button type="button" id="btn-toggle-mask-zh" class="wl-mask-toggle${reviewUiState.maskZh ? " active" : ""}" title="遮住中文释义自测，仅点击中文区域时切换显示">
              ${reviewUiState.maskZh ? "👁 显示中文" : "🙈 遮住中文自测"}
            </button>
          </div>
          <div class="wordlist-scroll">${buildReviewWordRowsHtml(previewWords, { showMistakeBadge: false })}</div>
          <div class="wordlist-footer">
            <button type="button" id="btn-start-review-quiz" class="primary-btn">复习这一天的 ${previewWords.length} 个单词</button>
          </div>
        `;
      }
    }

    body.innerHTML = `
      <div id="wordlist-shell" class="wordlist-shell${reviewUiState.maskZh ? " mask-zh" : ""}">
        ${subTabsHtml}
        ${innerHtml}
      </div>
    `;
    body.scrollTop = 0;

    // Wire sub-mode tabs
    body.querySelectorAll("[data-review-sub]").forEach((btn) => {
      btn.addEventListener("click", () => {
        reviewUiState.subMode = btn.dataset.reviewSub === "calendar" ? "calendar" : "mistakes";
        renderReviewHub(activeBook);
      });
    });

    document.getElementById("btn-go-learn")?.addEventListener("click", () => startWordQuiz(false, false, activeBook));
    document.getElementById("btn-switch-to-cal")?.addEventListener("click", () => {
      reviewUiState.subMode = "calendar";
      renderReviewHub(activeBook);
    });

    // Wire calendar strip pills, month toggle, month navigation & day cells
    body.querySelectorAll("[data-cal-pill]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const dk = btn.dataset.calPill;
        if (!dk) return;
        reviewUiState.selectedDate = dk;
        reviewUiState.calYear = Number(dk.slice(0, 4));
        reviewUiState.calMonth = Number(dk.slice(5, 7)) - 1;
        renderReviewHub(activeBook);
      });
    });

    document.getElementById("btn-toggle-cal-grid")?.addEventListener("click", () => {
      reviewUiState.calOpen = !reviewUiState.calOpen;
      renderReviewHub(activeBook);
    });

    document.getElementById("btn-cal-prev-m")?.addEventListener("click", () => {
      if (reviewUiState.calMonth === 0) {
        reviewUiState.calYear--;
        reviewUiState.calMonth = 11;
      } else {
        reviewUiState.calMonth--;
      }
      renderReviewHub(activeBook);
    });

    document.getElementById("btn-cal-next-m")?.addEventListener("click", () => {
      if (reviewUiState.calMonth === 11) {
        reviewUiState.calYear++;
        reviewUiState.calMonth = 0;
      } else {
        reviewUiState.calMonth++;
      }
      renderReviewHub(activeBook);
    });

    body.querySelectorAll("[data-cal-day]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const dk = btn.dataset.calDay;
        if (!dk || !studiedMap.has(dk)) return;
        reviewUiState.selectedDate = dk;
        reviewUiState.calOpen = false;
        renderReviewHub(activeBook);
      });
    });

    if (previewWords.length > 0) {
      wireReviewWordListInteractions(body, previewWords, reviewUiState);
      document.getElementById("btn-start-review-quiz")?.addEventListener("click", () => {
        markUserInteraction();
        recordStudyStreakOnly();
        const { byBook } = buildAllEntriesIndex(true);
        launchQuizSession(previewWords, activeBook, byBook.all, {
          isAntiForget: true,
          isDedicatedReview: true,
          isMistakeDrill
        });
      });
    }

    HostBridge.reportHitRects();
  }

  function startReviewMode(bookOverride = null, _allowEarly = false, subModeOverride = null) {
    hideMiniIdleBubble(true);
    ensureDailyActivePool(false);
    applyEnabledBooksVisibility();
    const activeBook = syncQuizBookButtons(bookOverride);
    syncQuizModeTabs("review");
    if (state.blackboard?.active) {
      if (subModeOverride === "mistakes" || subModeOverride === "calendar") {
        state.blackboard.reviewSub = subModeOverride;
      }
      state.blackboard.view = "split";
      state.blackboard.quiz = null;
      state.blackboard.pageIndex = 0;
      document.getElementById("quiz-panel")?.classList.add("blackboard-mode");
      renderBlackboardClassroom(false, false);
      return;
    }

    if (subModeOverride === "mistakes" || subModeOverride === "calendar") {
      reviewUiState.subMode = subModeOverride;
    } else if (collectMistakeItems().length === 0 && getStudiedDateEntries().length > 0) {
      reviewUiState.subMode = "calendar";
    } else {
      reviewUiState.subMode = "mistakes";
    }

    closeModals();
    toggleFloatingPanel("quiz", true);
    state.quiz = {
      mode: "review_preview",
      bookId: activeBook,
      isReviewPreview: true
    };
    HaruPet.performAction("friendly");
    renderReviewHub(activeBook);
  }

  function startWordQuiz(weakOnly = false, isProactiveIdle = false, bookOverride = null, options = {}) {
    if (isProactiveIdle) {
      triggerIdleMiniBubble();
      return;
    }
    hideMiniIdleBubble(true);
    applyEnabledBooksVisibility();

    const activeBook = syncQuizBookButtons(bookOverride);
    if (state.blackboard?.active) {
      // Never revert to legacy white-card list while Blackboard mode is active!
      if (weakOnly) {
        syncQuizModeTabs("review");
        state.blackboard.reviewSub = "mistakes";
      } else {
        syncQuizModeTabs("learn");
      }
      state.blackboard.view = "split";
      state.blackboard.quiz = null;
      state.blackboard.pageIndex = 0;
      document.getElementById("quiz-panel")?.classList.add("blackboard-mode");
      renderBlackboardClassroom(false, false);
      return;
    }
    if (weakOnly) {
      startReviewMode(activeBook, true);
      return;
    }

    syncQuizModeTabs("learn");

    // If knowledge packs haven't finished loading yet, show a loading state and fetch them asynchronously
    if (!state.knowledgePacks || state.knowledgePacks.length === 0) {
      closeModals();
      toggleFloatingPanel("quiz", true);
      setHeaderRestudyVisible(false);
      const body = document.getElementById("quiz-body");
      const titleEl = document.getElementById("quiz-card-title");
      const prog = document.getElementById("quiz-progress-text");
      if (titleEl) titleEl.textContent = "今日词单";
      if (prog) prog.textContent = `${getBookDisplayName(activeBook)} · 正在加载词库...`;
      if (body) {
        body.innerHTML = `<div class="quiz-caughtup-box"><div class="quiz-caughtup-title">⏳ 正在加载词库...</div><div class="quiz-caughtup-sub">请稍候，马上为你生成第 1 批词单</div></div>`;
      }
      HostBridge.rpc("getInitialState").then((init) => {
        if (init?.knowledgePacks?.length) {
          state.knowledgePacks = init.knowledgePacks;
          if (init.vocabProgress) state.vocabProgress = normalizeVocabProgress(init.vocabProgress);
          startWordQuiz(false, false, activeBook, options);
        }
      });
      return;
    }

    const { batches, totalWordsInBook, learnedOrMasteredCount } = ensureTodayBatch(activeBook);
    const unseenCount = Math.max(0, totalWordsInBook - learnedOrMasteredCount);
    const firstBatchLen = batches[0]?.length || 0;
    HostBridge.log(
      `[Quiz] selectedBook=${activeBook} totalInBook=${totalWordsInBook} unseenCount=${unseenCount} learnedCount=${learnedOrMasteredCount} todayBatch=${firstBatchLen} enabledBooks=${JSON.stringify(getEnabledBooks())}`
    );

    if (!batches.length) {
      closeModals();
      toggleFloatingPanel("quiz", true);
      if (totalWordsInBook > 0 && unseenCount === 0 && learnedOrMasteredCount > 0) {
        renderCaughtUpCard(activeBook);
      } else {
        // Fallback: never show fake completion when totalWordsInBook === 0 or learnedOrMasteredCount === 0
        const body = document.getElementById("quiz-body");
        if (body) {
          body.innerHTML = `<div class="quiz-caughtup-box"><div class="quiz-caughtup-title">📚 词库初始化中</div><div class="quiz-caughtup-sub">未能读取到「${escapeHtml(getBookDisplayName(activeBook))}」词条，请点击重试。</div><div class="toolbar-row" style="justify-content:center;margin-top:8px;"><button type="button" id="btn-retry-load-book" class="primary-btn">重新加载词单</button></div></div>`;
          document.getElementById("btn-retry-load-book")?.addEventListener("click", async () => {
            const init = await HostBridge.rpc("getInitialState");
            if (init?.knowledgePacks) state.knowledgePacks = init.knowledgePacks;
            startWordQuiz(false, false, activeBook);
          });
        }
      }
      return;
    }

    // Default to requested batchIndex, or the first batch with unseen words, or the latest batch
    let batchIndex = typeof options.batchIndex === "number" ? options.batchIndex : -1;
    if (batchIndex < 0 || batchIndex >= batches.length) {
      batchIndex = batches.findIndex((b) =>
        b.some((w) => {
          const p = getWordProgress(w.word);
          return !p || p.status === "unseen";
        })
      );
      if (batchIndex < 0) batchIndex = batches.length - 1;
    }

    const words = batches[batchIndex] || batches[0];
    if (typeof VoiceEngine.prewarm === "function") {
      VoiceEngine.prewarm(words.map((x) => x.word), state.settings.voice);
    }

    closeModals();
    toggleFloatingPanel("quiz", true);
    state.quiz = {
      mode: "wordlist",
      bookId: activeBook,
      batches,
      batchIndex,
      words,
      maskZh: false,
      isReviewPreview: false,
      isConsolidatePrev: false,
      previewTitle: "今日词单"
    };
    HaruPet.performAction("friendly");
    renderWordListStage();
  }

  function launchQuizSession(questions, activeBook, allPool, opts = {}) {
    const isAntiForget = typeof opts === "boolean" ? opts : !!opts.isAntiForget;
    const isWarmup = typeof opts === "object" ? !!opts.isWarmup : false;
    const isDedicatedReview = typeof opts === "object" ? !!opts.isDedicatedReview : false;
    const isConsolidatePrev = typeof opts === "object" ? !!opts.isConsolidatePrev : false;
    const isMistakeDrill = typeof opts === "object" ? !!opts.isMistakeDrill : false;
    const batchIndex = typeof opts === "object" && typeof opts.batchIndex === "number" ? opts.batchIndex : 0;
    if (typeof VoiceEngine.prewarm === "function") {
      VoiceEngine.prewarm(questions.map((x) => x.word), state.settings.voice);
    }
    closeModals();
    toggleFloatingPanel("quiz", true);
    state.quiz = {
      mode: "quiz",
      isAntiForget,
      isWarmup,
      isDedicatedReview,
      isConsolidatePrev,
      isMistakeDrill,
      batchIndex,
      bookId: activeBook,
      questions: questions.map((x) => ({ ...x, _isRetry: false })),
      initialCount: questions.length,
      allPool,
      index: 0,
      correct: 0,
      missed: [],
      answered: false
    };
    HaruPet.performAction("excited");
    renderQuizQuestion();
  }

  function renderWordListStage() {
    if (state.blackboard?.active) {
      renderBlackboardClassroom(false, false);
      return;
    }
    const q = state.quiz;
    const body = document.getElementById("quiz-body");
    const prog = document.getElementById("quiz-progress-text");
    const titleEl = document.getElementById("quiz-card-title");
    if (!q || !q.words?.length) {
      const book = resolveActiveQuizBook();
      const { batches, totalWordsInBook, learnedOrMasteredCount } = ensureTodayBatch(book);
      if (batches.length > 0) {
        state.quiz = {
          mode: "wordlist",
          bookId: book,
          batches,
          batchIndex: 0,
          words: batches[0],
          maskZh: false,
          isReviewPreview: false,
          isConsolidatePrev: false,
          previewTitle: "今日词单"
        };
        renderWordListStage();
        return;
      }
      if (totalWordsInBook > 0 && learnedOrMasteredCount >= totalWordsInBook) {
        renderCaughtUpCard(book);
      }
      return;
    }

    const stAll = getDailyProgressStats("all");
    const isReview = !!q.isReviewPreview;
    const totalBatches = q.batches?.length || 1;
    const curBatchIdx = q.batchIndex || 0;

    if (titleEl) titleEl.textContent = q.previewTitle || (isReview ? "专攻复习 · 考前速览" : "今日词单");
    setHeaderRestudyVisible(false);
    if (prog) {
      prog.textContent = isReview
        ? `待复习 ${q.words.length} 词 · 先过一遍再开考`
        : `今日已完成 ${stAll.taughtToday} / ${stAll.goal} 词 · 第 ${curBatchIdx + 1} 批`;
    }

    const rowsHtml = q.words.map((item, idx) => {
      const isSoftwareBook = item.bookId === "blender" || item.bookId === "antigravity" || (item.bookId === "dev_compiler" && !!item.shortcut);
      const badgeHtml = item.shortcut
        ? `<kbd class="word-kbd" title="快捷键 / 命令">${escapeHtml(item.shortcut)}</kbd>`
        : (!isSoftwareBook && item.phonetic ? `<span class="wordlist-phonetic">${escapeHtml(item.phonetic)}</span>` : "");
      return `
        <div class="wordlist-item" data-wl-idx="${idx}">
          <div class="wordlist-main">
            <div class="wordlist-top">
              <span class="wordlist-word" data-wl-word="${idx}" title="点击朗读发音">${escapeHtml(item.word)}</span>
              ${badgeHtml}
            </div>
            <div class="wordlist-zh-box" data-wl-zh="${idx}" title="点击切换显示中文释义">
              <div class="wordlist-zh">${escapeHtml(item.meaning || "")}</div>
            </div>
          </div>
          <button type="button" class="wordlist-say-btn" data-wl-say="${idx}" title="朗读发音">${SPEAKER_SVG}</button>
        </div>
      `;
    }).join("");

    const toolbarLeftHtml = isReview
      ? `<span class="wl-batch-label">考前速览 · 共 ${q.words.length} 词</span>`
      : `
        <div class="wordlist-batch-nav">
          <button type="button" id="btn-batch-prev" class="wl-nav-btn" ${curBatchIdx <= 0 ? "disabled" : ""}>← 上一批</button>
          <span class="wl-batch-label">第 ${curBatchIdx + 1}/${totalBatches} 批</span>
          <button type="button" id="btn-batch-next" class="wl-nav-btn" ${curBatchIdx >= totalBatches - 1 ? "disabled" : ""}>下一批 →</button>
        </div>
      `;

    const primaryCtaLabel = q.isConsolidatePrev
      ? `过完了，开始巩固抽查 (${q.words.length}题)`
      : isReview
      ? `过完了，开始抽查 (${q.words.length}题)`
      : `立刻开考 (${q.words.length}题)`;

    body.innerHTML = `
      <div id="wordlist-shell" class="wordlist-shell${q.maskZh ? " mask-zh" : ""}">
        <div class="wordlist-toolbar">
          ${toolbarLeftHtml}
          <button type="button" id="btn-toggle-mask-zh" class="wl-mask-toggle${q.maskZh ? " active" : ""}" title="遮住中文释义自测，仅点击中文区域时切换显示">
            ${q.maskZh ? "👁 显示中文" : "🙈 遮住中文自测"}
          </button>
        </div>
        ${isReview ? `<div class="review-preview-hint">先快速扫一遍旧词记忆（可点右上角「遮住中文自测」），准备好后点击下方开考！</div>` : ""}
        <div class="wordlist-scroll">${rowsHtml}</div>
        <div class="wordlist-footer">
          <button type="button" id="btn-start-batch-quiz" class="primary-btn">${primaryCtaLabel}</button>
        </div>
      </div>
    `;
    body.scrollTop = 0;
    animateQuizBodyTransition();

    // Wire click on Chinese meaning area ONLY to toggle reveal (never reveal on hover/scroll or speaker click!)
    body.querySelectorAll(".wordlist-zh-box").forEach((box) => {
      box.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!q.maskZh) return;
        const row = box.closest(".wordlist-item");
        if (row) row.classList.toggle("revealed");
      });
    });
    body.querySelectorAll(".wordlist-word").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        const idx = Number(el.dataset.wlWord);
        const item = q.words[idx];
        if (item) VoiceEngine.speak(item.word, state.settings.voice);
      });
    });
    body.querySelectorAll(".wordlist-say-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const idx = Number(btn.dataset.wlSay);
        const item = q.words[idx];
        if (item) VoiceEngine.speak(item.word, state.settings.voice);
      });
    });

    // Wire "遮住中文自测" toggle
    document.getElementById("btn-toggle-mask-zh")?.addEventListener("click", () => {
      q.maskZh = !q.maskZh;
      const shell = document.getElementById("wordlist-shell");
      const btn = document.getElementById("btn-toggle-mask-zh");
      if (shell) shell.classList.toggle("mask-zh", q.maskZh);
      if (btn) {
        btn.classList.toggle("active", q.maskZh);
        btn.textContent = q.maskZh ? "👁 显示中文" : "🙈 遮住中文自测";
      }
      if (!q.maskZh) {
        body.querySelectorAll(".wordlist-item.revealed").forEach((el) => el.classList.remove("revealed"));
      }
    });

    // Wire batch prev / next navigation
    document.getElementById("btn-batch-prev")?.addEventListener("click", () => {
      if (q.batchIndex > 0) {
        q.batchIndex--;
        q.words = q.batches[q.batchIndex];
        renderWordListStage();
      }
    });
    document.getElementById("btn-batch-next")?.addEventListener("click", () => {
      if (q.batchIndex < q.batches.length - 1) {
        q.batchIndex++;
        q.words = q.batches[q.batchIndex];
        renderWordListStage();
      }
    });

    // Wire primary CTA -> launch 2x2 quiz!
    document.getElementById("btn-start-batch-quiz")?.addEventListener("click", () => {
      markUserInteraction();
      recordStudyStreakOnly();
      const nowIso = new Date().toISOString();
      const quizItems = q.words.map((item) => {
        const prev = getWordProgress(item.word);
        const keepStreak = isReview ? (prev?.streak || 0) : (prev && prev.status !== "unseen" ? (prev.streak || 0) : 0);
        const keepStatus = prev && prev.status !== "unseen" ? prev.status : "learning";
        upsertWordProgress(item, {
          status: keepStatus,
          seenCount: (prev?.seenCount || 0) + 1,
          streak: keepStreak,
          nextReviewAt: prev?.nextReviewAt || Date.now(),
          lastReviewedAt: nowIso
        });
        return { ...item, streak: keepStreak, status: keepStatus };
      });
      recordDailyStudyLog(quizItems, todayStr());
      saveVocabProgress();
      const { byBook } = buildAllEntriesIndex(true);
      launchQuizSession(quizItems, q.bookId, byBook.all, {
        isAntiForget: isReview,
        isDedicatedReview: isReview && !q.isConsolidatePrev,
        isConsolidatePrev: !!q.isConsolidatePrev,
        batchIndex: curBatchIdx
      });
    });

    HostBridge.reportHitRects();
  }

  function renderTeachCard() {
    renderWordListStage();
  }

  function renderCaughtUpCard(activeBook) {
    const body = document.getElementById("quiz-body");
    const prog = document.getElementById("quiz-progress-text");
    const titleEl = document.getElementById("quiz-card-title");
    const bookName = getBookDisplayName(activeBook);

    if (titleEl) titleEl.textContent = "词库已全部通关";
    setHeaderRestudyVisible(false);
    if (prog) prog.textContent = `${bookName} · 全部词条均已学完`;

    body.innerHTML = `
      <div class="quiz-caughtup-box">
        <div class="quiz-caughtup-title">🎉 恭喜！「${escapeHtml(bookName)}」已全部通关</div>
        <div class="quiz-caughtup-sub">本词库的所有词条都已经学习完毕，可以前往「专攻复习」巩固记忆，或切换其他词库继续挑战！</div>
        <div class="toolbar-row" style="justify-content:center;gap:8px;flex-wrap:wrap;">
          <button type="button" id="btn-go-review-all" class="primary-btn">去专攻复习</button>
        </div>
      </div>
    `;
    document.getElementById("btn-go-review-all")?.addEventListener("click", () => startReviewMode(activeBook, true));
    HostBridge.reportHitRects();
  }

  function createClozeSentence(example, word) {
    if (!example || !word) return "";
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`\\b${escaped}\\w*\\b`, "gi");
    const safe = escapeHtml(example);
    if (re.test(example)) {
      return safe.replace(new RegExp(`\\b${escaped}\\w*\\b`, "gi"), '<span class="quiz-cloze-blank">______</span>');
    }
    return safe;
  }

  function renderQuizQuestion() {
    const q = state.quiz;
    const body = document.getElementById("quiz-body");
    const prog = document.getElementById("quiz-progress-text");
    const titleEl = document.getElementById("quiz-card-title");

    if (!q || q.index >= q.questions.length) {
      finishQuiz();
      return;
    }

    const cur = q.questions[q.index];
    q.answered = false;
    const bookName = getBookDisplayName(cur.bookId || q.bookId);
    const streak = cur.streak || 0;
    const isSoftwareBook = cur.bookId === "blender" || cur.bookId === "antigravity" || (cur.bookId === "dev_compiler" && !!cur.shortcut);

    // Progressive Quiz Modes:
    // Software books (Blender / Antigravity):
    //   streak === 0 -> 认按钮（英→中）: uiLocation + English button name -> pick Chinese meaning
    //   streak === 1 -> 找按钮（中→英）: Chinese meaning + uiLocation -> pick English button name
    //   streak >= 2  -> 记键位（操作→键位）: English button name + Chinese meaning -> pick shortcut (same-software distractors)
    // Academic TOEFL:
    //   streak === 0 -> 第 1 阶 · 看英选义
    //   streak === 1 -> 第 2 阶 · 语境选词 (Cloze)
    //   streak >= 2  -> 第 3 阶 · 终极巩固
    const isShortcutStage = isSoftwareBook && streak >= 2 && !!cur.shortcut;
    const stageType = streak === 0 ? "en2zh" : (isShortcutStage ? "shortcut" : "zh2en");
    const stageLabel = isSoftwareBook
      ? (streak === 0 ? "认按钮 · 英→中" : streak === 1 ? "找按钮 · 中→英" : (isShortcutStage ? "记键位 · 操作→键位" : "找按钮 · 终极巩固"))
      : (streak === 0 ? "第 1 阶 · 看英选义" : streak === 1 ? "第 2 阶 · 语境选词" : "第 3 阶 · 终极巩固");

    if (titleEl) titleEl.textContent = q.isWarmup
      ? "热身复习（≤3 词）"
      : q.isDedicatedReview
      ? "专攻复习"
      : q.isAntiForget
      ? "旧词防遗忘抽查"
      : (isSoftwareBook ? "按钮与键位互考" : "立刻开考");
    setHeaderRestudyVisible(true);
    if (prog) prog.textContent = `Question ${q.index + 1} / ${q.questions.length} · ${bookName}${cur._isRetry ? " · 错词巩固" : ""}`;

    const sameBook = q.allPool.filter(
      (x) => x.bookId === cur.bookId && x.word.toLowerCase() !== cur.word.toLowerCase()
    );
    const otherPool = q.allPool.filter(
      (x) => x.word.toLowerCase() !== cur.word.toLowerCase()
    );
    const source = sameBook.length >= 3 ? sameBook : otherPool;

    let correctAnswer = "";
    let options = [];
    if (stageType === "en2zh") {
      correctAnswer = cur.meaning;
      const dist = source
        .filter((x) => x.meaning && x.meaning !== cur.meaning)
        .sort(() => Math.random() - 0.5)
        .slice(0, 3)
        .map((x) => x.meaning);
      options = [correctAnswer, ...dist].sort(() => Math.random() - 0.5);
    } else if (stageType === "shortcut") {
      correctAnswer = cur.shortcut;
      // Distractors strictly from OTHER real shortcuts of the SAME software first
      const sameSoftwareShortcuts = q.allPool.filter(
        (x) => x.bookId === cur.bookId && x.shortcut && x.shortcut.toLowerCase() !== cur.shortcut.toLowerCase()
      );
      const fallbackShortcuts = q.allPool.filter(
        (x) => x.shortcut && x.shortcut.toLowerCase() !== cur.shortcut.toLowerCase()
      );
      const shortcutPool = sameSoftwareShortcuts.length >= 3 ? sameSoftwareShortcuts : fallbackShortcuts;
      const uniqueDist = [];
      const seenSc = new Set([cur.shortcut.toLowerCase()]);
      for (const x of shortcutPool.sort(() => Math.random() - 0.5)) {
        const scKey = x.shortcut.toLowerCase();
        if (!seenSc.has(scKey)) {
          seenSc.add(scKey);
          uniqueDist.push(x.shortcut);
          if (uniqueDist.length >= 3) break;
        }
      }
      options = [correctAnswer, ...uniqueDist].sort(() => Math.random() - 0.5);
    } else {
      correctAnswer = cur.word;
      const dist = source
        .filter((x) => x.word.toLowerCase() !== cur.word.toLowerCase())
        .sort(() => Math.random() - 0.5)
        .slice(0, 3)
        .map((x) => x.word);
      options = [correctAnswer, ...dist].sort(() => Math.random() - 0.5);
    }

    const metaBadges = [`<span class="quiz-stage-pill">${stageLabel}</span>`];
    if (!isSoftwareBook && cur.pos) metaBadges.push(`<span class="quiz-cat-badge">${escapeHtml(cur.pos)}</span>`);
    if (cur.category) metaBadges.push(`<span class="quiz-cat-badge">${escapeHtml(cur.category)}</span>`);

    const uiLocHtml = cur.uiLocation ? `<div class="ui-loc-badge">📍 ${escapeHtml(cur.uiLocation)}</div>` : "";
    let promptHtml = "";
    if (stageType === "en2zh") {
      promptHtml = `
        <div class="quiz-word" style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:center;">
          <span>${escapeHtml(cur.word)}</span>
          ${cur.shortcut ? `<kbd class="word-kbd" title="快捷键 / 命令">${escapeHtml(cur.shortcut)}</kbd>` : ""}
          <button id="quiz-say-btn" class="icon-mini-btn" title="发音">${SPEAKER_SVG}</button>
        </div>
        ${!isSoftwareBook && cur.phonetic ? `<div class="quiz-phonetic">${escapeHtml(cur.phonetic)}</div>` : ""}
        ${uiLocHtml}
        <div class="quiz-meta-badges">${metaBadges.join("")}</div>
        ${cur.example ? `<div class="quiz-hint">"${escapeHtml(cur.example)}"</div>` : ""}
      `;
    } else if (stageType === "shortcut") {
      promptHtml = `
        <div class="quiz-word" style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:center;">
          <span>${escapeHtml(cur.word)}</span>
          <button id="quiz-say-btn" class="icon-mini-btn" title="发音">${SPEAKER_SVG}</button>
        </div>
        ${uiLocHtml}
        <div class="quiz-meta-badges">${metaBadges.join("")}</div>
        <div class="teach-meaning" style="font-size:13px;">${escapeHtml(cur.meaning)}</div>
        <div class="quiz-hint">请选择该按钮/操作对应的快捷键或命令：</div>
      `;
    } else {
      const cloze = !isSoftwareBook && cur.example ? createClozeSentence(cur.example, cur.word) : "";
      promptHtml = `
        <div class="quiz-meta-badges">${metaBadges.join("")}</div>
        ${uiLocHtml}
        <div class="teach-meaning" style="display:inline-flex;align-items:center;gap:6px;justify-content:center;flex-wrap:wrap;">
          <span>${escapeHtml(cur.meaning)}</span>
        </div>
        ${cloze ? `<div class="quiz-hint">"${cloze}"</div>` : (isSoftwareBook ? `<div class="quiz-hint">请选择对应的英文界面按钮名：</div>` : "")}
      `;
    }

    body.innerHTML = `
      <div class="quiz-word-box">${promptHtml}</div>
      <div class="quiz-options"></div>
      <div id="quiz-wrong-box" class="quiz-wrong-feedback hidden"></div>
    `;
    body.scrollTop = 0;
    animateQuizBodyTransition();

    const sayBtn = document.getElementById("quiz-say-btn");
    if (sayBtn) sayBtn.onclick = () => VoiceEngine.speak(cur.word, state.settings.voice);
    // Never auto-speak the English answer during zh2en (choose-English) questions so it doesn't spoil the answer!
    if (state.settings.autoSpeak && stageType !== "zh2en") {
      VoiceEngine.speak(cur.word, state.settings.voice);
    }

    const optWrap = body.querySelector(".quiz-options");
    options.forEach((optText) => {
      const btn = document.createElement("button");
      btn.className = "quiz-opt-btn";
      if (stageType === "shortcut") btn.style.fontFamily = "ui-monospace, Consolas, monospace";
      btn.textContent = optText;
      btn.onclick = () => handleQuizAnswer(btn, optText === correctAnswer, cur, optWrap, correctAnswer);
      optWrap.appendChild(btn);
    });
    HostBridge.reportHitRects();
  }

  function handleQuizAnswer(clickedBtn, isCorrect, cur, optWrap, correctAnswer) {
    if (state.quiz.answered) return;
    state.quiz.answered = true;
    markUserInteraction();
    recordActiveStudySeconds(20);

    optWrap.querySelectorAll("button").forEach((b) => {
      b.disabled = true;
      if (b.textContent === correctAnswer) b.classList.add("correct");
    });

    const now = Date.now();
    const prev = getWordProgress(cur.word);
    // In zh2en mode, pronounce the answer AFTER the user picks an option to reinforce listening without spoiling
    if (state.settings.autoSpeak && (cur.streak || 0) >= 1 && !(cur.bookId !== "toefl" && (cur.streak || 0) >= 2 && cur.shortcut)) {
      VoiceEngine.speak(cur.word, state.settings.voice);
    }

    if (isCorrect) {
      state.quiz.correct++;
      state.stats.totalQuizCorrect++;
      const nextStreak = (prev?.streak || 0) + 1;
      let nextStatus = "reviewing";
      let nextReviewAt = now + SRS_ONE_DAY_MS;
      if (nextStreak === 1) {
        nextStatus = "reviewing";
        nextReviewAt = now + SRS_ONE_DAY_MS; // +1 day
      } else if (nextStreak === 2) {
        nextStatus = "reviewing";
        nextReviewAt = now + SRS_THREE_DAYS_MS; // +3 days
      } else {
        nextStatus = "mastered";
        nextReviewAt = now + SRS_SEVEN_DAYS_MS; // +7 days mastered retention
      }

      upsertWordProgress(cur, {
        status: nextStatus,
        streak: nextStreak,
        correctCount: (prev?.correctCount || 0) + 1,
        wrongCount: state.quiz.isMistakeDrill ? 0 : Math.max(0, (prev?.wrongCount || 0) - 1),
        nextReviewAt,
        lastReviewedAt: new Date().toISOString()
      });
      recordDailyStudyLog([cur], todayStr());
      saveVocabProgress();
      HaruPet.performAction(nextStatus === "mastered" ? "cheer" : "nod");

      // Sync mastery to weakWords if present (clear from mistakes when answered right in mistake drill or mastered)
      const existing = state.weakWords.find((w) => w.word.toLowerCase() === cur.word.toLowerCase());
      if (existing) {
        existing.correctCount = (existing.correctCount || 0) + 1;
        existing.lastReviewedAt = new Date().toISOString();
        if (nextStatus === "mastered" || state.quiz.isMistakeDrill) existing.mastered = true;
        saveWeakWords();
      }
    } else {
      clickedBtn.classList.add("wrong");
      state.quiz.missed.push(cur);
      state.stats.totalQuizWrong++;

      // Reset streak to 0 and schedule re-quiz in 10 minutes
      upsertWordProgress(cur, {
        status: "learning",
        streak: 0,
        wrongCount: (prev?.wrongCount || 0) + 1,
        nextReviewAt: now + SRS_TEN_MIN_MS,
        lastReviewedAt: new Date().toISOString()
      });
      saveVocabProgress();
      const isStrict = state.settings?.correctionStyle === "strict";
      HaruPet.performAction(isStrict ? "strictWarn" : "shake");

      // Immediately show correct meaning & example feedback + requeue once at end of this batch
      const requeued = !cur._isRetry;
      if (requeued) {
        state.quiz.questions.push({ ...cur, streak: 0, _isRetry: true });
      }
      const wrongBox = document.getElementById("quiz-wrong-box");
      if (wrongBox) {
        wrongBox.classList.remove("hidden");
        wrongBox.innerHTML = `
          <div><strong>${escapeHtml(cur.word)}</strong>${cur.shortcut ? ` <kbd class="word-kbd">${escapeHtml(cur.shortcut)}</kbd>` : ""} — ${escapeHtml(cur.meaning)}</div>
          ${cur.example ? `<div style="margin-top:4px;font-style:italic;color:var(--text-sub);">"${escapeHtml(cur.example)}"</div>` : ""}
          ${isStrict ? `<div class="quiz-strict-warn">⚠️ 严格导师纠错：这个词条不能再记混了！请立刻盯紧正确答案与用法，本组末尾马上复查。</div>` : ""}
          <div style="margin-top:3px;font-size:11px;color:var(--accent);">${requeued ? "已记入生词本，将在本组末尾再巩固 1 次" : "已记入生词本并安排间隔复习"}</div>
        `;
      }

      addOrUpdateWeakWord({
        bookId: cur.bookId || "",
        word: cur.word,
        phonetic: cur.phonetic || "",
        pos: cur.pos || "",
        meaning: cur.meaning,
        category: cur.category || "",
        shortcut: cur.shortcut || "",
        example: cur.example || "",
        exampleZh: cur.exampleZh || "",
        level: cur.level || "TOEFL",
        source: "quiz"
      });
    }

    const activeQuiz = state.quiz;
    setTimeout(() => {
      if (state.quiz !== activeQuiz || !state.quiz) return;
      state.quiz.index++;
      renderQuizQuestion();
    }, isCorrect ? 900 : 1900);
  }

  function finishQuiz() {
    const q = state.quiz;
    const total = q.questions.length;
    const score = q.correct;
    const ratio = total > 0 ? score / total : 1;

    state.stats.quizzesCompleted++;
    recordStudyStreakOnly();
    saveStats();
    maybeAutoCloudSync();
    maybeCelebrateDailyGoal();
    updateDailyProgressBadges();
    updateChatHeaderBadges();

    let enMsg, zhMsg, action;
    if (score === total) {
      action = "cheer";
      enMsg = `Perfect ${score} out of ${total}! Your spaced repetition memory is getting super strong!`;
      zhMsg = `哇！全对啦（${score}/${total}）！答对的词已自动拉长复习间隔，Haru 为你骄傲！🎉`;
    } else if (ratio >= 0.5) {
      action = "happy";
      enMsg = `Nice work! You got ${score} out of ${total}. Missed words are saved for spaced review!`;
      zhMsg = `不错哦（${score}/${total}）！答错的词已收入复习池，稍后巩固一次就能牢牢记住！`;
    } else {
      action = "shy";
      enMsg = `Don't worry! Getting ${score} out of ${total} is part of learning. We'll review them again soon!`;
      zhMsg = `别灰心呀（${score}/${total}）！错词已自动标记，多刷两遍很快就能记住！💕`;
    }

    HaruPet.performAction(action);
    showBubble(enMsg, zhMsg, { badge: score === total ? "🏆 Perfect!" : "💪 Keep Going!", speak: true, duration: 9000 });

    setHeaderRestudyVisible(false);
    const body = document.getElementById("quiz-body");
    const batchSize = getDailyBatchSize();
    const isDailyBatch = !q.isDedicatedReview && !q.isConsolidatePrev;
    const curBatchIdx = typeof q.batchIndex === "number" ? q.batchIndex : 0;
    const { batches } = getDailyBatchesForBook(q.bookId, false);
    const hasPrevBatch = isDailyBatch && curBatchIdx >= 1 && batches[curBatchIdx - 1]?.length > 0;

    let rollingHintHtml = "";
    let actionsHtml = "";

    if (hasPrevBatch) {
      // Batch 2+ completed: actively prompt & prioritize consolidating previous batch key words!
      rollingHintHtml = `<div class="review-preview-hint" style="margin:6px 0 8px;">🔥 已完成第 ${curBatchIdx + 1} 批！建议趁热巩固上一批（第 ${curBatchIdx} 批）重点词，防遗忘效果翻倍！</div>`;
      actionsHtml = `
        <button type="button" id="btn-consolidate-prev" class="primary-btn">巩固上一批重点词</button>
        <button type="button" id="btn-add-next-batch" class="secondary-btn">加练下一批 (+${batchSize})</button>
      `;
    } else if (isDailyBatch) {
      // Batch 1 completed: offer +N next batch
      actionsHtml = `
        <button type="button" id="btn-add-next-batch" class="primary-btn">加练下一批 (+${batchSize})</button>
        <button type="button" id="btn-review-cur-batch" class="secondary-btn">回看本批词单</button>
      `;
    } else if (q.isConsolidatePrev) {
      actionsHtml = `
        <button type="button" id="btn-add-next-batch" class="primary-btn">加练下一批 (+${batchSize})</button>
        <button type="button" id="quiz-back-list-btn" class="secondary-btn">返回今日词单</button>
      `;
    } else {
      actionsHtml = `
        <button type="button" id="quiz-again-btn" class="primary-btn">继续专攻复习</button>
        <button type="button" id="quiz-close-btn" class="secondary-btn">完成</button>
      `;
    }

    body.innerHTML = `
      <div class="quiz-summary">
        <div class="quiz-score-big">${score} / ${total}</div>
        <p style="margin:6px 0;font-size:12.5px;color:var(--text-main);">${escapeHtml(zhMsg)}</p>
        ${q.missed.length ? `<p style="font-size:11.5px;color:var(--accent);margin-bottom:6px;">已记入复习池：${q.missed.map((m) => escapeHtml(m.word)).join(", ")}</p>` : ""}
        ${rollingHintHtml}
        <div class="toolbar-row" style="justify-content:center;gap:8px;margin-top:10px;flex-wrap:wrap;">
          ${actionsHtml}
        </div>
      </div>
    `;

    document.getElementById("btn-consolidate-prev")?.addEventListener("click", () => {
      const prevBatch = batches[curBatchIdx - 1] || [];
      if (!prevBatch.length) {
        startWordQuiz(false, false, q.bookId);
        return;
      }
      // Prioritize words with higher wrongCount or lower streak from the previous batch
      const sortedPrev = [...prevBatch].sort((a, b) => {
        const pa = getWordProgress(a.word);
        const pb = getWordProgress(b.word);
        const scoreA = (pa?.wrongCount || 0) * 3 - (pa?.streak || 0);
        const scoreB = (pb?.wrongCount || 0) * 3 - (pb?.streak || 0);
        return scoreB - scoreA;
      });
      state.quiz = {
        mode: "review_preview",
        bookId: q.bookId,
        batches,
        batchIndex: curBatchIdx - 1,
        words: sortedPrev,
        maskZh: false,
        isReviewPreview: true,
        isConsolidatePrev: true,
        previewTitle: `巩固第 ${curBatchIdx} 批重点词`
      };
      renderWordListStage();
    });

    document.getElementById("btn-add-next-batch")?.addEventListener("click", () => {
      const added = unlockExtraDailyWords(batchSize, q.bookId);
      const updated = getDailyBatchesForBook(q.bookId, false);
      const nextIdx = added > 0 ? Math.max(0, updated.batches.length - 1) : Math.min(curBatchIdx + 1, Math.max(0, updated.batches.length - 1));
      startWordQuiz(false, false, q.bookId, { batchIndex: nextIdx });
    });

    document.getElementById("btn-review-cur-batch")?.addEventListener("click", () => {
      startWordQuiz(false, false, q.bookId, { batchIndex: curBatchIdx });
    });

    document.getElementById("quiz-back-list-btn")?.addEventListener("click", () => {
      startWordQuiz(false, false, q.bookId);
    });

    document.getElementById("quiz-again-btn")?.addEventListener("click", () => {
      startReviewMode(q.bookId);
    });

    document.getElementById("quiz-close-btn")?.addEventListener("click", () => closeFloatingPanels());
    HostBridge.reportHitRects();
  }

  // ==================== REAL STUDY STREAK & IDLE LOOP (NO FAKE IDLE MINUTES) ====================
  function markUserInteraction() {
    state.lastInteractionTime = Date.now();
    state.lastActiveStudyPing = Date.now();
    if (state.stats) {
      const today = todayStr();
      if (state.stats.lastInteractionDate !== today) {
        state.stats.lastInteractionDate = today;
        saveStats();
      }
    }
  }

  function recordStudyStreakOnly() {
    const today = todayStr();
    if (state.stats.todayDate !== today) {
      state.stats.todayDate = today;
    }
    if (state.stats.lastStudyDate !== today) {
      const prev = state.stats.lastStudyDate;
      if (prev) {
        const diffDays = daysBetween(prev, today);
        state.stats.streakDays = diffDays === 1 ? (state.stats.streakDays || 0) + 1 : 1;
      } else {
        state.stats.streakDays = 1;
      }
      state.stats.lastStudyDate = today;
      saveStats();
    }
    updateChatHeaderBadges();
  }

  function recordActiveStudySeconds(_sec) {
    // No longer accumulate fake idle minutes; only record genuine streak activity.
    recordStudyStreakOnly();
  }

  function checkAbsenceReminder() {
    const today = todayStr();
    const latestActive = [
      state.stats?.lastOpenedDate,
      state.stats?.lastInteractionDate,
      state.stats?.lastStudyDate
    ]
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d || ""))
      .sort()
      .pop() || "";

    // Immediately record today's Beijing open date so this check never repeats today
    if (state.stats && state.stats.lastOpenedDate !== today) {
      state.stats.lastOpenedDate = today;
      saveStats();
    }

    if (!state.settings.enableAbsenceReminder) return;

    if (!latestActive) {
      showBubble(
        "Hello! I'm Haru, your desktop learning buddy. Click the tray next to me anytime to chat or practice!",
        "你好呀！我是 Haru～点击我旁边的悬浮条，随时可以轻松看几个词或聊两句哦！",
        { badge: "Welcome", speak: state.settings.autoSpeak, duration: 10000 }
      );
      return;
    }

    // Active yesterday or today (gap <= 1 Beijing calendar day) -> never show reunion reminder!
    const gap = daysBetween(latestActive, today);
    if (gap >= 2) {
      HaruPet.performAction("happy");
      showBubble(
        "Welcome back! Ready for a quick warm-up whenever you are~",
        "好久不见呀！今天忙的话不用有压力，随时可以轻松看几个词或聊两句~",
        {
          badge: "好久不见",
          speak: state.settings.autoSpeak,
          duration: 10000,
          actions: [
            { label: "📝 马上热身", primary: true, onClick: () => startWordQuiz(false) },
            { label: "💬 聊两句", onClick: () => toggleFloatingPanel("chat", true) }
          ]
        }
      );
    }
  }

  function startStudyAndIdleLoops() {
    let idleMotionCounter = 0;

    setInterval(() => {
      const now = Date.now();
      const actCfg = ACTIVITY_CONFIG[state.settings.activityLevel] || ACTIVITY_CONFIG.normal;

      // Refresh daily progress & due-review badge periodically (no fake idle duration ticking)
      updateDailyProgressBadges();

      // Autonomous idle motion
      idleMotionCounter += 10;
      if (idleMotionCounter >= actCfg.idleMotionSec) {
        idleMotionCounter = 0;
        HaruPet.playIdleAction();
      }

      // Proactive idle word quiz when idle too long (paused when off or during fullscreen DND)
      const idleSec = (now - state.lastInteractionTime) / 1000;
      if (
        state.settings.enableIdleQuiz &&
        state.settings.activityLevel !== "off" &&
        !state.fullscreenDndActive &&
        !state.activePanel &&
        !state.activeModal &&
        idleSec >= actCfg.idleQuizSec
      ) {
        state.lastInteractionTime = now; // reset so it doesn't spam
        startWordQuiz(false, true);
      }
    }, 10000);
  }

  function daysBetween(yyyyMmDdA, yyyyMmDdB) {
    const a = new Date(yyyyMmDdA + "T00:00:00");
    const b = new Date(yyyyMmDdB + "T00:00:00");
    return Math.round((b - a) / (1000 * 60 * 60 * 24));
  }

  function updateChatHeaderBadges() {
    const lvlEl = document.getElementById("chat-level-pill");
    if (lvlEl && state.settings) lvlEl.textContent = state.settings.englishLevel;
    const st = getDailyProgressStats("all");
    const progEl = document.getElementById("chat-progress-pill");
    if (progEl) progEl.textContent = `${st.taughtToday}/${st.goal} 词`;
    updateSidebarStatus();
  }

  // ==================== TRI VOCABULARY HUB (TOEFL + BLENDER 3D + ANTIGRAVITY + WEAK WORDS + PAGINATION) ====================
  const VOCAB_PAGE_SIZE = 30;
  let vocabSearchDebounceTimer = null;
  const vocabView = {
    book: "daily", // daily | all | weak | toefl | blender | antigravity
    filtered: [],
    renderedCount: 0,
  };

  async function selectVocabBook(bookId) {
    const valid = ["daily", "all", "weak", ...ALL_BUILTIN_BOOKS].includes(bookId) ? bookId : "daily";
    vocabView.book = valid;
    document.querySelectorAll("[data-vocab-book]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.vocabBook === valid);
    });
    const isWeak = valid === "weak";
    document.getElementById("weak-filter")?.classList.toggle("hidden", !isWeak);
    document.getElementById("btn-toggle-add-weak")?.classList.toggle("hidden", !isWeak);
    if (!isWeak) {
      document.getElementById("add-weak-form")?.classList.add("hidden");
    }
    const quizBtn = document.getElementById("btn-quiz-weak");
    if (quizBtn) {
      quizBtn.textContent = isWeak ? "专攻生词测验" : valid === "daily" ? "开始今日学习" : "抽查当前词库";
    }
    // Pre-select matching target in quick JSON importer AND default quiz pack to current selected book
    const targetSel = document.getElementById("quick-import-target");
    if (targetSel && ALL_BUILTIN_BOOKS.includes(valid)) {
      if (Array.from(targetSel.options).some((o) => o.value === valid)) {
        targetSel.value = valid;
      }
      document.getElementById("quick-import-name")?.classList.add("hidden");
    }
    if ([...ALL_BUILTIN_BOOKS, "weak"].includes(valid) && state.settings && state.settings.quizPackId !== valid) {
      state.settings.quizPackId = valid;
      syncQuizBookButtons(valid);
      const quizPackSel = document.getElementById("set-quiz-pack");
      if (quizPackSel && Array.from(quizPackSel.options).some((o) => o.value === valid)) quizPackSel.value = valid;
      HostBridge.rpc("saveSettings", state.settings);
    }
    if (ALL_BUILTIN_BOOKS.includes(valid)) {
      await ensureBookLoaded(valid);
    }
    // Ensure we are on the browse view when clicking a book pill
    switchWordsTab("weak");
  }

  function setupWordsModal() {
    document.querySelectorAll("[data-vocab-book]").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectVocabBook(btn.dataset.vocabBook);
      });
    });

    document.querySelectorAll("[data-words-tab]").forEach((tab) => {
      tab.addEventListener("click", () => {
        if (tab.classList.contains("active")) return;
        switchWordsTab(tab.dataset.wordsTab);
      });
    });

    document.getElementById("weak-search")?.addEventListener("input", () => {
      if (vocabSearchDebounceTimer) clearTimeout(vocabSearchDebounceTimer);
      vocabSearchDebounceTimer = setTimeout(() => renderWeakWordsList(), 140);
    });
    document.getElementById("weak-filter")?.addEventListener("change", () => renderWeakWordsList());
    document.getElementById("btn-quiz-weak")?.addEventListener("click", () => {
      const targetBook = vocabView.book === "daily"
        ? (state.settings?.quizPackId || "all")
        : (vocabView.book || state.settings?.quizPackId || "all");
      if (IS_SETTINGS_VIEW) HostBridge.startQuizBook(targetBook);
      else startWordQuiz(targetBook === "weak", false, targetBook);
    });

    document.getElementById("btn-toggle-add-weak")?.addEventListener("click", () => {
      document.getElementById("quick-import-form")?.classList.add("hidden");
      document.getElementById("add-weak-form")?.classList.toggle("hidden");
    });

    document.getElementById("btn-save-weak")?.addEventListener("click", () => {
      const word = document.getElementById("new-weak-word").value.trim();
      const meaning = document.getElementById("new-weak-meaning").value.trim();
      if (!word || !meaning) return;
      const shortcut = (document.getElementById("new-weak-shortcut")?.value || "").trim();
      const category = (document.getElementById("new-weak-category")?.value || "").trim();
      addOrUpdateWeakWord({
        bookId: shortcut ? (shortcut.startsWith("/") ? "antigravity" : "blender") : "weak",
        word,
        phonetic: document.getElementById("new-weak-phonetic").value.trim(),
        meaning,
        category,
        shortcut,
        example: document.getElementById("new-weak-example").value.trim(),
        level: state.settings.englishLevel,
        source: "manual"
      });
      ["new-weak-word", "new-weak-phonetic", "new-weak-category", "new-weak-shortcut", "new-weak-meaning", "new-weak-example"].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.value = "";
      });
      document.getElementById("add-weak-form").classList.add("hidden");
      renderWeakWordsList();
    });

    // One-Click JSON Vocab Importer (Append to TOEFL / Blender or Create Custom Pack)
    const quickImportForm = document.getElementById("quick-import-form");
    const quickImportTarget = document.getElementById("quick-import-target");
    const quickImportName = document.getElementById("quick-import-name");
    document.getElementById("btn-open-json-import")?.addEventListener("click", () => {
      document.getElementById("add-weak-form")?.classList.add("hidden");
      quickImportForm?.classList.toggle("hidden");
    });
    document.getElementById("btn-cancel-quick-import")?.addEventListener("click", () => {
      quickImportForm?.classList.add("hidden");
    });
    quickImportTarget?.addEventListener("change", () => {
      quickImportName?.classList.toggle("hidden", quickImportTarget.value !== "new");
    });
    document.getElementById("quick-import-file")?.addEventListener("change", (ev) => {
      const file = ev.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const txt = document.getElementById("quick-import-text");
        if (txt) txt.value = reader.result || "";
        if (quickImportName && !quickImportName.value.trim()) {
          quickImportName.value = file.name.replace(/\.(json|txt|csv)$/i, "");
        }
        const st = document.getElementById("quick-import-status");
        if (st) {
          st.className = "bento-hint-strip ok";
          st.textContent = `已读取文件「${file.name}」，点击「确认导入」即可批量解析并去重入库。`;
        }
      };
      reader.readAsText(file);
    });
    document.getElementById("btn-confirm-quick-import")?.addEventListener("click", handleQuickJsonImport);

    // Pagination Load More + Auto-load when scrolling near bottom of .cv-content
    document.getElementById("btn-vocab-load-more")?.addEventListener("click", appendNextVocabPage);
    const scrollViewport = document.querySelector("#settings-modal .cv-content");
    scrollViewport?.addEventListener("scroll", () => {
      const wordsPage = document.getElementById("set-tab-words");
      const browsePane = document.getElementById("tab-weak");
      if (!wordsPage || wordsPage.classList.contains("hidden") || !browsePane || browsePane.classList.contains("hidden")) return;
      if (vocabView.renderedCount >= vocabView.filtered.length) return;
      if (scrollViewport.scrollTop + scrollViewport.clientHeight >= scrollViewport.scrollHeight - 160) {
        appendNextVocabPage();
      }
    });

    // Knowledge Pack import / create (in 词库包 tab)
    document.getElementById("btn-toggle-import-pack")?.addEventListener("click", () => {
      document.getElementById("import-pack-form")?.classList.toggle("hidden");
    });
    document.getElementById("btn-cancel-pack")?.addEventListener("click", () => {
      document.getElementById("import-pack-form")?.classList.add("hidden");
    });
    document.getElementById("btn-open-knowledge-dir")?.addEventListener("click", () => {
      HostBridge.rpc("openDataFolder", { sub: "knowledge" });
    });

    document.getElementById("pack-file-input")?.addEventListener("change", (ev) => {
      const file = ev.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        document.getElementById("pack-bulk-text").value = reader.result || "";
        const nameInput = document.getElementById("pack-name");
        if (!nameInput.value.trim()) nameInput.value = file.name.replace(/\.(json|txt|csv)$/i, "");
      };
      reader.readAsText(file);
    });

    document.getElementById("btn-save-pack")?.addEventListener("click", saveCustomKnowledgePack);
  }

  async function handleQuickJsonImport() {
    const raw = (document.getElementById("quick-import-text")?.value || "").trim();
    const targetBookId = document.getElementById("quick-import-target")?.value || "toefl";
    const newName = (document.getElementById("quick-import-name")?.value || "").trim();
    const st = document.getElementById("quick-import-status");
    if (!raw) {
      if (st) {
        st.className = "bento-hint-strip err";
        st.textContent = "请先粘贴 JSON 词表或选择本地 .json / .txt / .csv 文件。";
      }
      return;
    }

    const defaultLvl = targetBookId === "blender" ? "3D" : targetBookId === "antigravity" ? "AI" : targetBookId === "dev_compiler" ? "DEV" : "TOEFL";
    const entries = parseBulkKnowledge(raw, defaultLvl);
    if (!entries.length) {
      if (st) {
        st.className = "bento-hint-strip err";
        st.textContent = "未解析到有效词条，请检查 JSON 格式（需包含 word 与 meaning 字段）。";
      }
      return;
    }

    const res = await HostBridge.rpc("importVocabEntries", {
      targetBookId,
      name: newName || "自定义导入词库",
      description: `批量导入词库（${entries.length} 条）`,
      level: defaultLvl,
      entries
    });

    if (res?.ok) {
      if (res.packs) state.knowledgePacks = res.packs;
      document.getElementById("quick-import-text").value = "";
      if (document.getElementById("quick-import-file")) document.getElementById("quick-import-file").value = "";
      if (st) {
        st.className = "bento-hint-strip ok";
        st.textContent = `已导入 ${res.added} 个新词至「${res.targetName}」（去重后共 ${res.total} 词）。`;
      }
      populateQuizPackDropdown();
      renderWeakWordsList();
      renderKnowledgePacksList();
      flashAutoSaved(`已导入 ${res.added} 个新词`);
    } else if (st) {
      st.className = "bento-hint-strip err";
      st.textContent = res?.error || "导入失败，请检查数据格式。";
    }
  }

  function updateWordsSidebarSummary() {
    const unmastered = (state.weakWords || []).filter((w) => !w.mastered).length;
    const s = state.stats || {};
    const acc = (s.totalQuizCorrect + s.totalQuizWrong) > 0
      ? Math.round((s.totalQuizCorrect * 100) / (s.totalQuizCorrect + s.totalQuizWrong)) + "%"
      : "—";
    const enabledSet = new Set(getEnabledBooks());
    const enabledPacks = (state.knowledgePacks || []).filter((p) => !ALL_BUILTIN_BOOKS.includes(p.id) || enabledSet.has(p.id));
    const totalEntries = enabledPacks.reduce((sum, p) => sum + (p.entries?.length || 0), 0);
    const wEl = document.getElementById("words-sb-weak");
    const aEl = document.getElementById("words-sb-acc");
    const pEl = document.getElementById("words-sb-packs");
    if (wEl) wEl.textContent = String(unmastered);
    if (aEl) aEl.textContent = acc;
    if (pEl) {
      const parts = enabledPacks.slice(0, 4).map((p) => `${p.name.split(" ")[0]} ${p.entries?.length || 0}`);
      pEl.textContent = `${parts.join(" · ")}（共 ${totalEntries} 词）`;
    }
    updateSidebarStatus();
  }

  function switchWordsTab(tabName) {
    const valid = ["weak", "atlas", "knowledge", "stats"].includes(tabName) ? tabName : "weak";
    document.querySelectorAll("[data-words-tab]").forEach((t) => {
      t.classList.toggle("active", t.dataset.wordsTab === valid);
    });
    ["weak", "atlas", "knowledge", "stats"].forEach((id) => {
      document.getElementById(`tab-${id}`)?.classList.toggle("hidden", id !== valid);
    });
    const contentEl = document.querySelector("#settings-modal .cv-content");
    if (contentEl) contentEl.scrollTop = 0;
    if (valid === "stats") renderStatsDashboard();
    else if (valid === "atlas") renderSceneAtlas();
    else if (valid === "knowledge") renderKnowledgePacksList();
    else renderWeakWordsList();
    updateWordsSidebarSummary();
  }

  // ==================== SCENE ATLAS (按软件界面分区学按钮) ====================
  function renderSceneAtlas() {
    const pillsEl = document.getElementById("atlas-book-pills");
    const secListEl = document.getElementById("atlas-section-list");
    const titleEl = document.getElementById("atlas-detail-title");
    const subEl = document.getElementById("atlas-detail-sub");
    const quizBtn = document.getElementById("btn-atlas-quiz-section");
    const itemsEl = document.getElementById("atlas-items-list");
    if (!pillsEl || !secListEl || !itemsEl) return;

    const { byBook } = buildAllEntriesIndex(true);
    const preferredOrder = ["blender", "antigravity", "dev_compiler", "custom"];
    const bookMeta = {
      blender: "🎨 Blender 3D",
      antigravity: "🤖 Antigravity",
      dev_compiler: "💻 编程与编译",
      custom: "📷 截图识界面"
    };

    const groupedByBook = {};
    (byBook.all || []).forEach((entry) => {
      if (!entry.uiSection) return;
      const bKey = preferredOrder.includes(entry.bookId) ? entry.bookId : "custom";
      if (!groupedByBook[bKey]) groupedByBook[bKey] = new Map();
      if (!groupedByBook[bKey].has(entry.uiSection)) groupedByBook[bKey].set(entry.uiSection, []);
      groupedByBook[bKey].get(entry.uiSection).push(entry);
    });

    const availableBooks = preferredOrder.filter((b) => groupedByBook[b] && groupedByBook[b].size > 0);
    if (!availableBooks.length) {
      pillsEl.innerHTML = "";
      secListEl.innerHTML = "";
      itemsEl.innerHTML = `<div class="empty-state">暂无带界面分区的软件词条，可使用「📷 截图识界面」导入或刷新内置词库。</div>`;
      quizBtn?.classList.add("hidden");
      return;
    }

    if (!availableBooks.includes(state.atlasBook)) state.atlasBook = availableBooks[0];
    pillsEl.innerHTML = availableBooks.map((b) => {
      const secCount = groupedByBook[b].size;
      const active = b === state.atlasBook ? "active" : "";
      return `<button type="button" class="atlas-book-pill ${active}" data-atlas-book="${b}">${escapeHtml(bookMeta[b] || b)} (${secCount}页)</button>`;
    }).join("");
    pillsEl.querySelectorAll("[data-atlas-book]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.atlasBook = btn.dataset.atlasBook;
        state.atlasSection = "";
        renderSceneAtlas();
      });
    });

    const secMap = groupedByBook[state.atlasBook];
    const secNames = Array.from(secMap.keys());
    if (!secNames.includes(state.atlasSection)) state.atlasSection = secNames[0];

    secListEl.innerHTML = secNames.map((secName) => {
      const cnt = secMap.get(secName).length;
      const active = secName === state.atlasSection ? "active" : "";
      return `<button type="button" class="atlas-section-btn ${active}" data-atlas-sec="${escapeHtml(secName)}"><span>${escapeHtml(secName)}</span><span class="atlas-section-count">${cnt}</span></button>`;
    }).join("");
    secListEl.querySelectorAll("[data-atlas-sec]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.atlasSection = btn.dataset.atlasSec;
        renderSceneAtlas();
      });
    });

    const items = secMap.get(state.atlasSection) || [];
    if (titleEl) titleEl.textContent = state.atlasSection;
    if (subEl) subEl.textContent = `共 ${items.length} 个界面按钮 / 指令 · 按界面从上到下顺序排列`;
    if (quizBtn) {
      quizBtn.classList.toggle("hidden", items.length === 0);
      quizBtn.onclick = () => {
        if (IS_SETTINGS_VIEW) HostBridge.startQuizSection(state.atlasBook, state.atlasSection);
        else startSectionQuiz(state.atlasBook, state.atlasSection);
      };
    }

    itemsEl.innerHTML = items.map((item) => `
      <div class="atlas-item-row">
        <div class="atlas-item-main">
          <div class="atlas-item-head">
            <span class="atlas-item-word">${escapeHtml(item.word)}</span>
            ${item.shortcut ? `<kbd class="atlas-item-kbd">${escapeHtml(item.shortcut)}</kbd>` : ""}
          </div>
          <div class="atlas-item-meaning">${escapeHtml(item.meaning)}</div>
          ${item.uiLocation ? `<div class="atlas-item-loc">📍 ${escapeHtml(item.uiLocation)}</div>` : ""}
        </div>
        <button type="button" class="atlas-item-speak" data-speak="${escapeHtml(item.word)}" title="朗读发音">🔊</button>
      </div>
    `).join("");

    itemsEl.querySelectorAll("[data-speak]").forEach((btn) => {
      btn.addEventListener("click", () => {
        VoiceEngine.speak(btn.dataset.speak, state.settings.voice);
      });
    });
  }

  function startSectionQuiz(bookId, uiSection) {
    if (!uiSection) return;
    const { byBook } = buildAllEntriesIndex(true);
    const items = (byBook.all || []).filter((e) => {
      if (e.uiSection !== uiSection) return false;
      if (!bookId || bookId === "custom") return true;
      return e.bookId === bookId;
    });
    if (!items.length) {
      showBubble(`No items found for ${uiSection}.`, `未找到「${uiSection}」的按钮词条。`, { badge: "Quiz" });
      return;
    }
    const quizItems = items.slice(0, 15);
    launchQuizSession(quizItems, bookId || "all", byBook.all, { isWarmup: false });
  }

  // ==================== UI SCREENSHOT SCANNER (📷 截图识界面) ====================
  function compressImageFileToDataUrl(file, maxDim = 1440, quality = 0.88) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("图片解码失败"));
        img.onload = () => {
          let w = img.width;
          let h = img.height;
          if (w > maxDim || h > maxDim) {
            const scale = maxDim / Math.max(w, h);
            w = Math.round(w * scale);
            h = Math.round(h * scale);
          }
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          canvas.getContext("2d").drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL("image/jpeg", quality));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function resetUiScanStage() {
    state.uiScan.busy = false;
    document.getElementById("ui-scan-dropzone")?.classList.remove("hidden");
    document.getElementById("ui-scan-loading")?.classList.add("hidden");
    const hintEl = document.getElementById("ui-scan-paste-hint");
    if (hintEl) { hintEl.classList.add("hidden"); hintEl.textContent = ""; }
    const resEl = document.getElementById("ui-scan-result");
    if (resEl) {
      resEl.classList.add("hidden");
      resEl.innerHTML = "";
    }
  }

  function showUiScanPasteHint(msg) {
    const hintEl = document.getElementById("ui-scan-paste-hint");
    if (!hintEl) return;
    hintEl.textContent = msg;
    hintEl.classList.remove("hidden");
  }

  async function pasteClipboardImageForScan() {
    if (state.uiScan.busy) return;
    const hintEl = document.getElementById("ui-scan-paste-hint");
    if (hintEl) hintEl.classList.add("hidden");

    // 1. Prefer native WPF host clipboard bridge (zero permission prompt, supports Win+Shift+S DIB directly)
    try {
      const hostRes = await HostBridge.rpc("readClipboardImage", {});
      if (hostRes?.ok && hostRes.dataUrl) {
        await analyzeUiScreenshotDataUrl(hostRes.dataUrl);
        return;
      }
      if (hostRes?.empty) {
        showUiScanPasteHint("剪贴板里还没有截图哦！先按 Win + Shift + S 框选目标软件界面，再点这里或按 Ctrl + V。");
        return;
      }
    } catch {}

    // 2. Fallback to browser Clipboard API if host bridge unavailable
    if (navigator.clipboard && typeof navigator.clipboard.read === "function") {
      try {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imgType = item.types.find((t) => t.startsWith("image/"));
          if (imgType) {
            const blob = await item.getType(imgType);
            if (blob) {
              await analyzeUiScreenshotFile(blob);
              return;
            }
          }
        }
        showUiScanPasteHint("剪贴板里还没有截图哦！先按 Win + Shift + S 框选目标软件界面，再点这里或按 Ctrl + V。");
        return;
      } catch {}
    }
    showUiScanPasteHint("未能读取剪贴板图片，请直接按 Ctrl + V 粘贴截图，或拖放图片到此处。");
  }

  async function analyzeUiScreenshotFile(file) {
    if (!file || (file.type && !file.type.startsWith("image/")) || state.uiScan.busy) return;
    try {
      const dataUrl = await compressImageFileToDataUrl(file, 1440, 0.88);
      await analyzeUiScreenshotDataUrl(dataUrl);
    } catch (err) {
      showUiScanPasteHint(`图片读取失败：${err?.message || String(err)}`);
    }
  }

  async function analyzeUiScreenshotDataUrl(dataUrl) {
    if (!dataUrl || state.uiScan.busy) return;
    state.uiScan.busy = true;
    const dropzone = document.getElementById("ui-scan-dropzone");
    const loadingEl = document.getElementById("ui-scan-loading");
    const previewEl = document.getElementById("ui-scan-preview-img");
    const resEl = document.getElementById("ui-scan-result");

    try {
      state.uiScan.lastImage = dataUrl;
      dropzone?.classList.add("hidden");
      resEl?.classList.add("hidden");
      if (previewEl) previewEl.src = dataUrl;
      loadingEl?.classList.remove("hidden");

      const res = await HostBridge.rpc("aiAnalyzeUiScreenshot", { imageDataUrl: dataUrl });
      loadingEl?.classList.add("hidden");
      state.uiScan.busy = false;

      if (!res || !res.ok) {
        if (resEl) {
          resEl.classList.remove("hidden");
          resEl.innerHTML = `
            <div class="scan-need-api-card">
              <div class="scan-need-api-title">暂未识别到有效文字</div>
              <div class="scan-need-api-desc">${escapeHtml(res?.error || "请确保截图清晰，或按 Win + Shift + S 重新框选软件界面后粘贴。")}</div>
              <div class="scan-footer-bar" style="width:100%">
                <button type="button" id="btn-scan-retry-pick" class="primary-btn">重新粘贴截图</button>
              </div>
            </div>
          `;
          document.getElementById("btn-scan-retry-pick")?.addEventListener("click", resetUiScanStage);
        }
        return;
      }

      if (res.engine === "local_ocr") {
        state.uiScan.lastResult = res;
        await renderLocalOcrScanResult(res);
      } else {
        state.uiScan.lastResult = res.data;
        renderUiScanResult(res.data);
      }
    } catch (err) {
      loadingEl?.classList.add("hidden");
      state.uiScan.busy = false;
      if (resEl) {
        resEl.classList.remove("hidden");
        resEl.innerHTML = `
          <div class="scan-need-api-card">
            <div class="scan-need-api-title">图片处理失败</div>
            <div class="scan-need-api-desc">${escapeHtml(err?.message || String(err))}</div>
            <button type="button" id="btn-scan-retry-pick" class="primary-btn">重新粘贴截图</button>
          </div>
        `;
        document.getElementById("btn-scan-retry-pick")?.addEventListener("click", resetUiScanStage);
      }
    }
  }

  // Built-in offline fallback dictionary for common desktop software UI labels
  const COMMON_UI_DICT = {
    "file": "文件菜单", "edit": "编辑菜单", "view": "视图 / 界面显示", "selection": "选择菜单",
    "go": "转到 / 导航", "run": "运行", "terminal": "终端 / 命令行", "window": "窗口菜单",
    "help": "帮助菜单", "tools": "工具菜单", "insert": "插入", "format": "格式",
    "settings": "设置", "preferences": "首选项 / 偏好设置", "general": "常规设置", "appearance": "外观主题",
    "theme": "主题", "language": "语言", "account": "账号", "profile": "配置文件 / 个人资料",
    "extensions": "扩展 / 插件", "plugins": "插件", "marketplace": "插件市场", "workspace": "工作区",
    "explorer": "资源管理器 / 文件树", "search": "搜索", "find": "查找", "replace": "替换",
    "source control": "源代码管理 (Git)", "debug": "调试", "build": "构建 / 编译", "compile": "编译",
    "deploy": "部署", "publish": "发布", "export": "导出", "import": "导入",
    "open": "打开", "open file": "打开文件", "open folder": "打开文件夹", "new": "新建",
    "new file": "新建文件", "new folder": "新建文件夹", "new window": "新建窗口", "close": "关闭",
    "save": "保存", "save as": "另存为", "save all": "全部保存", "auto save": "自动保存",
    "undo": "撤销", "redo": "重做", "cut": "剪切", "copy": "复制", "paste": "粘贴",
    "delete": "删除", "remove": "移除", "rename": "重命名", "duplicate": "复制一份",
    "select all": "全选", "clear": "清空", "reset": "重置", "restore": "恢复",
    "refresh": "刷新", "reload": "重新加载", "restart": "重启", "update": "更新",
    "install": "安装", "uninstall": "卸载", "enable": "启用", "disable": "禁用",
    "apply": "应用", "confirm": "确认", "cancel": "取消", "ok": "确定", "done": "完成",
    "next": "下一步", "back": "返回 / 上一步", "skip": "跳过", "continue": "继续",
    "start": "开始", "stop": "停止", "pause": "暂停", "resume": "继续", "retry": "重试",
    "preview": "预览", "render": "渲染", "layout": "布局", "properties": "属性面板",
    "inspector": "检查器 / 属性面板", "console": "控制台", "output": "输出面板", "problems": "问题 / 错误列表",
    "history": "历史记录", "timeline": "时间轴", "layers": "图层", "filters": "滤镜 / 筛选",
    "effects": "效果", "transform": "变换", "scale": "缩放", "rotate": "旋转", "move": "移动",
    "zoom": "缩放视图", "zoom in": "放大", "zoom out": "缩小", "fit": "适配窗口",
    "split": "拆分视图", "merge": "合并", "branch": "分支", "commit": "提交", "push": "推送",
    "pull": "拉取", "sync": "同步", "diff": "差异对比", "stash": "暂存",
    "toggle": "切换开关", "auto": "自动", "manual": "手动", "default": "默认", "custom": "自定义",
    "advanced": "高级设置", "security": "安全", "privacy": "隐私", "permissions": "权限",
    "network": "网络", "proxy": "代理", "shortcuts": "快捷键", "keybindings": "按键绑定",
    "notifications": "通知", "about": "关于", "version": "版本", "documentation": "文档",
    "feedback": "反馈", "sign in": "登录", "sign out": "退出登录", "login": "登录", "logout": "退出登录",
    "share": "分享", "download": "下载", "upload": "上传", "backup": "备份", "archive": "归档",
    "filter": "筛选", "sort": "排序", "group": "分组", "pin": "置顶 / 固定", "collapse": "折叠", "expand": "展开",
    "mode": "模式", "object mode": "物体模式", "edit mode": "编辑模式", "sculpt mode": "雕刻模式",
    "shading": "着色模式", "modeling": "建模", "animation": "动画", "compositing": "合成",
    "add": "添加", "mesh": "网格", "camera": "摄像机", "light": "灯光", "material": "材质", "texture": "纹理"
  };

  function matchLocalOcrPhrases(phrases) {
    const { map } = buildAllEntriesIndex(true);
    const matched = [];
    const unmatched = [];
    const seenKeys = new Set();

    (phrases || []).forEach((p) => {
      const raw = String(p?.text || "").trim();
      if (!raw) return;
      const clean = raw.replace(/[:：\.…]+$/, "").trim();
      const key = clean.toLowerCase();
      if (!key || seenKeys.has(key)) return;
      seenKeys.add(key);

      // 1. Direct lookup in full local vocabulary packs
      let hit = map.get(key);
      // 2. Try stripping trailing parenthetical or shortcut hints
      if (!hit) {
        const stripped = key.replace(/\s*\([^)]*\)\s*$/, "").trim();
        if (stripped && stripped !== key) hit = map.get(stripped);
      }

      if (hit) {
        matched.push({
          word: hit.word,
          shortcut: hit.shortcut || "",
          meaning: hit.meaning,
          category: hit._bookName || hit.category || "本地词库",
          bookId: hit.bookId || "custom",
          uiSection: hit.uiSection || "本地离线识图",
          uiLocation: hit.uiLocation || "Windows 离线 OCR"
        });
        return;
      }

      // 3. Lookup in built-in common UI dictionary
      if (COMMON_UI_DICT[key]) {
        matched.push({
          word: clean,
          shortcut: "",
          meaning: COMMON_UI_DICT[key],
          category: "通用软件界面词典",
          bookId: "custom",
          uiSection: "本地离线识图",
          uiLocation: "Windows 离线 OCR"
        });
        return;
      }

      // 4. Token-level partial match for 2-word phrases (e.g. "File Settings")
      const tokens = key.split(/\s+/).filter((t) => t.length >= 3);
      if (tokens.length >= 2 && tokens.length <= 4) {
        const parts = [];
        let hits = 0;
        tokens.forEach((tok) => {
          const eHit = map.get(tok);
          if (eHit) { parts.push(eHit.meaning.split(/[；;，,]/)[0]); hits++; }
          else if (COMMON_UI_DICT[tok]) { parts.push(COMMON_UI_DICT[tok]); hits++; }
        });
        if (hits === tokens.length && parts.length > 0) {
          matched.push({
            word: clean,
            shortcut: "",
            meaning: parts.join(" · "),
            category: "本地组合词匹配",
            bookId: "custom",
            uiSection: "本地离线识图",
            uiLocation: "Windows 离线 OCR"
          });
          return;
        }
      }

      // 5. Unmatched English phrase — keep for display, lookup, or adding to vocab
      unmatched.push({
        word: clean,
        shortcut: "",
        meaning: "",
        category: "未命中本地词典",
        bookId: "custom",
        uiSection: "本地离线识图",
        uiLocation: "Windows 离线 OCR"
      });
    });

    return { matched, unmatched };
  }

  async function renderLocalOcrScanResult(res) {
    const resEl = document.getElementById("ui-scan-result");
    if (!resEl) return;
    const phrases = Array.isArray(res?.phrases) ? res.phrases : [];
    const { matched, unmatched } = matchLocalOcrPhrases(phrases);
    const originalUnmatchedCount = unmatched.length;
    const manyUnmatched = originalUnmatchedCount > 3;

    // Automatically batch-translate unmatched English phrases/sentences via keyless C# FreeTranslateService
    const translatedExtras = [];
    const stillUnmatched = [];
    if (unmatched.length > 0) {
      const loadingEl = document.getElementById("ui-scan-loading");
      loadingEl?.classList.remove("hidden");
      try {
        const trRes = await HostBridge.rpc("freeTranslate", {
          texts: unmatched.map((x) => x.word),
          to: "zh-Hans"
        });
        const trList = trRes?.ok && Array.isArray(trRes.translations) ? trRes.translations : [];
        unmatched.forEach((it, idx) => {
          const zh = String(trList[idx] || "").trim();
          if (zh && zh.toLowerCase() !== it.word.toLowerCase()) {
            translatedExtras.push({
              ...it,
              meaning: zh,
              category: "免费整句翻译"
            });
          } else {
            stillUnmatched.push(it);
          }
        });
      } catch {
        stillUnmatched.push(...unmatched);
      } finally {
        loadingEl?.classList.add("hidden");
      }
    }

    const allWithMeaning = [...matched, ...translatedExtras];
    const totalCount = allWithMeaning.length + stillUnmatched.length;

    const bannerHtml = manyUnmatched
      ? `<div class="scan-ocr-banner warn">
           <span>当前为本地离线识字匹配${translatedExtras.length ? " + 免费整句翻译" : ""}，检测到部分未知按钮或长句；接入自己的视觉 AI 接口（或本地 Ollama）翻译会更准确完整 →</span>
           <button type="button" id="btn-ocr-goto-api" class="scan-ocr-config-link">[前往配置]</button>
         </div>`
      : `<div class="scan-ocr-banner subtle">
           <span>当前使用 Windows 本地离线 OCR${translatedExtras.length ? " + 免费基础翻译" : " 识别"}</span>
           <button type="button" id="btn-ocr-goto-api" class="scan-ocr-config-link">[配置视觉 AI 解锁深度解析]</button>
         </div>`;

    const matchedRows = matched.map((it, idx) => `
      <div class="scan-item-row">
        <div class="scan-item-left">
          <div class="scan-item-top">
            <span class="scan-item-word">${escapeHtml(it.word)}</span>
            ${it.shortcut ? `<kbd class="atlas-item-kbd">${escapeHtml(it.shortcut)}</kbd>` : ""}
          </div>
          <div class="scan-item-meaning">${escapeHtml(it.meaning)}</div>
        </div>
        <div class="scan-item-btns">
          <button type="button" class="scan-mini-btn" data-ocr-speak="${escapeHtml(it.word)}" title="发音">🔊</button>
          <button type="button" class="scan-mini-btn" data-ocr-add-matched="${idx}">+ 生词本</button>
        </div>
      </div>
    `).join("");

    const translatedRows = translatedExtras.map((it, idx) => `
      <div class="scan-item-row scan-para-row">
        <div class="scan-item-left">
          <div class="scan-item-top">
            <span class="scan-item-word">${escapeHtml(it.word)}</span>
          </div>
          <div class="scan-item-meaning">${escapeHtml(it.meaning)}</div>
        </div>
        <div class="scan-item-btns">
          <button type="button" class="scan-mini-btn scan-speak-btn" data-ocr-speak-zh="${idx}" title="朗读中文译文">🔊</button>
          <button type="button" class="scan-mini-btn scan-copy-btn" data-ocr-copy-zh="${idx}" title="复制译文">
            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>
          </button>
        </div>
      </div>
    `).join("");

    const unmatchedRows = stillUnmatched.map((it, idx) => `
      <div class="scan-item-row unmatched">
        <div class="scan-item-left">
          <div class="scan-item-top">
            <span class="scan-item-word">${escapeHtml(it.word)}</span>
            <span class="scan-unmatched-badge">待查</span>
          </div>
        </div>
        <div class="scan-item-btns">
          <button type="button" class="scan-mini-btn" data-ocr-speak="${escapeHtml(it.word)}" title="发音">🔊</button>
          <button type="button" class="scan-mini-btn" data-ocr-lookup="${escapeHtml(it.word)}" title="去翻译查词">查词</button>
          <button type="button" class="scan-mini-btn" data-ocr-add-unmatched="${idx}">+ 收入</button>
        </div>
      </div>
    `).join("");

    resEl.classList.remove("hidden");
    resEl.innerHTML = `
      ${bannerHtml}
      <div class="scan-header-card">
        <div>
          <div class="scan-header-title">离线 OCR 界面识字与翻译结果</div>
          <div class="scan-header-sub">共识别 ${totalCount} 项 · 词库命中 ${matched.length} 项${translatedExtras.length ? ` · 整句翻译 ${translatedExtras.length} 项` : ""}${stillUnmatched.length ? ` · 待查 ${stillUnmatched.length} 项` : ""}</div>
        </div>
        <button type="button" id="btn-scan-again" class="scan-mini-btn">重新识图</button>
      </div>
      ${matched.length ? `
        <div class="scan-section-card">
          <div class="scan-section-title">本地专业词库命中 (${matched.length})</div>
          ${matchedRows}
        </div>
      ` : ""}
      ${translatedExtras.length ? `
        <div class="scan-section-card">
          <div class="scan-section-title">整句与段落翻译 (${translatedExtras.length})</div>
          ${translatedRows}
        </div>
      ` : ""}
      ${stillUnmatched.length ? `
        <div class="scan-section-card">
          <div class="scan-section-title">其他识别到的英文 (${stillUnmatched.length})</div>
          ${unmatchedRows}
        </div>
      ` : ""}
      ${totalCount === 0 ? `<div class="empty-state">未在截图中识别到英文文字，请重新框选包含英文按钮或句子的界面区域。</div>` : ""}
      ${matched.length > 0 ? `
        <div class="scan-footer-bar">
          <button type="button" id="btn-ocr-import-quiz" class="primary-btn">全部导入词库并开始抽查 (${matched.length})</button>
        </div>
      ` : ""}
    `;

    // Prewarm Chinese TTS for translated paragraphs so clicking 🔊 plays instantly
    if (translatedExtras.length > 0 && typeof VoiceEngine.prewarm === "function") {
      VoiceEngine.prewarm(translatedExtras.slice(0, 6).map((x) => x.meaning), state.settings.voice);
    }

    document.getElementById("btn-ocr-goto-api")?.addEventListener("click", () => HostBridge.openSettings("api", null));
    document.getElementById("btn-scan-again")?.addEventListener("click", resetUiScanStage);
    resEl.querySelectorAll("[data-ocr-speak]").forEach((btn) => {
      btn.addEventListener("click", () => speakWithButtonFeedback(btn, btn.dataset.ocrSpeak));
    });
    resEl.querySelectorAll("[data-ocr-speak-zh]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = translatedExtras[Number(btn.dataset.ocrSpeakZh)];
        if (item?.meaning) speakWithButtonFeedback(btn, item.meaning);
      });
    });
    resEl.querySelectorAll("[data-ocr-copy-zh]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        btn.blur();
        const item = translatedExtras[Number(btn.dataset.ocrCopyZh)];
        if (!item?.meaning) return;
        try { await navigator.clipboard.writeText(item.meaning); } catch {}
        const orig = btn.innerHTML;
        btn.textContent = "✓";
        btn.classList.add("saved");
        setTimeout(() => {
          btn.innerHTML = orig;
          btn.classList.remove("saved");
        }, 1200);
      });
    });
    resEl.querySelectorAll("[data-ocr-lookup]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const text = btn.dataset.ocrLookup;
        if (!text) return;
        setChatMode("translate");
        const input = document.getElementById("chat-input");
        if (input) {
          input.value = text;
          sendChatOrTranslate();
        }
      });
    });
    resEl.querySelectorAll("[data-ocr-add-matched]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const item = matched[Number(btn.dataset.ocrAddMatched)];
        if (!item) return;
        addOrUpdateWeakWord({ ...item, source: "local_ocr" });
        await saveWeakWords();
        btn.textContent = "已收入 ✓";
        btn.classList.add("saved");
        btn.disabled = true;
      });
    });
    resEl.querySelectorAll("[data-ocr-add-translated]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const item = translatedExtras[Number(btn.dataset.ocrAddTranslated)];
        if (!item) return;
        addOrUpdateWeakWord({ ...item, source: "local_ocr_translate" });
        await saveWeakWords();
        btn.textContent = "已收入 ✓";
        btn.classList.add("saved");
        btn.disabled = true;
      });
    });
    resEl.querySelectorAll("[data-ocr-add-unmatched]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const item = stillUnmatched[Number(btn.dataset.ocrAddUnmatched)];
        if (!item) return;
        addOrUpdateWeakWord({ ...item, meaning: "（截图待补充释义）", source: "local_ocr" });
        await saveWeakWords();
        btn.textContent = "已收入 ✓";
        btn.classList.add("saved");
        btn.disabled = true;
      });
    });

    document.getElementById("btn-ocr-import-quiz")?.addEventListener("click", async () => {
      const btn = document.getElementById("btn-ocr-import-quiz");
      if (btn) { btn.disabled = true; btn.textContent = "正在导入词库..."; }
      try {
        const packId = "ui_scan_pack";
        const existingPack = (state.knowledgePacks || []).find((p) => p.id === packId);
        const existingEntries = existingPack ? [...(existingPack.entries || [])] : [];
        const existingKeys = new Set(existingEntries.map((e) => `${(e.word || "").toLowerCase()}::${e.uiSection || ""}`));
        const sectionTitle = "离线 OCR · 截图界面";
        matched.forEach((it) => {
          const k = `${it.word.toLowerCase()}::${sectionTitle}`;
          if (!existingKeys.has(k)) {
            existingEntries.push({
              id: `ocr_${Math.random().toString(36).slice(2, 9)}`,
              bookId: "custom",
              word: it.word,
              meaning: it.meaning,
              shortcut: it.shortcut,
              category: it.category,
              uiSection: sectionTitle,
              uiLocation: it.uiLocation,
              level: "UI"
            });
            existingKeys.add(k);
          }
        });
        const packToSave = {
          id: packId,
          bookId: "custom",
          name: "📷 截图识界面词库",
          description: "由「识图」自动提取并归档的软件界面按钮，可在场景图鉴中按界面复习。",
          level: "UI",
          enabled: true,
          isBuiltIn: false,
          entries: existingEntries
        };
        const saveRes = await HostBridge.rpc("saveKnowledgePack", packToSave);
        if (saveRes?.knowledgePacks) state.knowledgePacks = saveRes.knowledgePacks;
        else {
          const idx = state.knowledgePacks.findIndex((p) => p.id === packId);
          if (idx >= 0) state.knowledgePacks[idx] = packToSave;
          else state.knowledgePacks.push(packToSave);
        }
        const { byBook } = buildAllEntriesIndex(true);
        launchQuizSession(matched, "custom", byBook.all, { isWarmup: false });
      } catch {
        if (btn) { btn.disabled = false; btn.textContent = "导入失败，点击重试"; }
      }
    });
  }

  function renderUiScanResult(data) {
    const resEl = document.getElementById("ui-scan-result");
    if (!resEl || !data) return;
    const software = data.software || "桌面软件";
    const screenTitle = data.screenTitle || `${software} · 截图界面`;
    const sections = Array.isArray(data.sections) ? data.sections : [];
    const flatItems = [];
    sections.forEach((sec) => {
      const secName = sec.sectionName || "主要按钮";
      (sec.items || []).forEach((it) => {
        if (!it || !it.word || !it.meaning) return;
        flatItems.push({
          word: String(it.word).trim(),
          shortcut: String(it.shortcut || "").trim(),
          meaning: String(it.meaning).trim(),
          category: secName,
          uiSection: screenTitle,
          uiLocation: `${software} · ${secName}`,
          bookId: "custom",
          level: "UI"
        });
      });
    });

    resEl.classList.remove("hidden");
    let itemIdx = 0;
    const sectionsHtml = sections.map((sec) => {
      const rows = (sec.items || []).filter((it) => it && it.word && it.meaning).map((it) => {
        const idx = itemIdx++;
        return `
          <div class="scan-item-row">
            <div class="scan-item-left">
              <div class="scan-item-top">
                <span class="scan-item-word">${escapeHtml(it.word)}</span>
                ${it.shortcut ? `<kbd class="atlas-item-kbd">${escapeHtml(it.shortcut)}</kbd>` : ""}
              </div>
              <div class="scan-item-meaning">${escapeHtml(it.meaning)}</div>
            </div>
            <div class="scan-item-btns">
              <button type="button" class="scan-mini-btn" data-scan-speak="${escapeHtml(it.word)}" title="发音">🔊</button>
              <button type="button" class="scan-mini-btn" data-scan-add="${idx}">+ 收入词库</button>
            </div>
          </div>
        `;
      }).join("");
      if (!rows) return "";
      return `
        <div class="scan-section-card">
          <div class="scan-section-title">${escapeHtml(sec.sectionName || "界面区域")}</div>
          ${rows}
        </div>
      `;
    }).join("");

    resEl.innerHTML = `
      <div class="scan-header-card">
        <div>
          <div class="scan-header-title">🖥️ ${escapeHtml(screenTitle)}</div>
          <div class="scan-header-sub">识别到 ${flatItems.length} 个英文按钮 · 点击 🔊 跟读或一键导入抽查</div>
        </div>
        <button type="button" id="btn-scan-again" class="scan-mini-btn">重新识图</button>
      </div>
      ${sectionsHtml || `<div class="empty-state">未提取到明显的英文按钮，请换一张更清晰的软件界面截图。</div>`}
      ${flatItems.length > 0 ? `
        <div class="scan-footer-bar">
          <button type="button" id="btn-scan-import-quiz" class="primary-btn">全部导入词库并开始抽查 (${flatItems.length})</button>
        </div>
      ` : ""}
    `;

    document.getElementById("btn-scan-again")?.addEventListener("click", resetUiScanStage);
    resEl.querySelectorAll("[data-scan-speak]").forEach((btn) => {
      btn.addEventListener("click", () => VoiceEngine.speak(btn.dataset.scanSpeak, state.settings.voice));
    });
    resEl.querySelectorAll("[data-scan-add]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const item = flatItems[Number(btn.dataset.scanAdd)];
        if (!item) return;
        addOrUpdateWeakWord({ ...item, source: "ui_scan" });
        await saveWeakWords();
        btn.textContent = "已收入 ✓";
        btn.classList.add("saved");
        btn.disabled = true;
      });
    });

    document.getElementById("btn-scan-import-quiz")?.addEventListener("click", async () => {
      const btn = document.getElementById("btn-scan-import-quiz");
      if (btn) { btn.disabled = true; btn.textContent = "正在导入词库..."; }
      try {
        const packId = "ui_scan_pack";
        const existingPack = (state.knowledgePacks || []).find((p) => p.id === packId);
        const existingEntries = existingPack ? [...(existingPack.entries || [])] : [];
        const existingKeys = new Set(existingEntries.map((e) => `${(e.word || "").toLowerCase()}::${e.uiSection || ""}`));
        flatItems.forEach((it) => {
          const k = `${it.word.toLowerCase()}::${it.uiSection}`;
          if (!existingKeys.has(k)) {
            existingEntries.push({
              id: `scan_${Math.random().toString(36).slice(2, 9)}`,
              bookId: "custom",
              word: it.word,
              meaning: it.meaning,
              shortcut: it.shortcut,
              category: it.category,
              uiSection: it.uiSection,
              uiLocation: it.uiLocation,
              level: "UI"
            });
            existingKeys.add(k);
          }
        });
        const packToSave = {
          id: packId,
          bookId: "custom",
          name: "📷 截图识界面词库",
          description: "由「截图识界面」自动提取并归档的软件界面按钮，可在场景图鉴中按界面复习。",
          level: "UI",
          enabled: true,
          isBuiltIn: false,
          entries: existingEntries
        };
        const saveRes = await HostBridge.rpc("saveKnowledgePack", packToSave);
        if (saveRes?.knowledgePacks) state.knowledgePacks = saveRes.knowledgePacks;
        else {
          const idx = state.knowledgePacks.findIndex((p) => p.id === packId);
          if (idx >= 0) state.knowledgePacks[idx] = packToSave;
          else state.knowledgePacks.push(packToSave);
        }
        const { byBook } = buildAllEntriesIndex(true);
        launchQuizSession(flatItems, "custom", byBook.all, { isWarmup: false });
      } catch (err) {
        if (btn) { btn.disabled = false; btn.textContent = `导入失败，点击重试`; }
      }
    });
  }

  function addOrUpdateWeakWord(entry) {
    const key = entry.word.trim().toLowerCase();
    const existing = state.weakWords.find((w) => w.word.trim().toLowerCase() === key);
    if (existing) {
      existing.wrongCount = (existing.wrongCount || 0) + 1;
      existing.mastered = false;
      if (!existing.bookId && entry.bookId) existing.bookId = entry.bookId;
      if (!existing.pos && entry.pos) existing.pos = entry.pos;
      if (!existing.meaning && entry.meaning) existing.meaning = entry.meaning;
      if (!existing.phonetic && entry.phonetic) existing.phonetic = entry.phonetic;
      if (!existing.category && entry.category) existing.category = entry.category;
      if (!existing.shortcut && entry.shortcut) existing.shortcut = entry.shortcut;
      if (!existing.example && entry.example) existing.example = entry.example;
      if (!existing.exampleZh && entry.exampleZh) existing.exampleZh = entry.exampleZh;
    } else {
      state.weakWords.unshift({
        id: Math.random().toString(36).slice(2, 10),
        bookId: entry.bookId || "",
        word: entry.word.trim(),
        phonetic: entry.phonetic || "",
        pos: entry.pos || "",
        meaning: entry.meaning || "",
        category: entry.category || "",
        shortcut: entry.shortcut || "",
        example: entry.example || "",
        exampleZh: entry.exampleZh || "",
        level: entry.level || state.settings.englishLevel,
        wrongCount: 1,
        correctCount: 0,
        mastered: false,
        source: entry.source || "manual",
        addedAt: new Date().toISOString(),
        lastReviewedAt: ""
      });
    }
    saveWeakWords();
  }

  function collectVocabItemsForBook(bookId) {
    if (bookId === "daily") {
      ensureDailyActivePool(false);
      const { map } = buildAllEntriesIndex();
      const vp = state.vocabProgress || normalizeVocabProgress(null);
      const out = [];
      const seen = new Set();
      // 1. Today's unlocked Daily Active Pool in unlock order
      for (const k of vp.dailyQueue || []) {
        const e = map.get(k);
        if (!e || seen.has(k)) continue;
        seen.add(k);
        out.push({ ...e, _isWeakRow: false });
      }
      // 2. Also include any due reviews from previous days so the user sees everything active today
      const now = Date.now();
      Object.values(vp.items || {}).forEach((p) => {
        if (!p || seen.has(p.key)) return;
        if ((p.status === "learning" || p.status === "reviewing") && (Number(p.nextReviewAt) || 0) <= now) {
          const e = map.get(p.key);
          if (e) {
            seen.add(p.key);
            out.push({ ...e, _isWeakRow: false });
          }
        }
      });
      return out;
    }

    if (bookId === "weak") {
      const filter = document.getElementById("weak-filter")?.value || "unmastered";
      return (state.weakWords || [])
        .filter((w) => {
          if (filter === "unmastered" && w.mastered) return false;
          if (filter === "mastered" && !w.mastered) return false;
          return true;
        })
        .map((w) => ({ ...w, _isWeakRow: true }));
    }

    const enabledSet = new Set(getEnabledBooks());
    const packs = bookId === "all"
      ? (state.knowledgePacks || []).filter((p) => !ALL_BUILTIN_BOOKS.includes(p.id) || enabledSet.has(p.id))
      : (state.knowledgePacks || []).filter((p) => p.id === bookId || p.bookId === bookId);

    const out = [];
    packs.forEach((pack) => {
      const bId = pack.bookId || pack.id;
      const bName = pack.name || getBookDisplayName(bId);
      (pack.entries || []).forEach((e) => {
        if (!e || !e.word) return;
        out.push({
          ...e,
          bookId: e.bookId || bId,
          _bookName: bName,
          pos: e.pos || e.partOfSpeech || "",
          _isWeakRow: false
        });
      });
    });
    return out;
  }

  function createVocabCardElement(item, weakKeySet) {
    const card = document.createElement("div");
    const isWeakRow = !!item._isWeakRow;
    const key = (item.word || "").trim().toLowerCase();
    const alreadyInWeak = weakKeySet.has(key);
    card.className = `word-item-card${isWeakRow && item.mastered ? " mastered" : ""}`;

    const bookId = item.bookId || "";
    const showBookTag = vocabView.book === "all" || vocabView.book === "daily" || (isWeakRow && ALL_BUILTIN_BOOKS.includes(bookId));
    const bookTagText = bookId === "blender"
      ? "Blender 3D"
      : bookId === "antigravity"
      ? "Antigravity"
      : bookId === "dev_compiler"
      ? "编程与编译"
      : bookId === "toefl"
      ? "托福 TOEFL"
      : (item._bookName || "");
    const bookTagCls = bookId === "blender"
      ? "word-book-tag blender"
      : bookId === "antigravity"
      ? "word-book-tag antigravity"
      : bookId === "dev_compiler"
      ? "word-book-tag dev_compiler"
      : "word-book-tag";

    const prog = getWordProgress(item.word);
    const srsStatus = prog?.status || "unseen";
    const srsLabel = srsStatus === "mastered"
      ? "已掌握"
      : srsStatus === "reviewing"
      ? `巩固中 · 连对 ${prog.streak || 0}${prog.nextReviewAt ? ` · ${formatRelativeReviewTime(prog.nextReviewAt)}` : ""}`
      : srsStatus === "learning"
      ? `在学${prog.nextReviewAt ? ` · ${formatRelativeReviewTime(prog.nextReviewAt)}` : ""}`
      : "待投喂";

    const tagsHtml = [];
    if (showBookTag && bookTagText) {
      tagsHtml.push(`<span class="${bookTagCls}">${escapeHtml(bookTagText)}</span>`);
    }
    if (vocabView.book === "daily" || prog) {
      tagsHtml.push(`<span class="srs-pill ${srsStatus}">${escapeHtml(srsLabel)}</span>`);
    }
    if (item.category) {
      tagsHtml.push(`<span class="word-cat-tag">${escapeHtml(item.category)}</span>`);
    }
    if (isWeakRow) {
      tagsHtml.push(`<span class="word-cat-tag">错 ${item.wrongCount || 0} / 对 ${item.correctCount || 0}</span>`);
    }

    const isSoftCard = bookId === "blender" || bookId === "antigravity" || (bookId === "dev_compiler" && !!item.shortcut);
    card.innerHTML = `
      <div class="word-card-body">
        <div class="word-main">
          <span>${escapeHtml(item.word)}</span>
          ${item.shortcut ? `<kbd class="word-kbd" title="快捷键 / 命令">${escapeHtml(item.shortcut)}</kbd>` : ""}
          ${!isSoftCard && item.pos ? `<span class="word-pos-tag">${escapeHtml(item.pos)}</span>` : ""}
          ${!isSoftCard && item.phonetic ? `<span class="phonetic">${escapeHtml(item.phonetic)}</span>` : ""}
        </div>
        ${item.uiLocation ? `<div class="ui-loc-badge">📍 ${escapeHtml(item.uiLocation)}</div>` : ""}
        <div class="word-meta">${escapeHtml(item.meaning || "")}</div>
        ${tagsHtml.length ? `<div class="word-tags-row">${tagsHtml.join("")}</div>` : ""}
        ${item.example ? `<div class="word-example">"${escapeHtml(item.example)}"</div>` : ""}
        ${item.exampleZh ? `<div class="word-example-zh">${escapeHtml(item.exampleZh)}</div>` : ""}
      </div>
      <div class="word-actions">
        <button type="button" class="mini-tag-btn" data-say title="朗读">${SPEAKER_SVG}</button>
        ${isWeakRow
          ? `<button type="button" class="mini-tag-btn" data-toggle>${item.mastered ? "恢复复习" : "已掌握"}</button>
             <button type="button" class="mini-tag-btn danger" data-del>删除</button>`
          : `<button type="button" class="mini-tag-btn" data-collect ${alreadyInWeak ? "disabled" : ""}>${alreadyInWeak ? "✓ 已收藏" : "+ 生词本"}</button>`}
      </div>
    `;

    card.querySelector("[data-say]").onclick = () => VoiceEngine.speak(item.word, state.settings.voice);

    if (isWeakRow) {
      const targetWeak = state.weakWords.find((w) => w.id === item.id);
      card.querySelector("[data-toggle]").onclick = () => {
        if (!targetWeak) return;
        targetWeak.mastered = !targetWeak.mastered;
        saveWeakWords();
        renderWeakWordsList();
        updateWordsSidebarSummary();
      };
      card.querySelector("[data-del]").onclick = () => {
        state.weakWords = state.weakWords.filter((x) => x.id !== item.id);
        saveWeakWords();
        renderWeakWordsList();
        updateWordsSidebarSummary();
      };
    } else {
      const collectBtn = card.querySelector("[data-collect]");
      if (collectBtn && !alreadyInWeak) {
        collectBtn.onclick = () => {
          addOrUpdateWeakWord({
            bookId: item.bookId || "",
            word: item.word,
            phonetic: item.phonetic || "",
            pos: item.pos || "",
            meaning: item.meaning || "",
            category: item.category || "",
            shortcut: item.shortcut || "",
            example: item.example || "",
            exampleZh: item.exampleZh || "",
            level: item.level || "TOEFL",
            source: "vocab"
          });
          collectBtn.textContent = "✓ 已收藏";
          collectBtn.disabled = true;
          updateWordsSidebarSummary();
        };
      }
    }

    return card;
  }

  function updateVocabPaginationBar() {
    const bar = document.getElementById("vocab-more-bar");
    const info = document.getElementById("vocab-count-info");
    const btn = document.getElementById("btn-vocab-load-more");
    if (!bar || !info || !btn) return;
    const total = vocabView.filtered.length;
    const shown = vocabView.renderedCount;
    if (total === 0) {
      bar.classList.add("hidden");
      return;
    }
    bar.classList.remove("hidden");
    const remain = Math.max(0, total - shown);
    info.textContent = remain > 0
      ? `已显示 ${shown} / 共 ${total} 词（向下滚动或点击加载更多）`
      : `已显示全部 ${total} 词`;
    btn.classList.toggle("hidden", remain <= 0);
    if (remain > 0) {
      btn.textContent = `加载更多 (+${Math.min(VOCAB_PAGE_SIZE, remain)})`;
    }
  }

  function appendNextVocabPage() {
    const list = document.getElementById("weak-words-list");
    if (!list) return;
    if (vocabView.renderedCount >= vocabView.filtered.length) {
      updateVocabPaginationBar();
      return;
    }
    const weakKeySet = new Set((state.weakWords || []).map((w) => (w.word || "").trim().toLowerCase()));
    const slice = vocabView.filtered.slice(vocabView.renderedCount, vocabView.renderedCount + VOCAB_PAGE_SIZE);
    const frag = document.createDocumentFragment();
    slice.forEach((item) => frag.appendChild(createVocabCardElement(item, weakKeySet)));
    list.appendChild(frag);
    vocabView.renderedCount += slice.length;
    updateVocabPaginationBar();
  }

  function renderWeakWordsList() {
    const list = document.getElementById("weak-words-list");
    if (!list) return;
    const q = (document.getElementById("weak-search")?.value || "").trim().toLowerCase();
    const rawItems = collectVocabItemsForBook(vocabView.book);

    vocabView.filtered = q
      ? rawItems.filter((w) =>
          (w.word || "").toLowerCase().includes(q) ||
          (w.meaning || "").toLowerCase().includes(q) ||
          (w.category || "").toLowerCase().includes(q) ||
          (w.shortcut || "").toLowerCase().includes(q) ||
          (w.example || "").toLowerCase().includes(q)
        )
      : rawItems;
    vocabView.renderedCount = 0;
    list.innerHTML = "";

    if (!vocabView.filtered.length) {
      const emptyMsg = vocabView.book === "weak"
        ? "暂无个人生词记录。Quiz 答错的托福 / Blender / Antigravity 词条，或词表中点击「+ 生词本」的单词都会自动收录在这里！"
        : "未搜索到匹配的词条，可尝试清空搜索词或点击「导入 JSON 词库」扩充词表。";
      list.innerHTML = `<div class="word-meta" style="text-align:center;padding:24px;">${emptyMsg}</div>`;
      updateVocabPaginationBar();
      updateWordsSidebarSummary();
      return;
    }

    appendNextVocabPage();
    if (typeof VoiceEngine.prewarm === "function") {
      VoiceEngine.prewarm(vocabView.filtered.slice(0, 6).map((x) => x.word), state.settings.voice);
    }
    updateWordsSidebarSummary();
  }

  async function saveCustomKnowledgePack() {
    const name = document.getElementById("pack-name").value.trim();
    const level = document.getElementById("pack-level").value;
    const desc = document.getElementById("pack-desc").value.trim();
    const raw = document.getElementById("pack-bulk-text").value.trim();
    if (!name || !raw) return;

    const entries = parseBulkKnowledge(raw, level);
    if (!entries.length) {
      showBubble("Couldn't parse any words from your input!", "未解析到有效词条，请检查格式（JSON 数组或竖线分隔文本）。", { badge: "Import" });
      return;
    }

    const packId = `custom_${Date.now().toString(36)}`;
    const pack = {
      id: packId,
      bookId: packId,
      name,
      description: desc || `自定义词库（${entries.length} 条）`,
      level,
      category: "custom",
      builtIn: false,
      enabled: true,
      entries
    };

    const res = await HostBridge.rpc("saveKnowledgePack", pack);
    if (res && res.packs) state.knowledgePacks = res.packs;
    document.getElementById("pack-name").value = "";
    document.getElementById("pack-desc").value = "";
    document.getElementById("pack-bulk-text").value = "";
    document.getElementById("import-pack-form").classList.add("hidden");
    populateQuizPackDropdown();
    renderKnowledgePacksList();
    renderWeakWordsList();
    maybeAutoCloudSync();
    showBubble(`Added "${name}" with ${entries.length} items!`, `词库包「${name}」已保存（共 ${entries.length} 词）！`, { badge: "Vocab+" });
  }

  function parseBulkKnowledge(raw, defaultLevel) {
    // Try JSON array or object with entries first (supports full TOEFL / Blender schema!)
    if (raw.startsWith("[") || raw.startsWith("{")) {
      try {
        const parsed = JSON.parse(raw);
        const arr = Array.isArray(parsed) ? parsed : (parsed.entries || parsed.words || []);
        return arr
          .filter((x) => x && (x.word || x.term))
          .map((x, idx) => {
            const pos = String(x.pos || x.partOfSpeech || "").trim();
            return {
              id: String(x.id || "").trim(),
              bookId: String(x.bookId || "").trim(),
              word: String(x.word || x.term).trim(),
              phonetic: String(x.phonetic || x.ipa || "").trim(),
              pos,
              partOfSpeech: pos,
              meaning: String(x.meaning || x.translation || x.zh || "").trim(),
              category: String(x.category || x.module || x.topic || "").trim(),
              shortcut: String(x.shortcut || x.hotkey || "").trim(),
              example: String(x.example || x.sentence || "").trim(),
              exampleZh: String(x.exampleZh || x.example_zh || "").trim(),
              level: String(x.level || defaultLevel || "TOEFL").trim(),
              tags: Array.isArray(x.tags) ? x.tags : []
            };
          });
      } catch { }
    }

    // Parse line-by-line (supports | , \t separated: word | meaning | phonetic | example | category | shortcut)
    const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const out = [];
    for (const line of lines) {
      const sep = line.includes("|") ? "|" : (line.includes("\t") ? "\t" : ",");
      const parts = line.split(sep).map((p) => p.trim());
      if (parts.length >= 2 && parts[0]) {
        out.push({
          id: "",
          bookId: "",
          word: parts[0],
          meaning: parts[1],
          phonetic: parts[2] || "",
          pos: "",
          partOfSpeech: "",
          example: parts[3] || "",
          exampleZh: "",
          category: parts[4] || "",
          shortcut: parts[5] || "",
          level: defaultLevel || "TOEFL",
          tags: []
        });
      }
    }
    return out;
  }

  function renderKnowledgePacksList() {
    const list = document.getElementById("knowledge-packs-list");
    if (!list) return;
    list.innerHTML = "";
    const enabledSet = new Set(getEnabledBooks());
    const packMap = new Map();
    (state.knowledgePacks || []).forEach((p) => {
      packMap.set(normalizeBookId(p.id || p.bookId), p);
    });

    const appendGroup = (title, packs) => {
      if (!packs.length) return;
      const heading = document.createElement("div");
      heading.className = "book-drawer-group-title";
      heading.style.margin = "10px 0 6px";
      heading.textContent = title;
      list.appendChild(heading);

      packs.forEach((pack) => {
        const bId = normalizeBookId(pack.id || pack.bookId);
        const isBuiltIn = ALL_BUILTIN_BOOKS.includes(bId);
        const isOn = isBuiltIn ? enabledSet.has(bId) : pack.enabled !== false;
        const count = pack.entryCount || (pack.entries || []).length;
        const memTag = isBuiltIn
          ? (isOn && !pack.lazyUnloaded
              ? '<span class="mini-tag-btn" style="color:var(--accent);border-color:var(--accent);">已加载</span>'
              : '<span class="mini-tag-btn" style="opacity:0.72;">未加载 · 0 内存</span>')
          : '<span class="mini-tag-btn">自定义</span>';

        const card = document.createElement("div");
        card.className = "pack-card";
        card.innerHTML = `
          <div>
            <div class="word-main">${escapeHtml(pack.name)} <span class="level-pill">${escapeHtml(pack.level || "")}</span> ${memTag}</div>
            <div class="word-meta">${escapeHtml(pack.description || "")} · 共 ${count.toLocaleString()} 词</div>
          </div>
          <div class="word-actions">
            <label style="font-size:12px;color:var(--text-secondary);display:inline-flex;align-items:center;gap:7px;cursor:pointer;">
              <span>${isBuiltIn ? "启用词书" : "参与测验"}</span>
              <span class="s-switch"><input type="checkbox" ${isOn ? "checked" : ""} data-enable /><span class="s-switch-track"></span></span>
            </label>
            ${!pack.builtIn ? `<button class="mini-tag-btn danger" data-del>删除</button>` : ""}
          </div>
        `;
        card.querySelector("[data-enable]").onchange = async (ev) => {
          const checked = ev.target.checked;
          if (isBuiltIn) {
            let nextEnabled = getEnabledBooks().filter((id) => id !== bId);
            if (checked) {
              nextEnabled.push(bId);
            } else if (nextEnabled.length === 0) {
              ev.target.checked = true;
              return;
            }
            state.settings.enabledBooks = nextEnabled;
            state.settings.dailyFocusBooks = [...nextEnabled];
            state.settings.quizPackId = nextEnabled.length === 1 ? nextEnabled[0] : "all";
            if (checked) {
              await ensureBookLoaded(bId);
            } else {
              unloadDisabledBuiltInPacks(nextEnabled);
            }
            applyEnabledBooksVisibility();
            renderDailyFocusBooksUI();
            populateQuizPackDropdown();
            rebuildUntaughtDailyQueue();
            renderWeakWordsList();
            renderKnowledgePacksList();
            autoSaveSettings();
          } else {
            pack.enabled = checked;
            await HostBridge.rpc("saveKnowledgePack", pack);
            updateWordsSidebarSummary();
          }
        };
        const delBtn = card.querySelector("[data-del]");
        if (delBtn) {
          delBtn.onclick = async () => {
            const res = await HostBridge.rpc("deleteKnowledgePack", { id: pack.id });
            if (res && res.packs) state.knowledgePacks = res.packs;
            renderKnowledgePacksList();
          };
        }
        list.appendChild(card);
      });
    };

    BOOK_GROUPS.forEach((grp) => {
      const grpPacks = grp.books.map((id) => packMap.get(id)).filter(Boolean);
      appendGroup(grp.title, grpPacks);
    });

    const customPacks = (state.knowledgePacks || []).filter((p) => !ALL_BUILTIN_BOOKS.includes(normalizeBookId(p.id || p.bookId)));
    if (customPacks.length > 0) {
      appendGroup("自定义导入词库", customPacks);
    }

    updateWordsSidebarSummary();
  }

  function renderStatsDashboard() {
    const s = state.stats;
    const st = getDailyProgressStats("all");
    const learnedTotal = Object.values(state.vocabProgress?.items || {}).filter((p) => p && p.status !== "unseen").length;
    const acc = (s.totalQuizCorrect + s.totalQuizWrong) > 0
      ? Math.round((s.totalQuizCorrect * 100) / (s.totalQuizCorrect + s.totalQuizWrong)) + "%"
      : "—";
    const unmastered = state.weakWords.filter((w) => !w.mastered).length;
    const totalKnowledge = state.knowledgePacks.reduce((acc2, p) => acc2 + (p.entryCount || p.entries?.length || 0), 0);

    document.getElementById("stats-dashboard").innerHTML = `
      <div class="stat-card"><div class="stat-value">${st.taughtToday} / ${st.goal}</div><div class="stat-label">今日已完成词数</div></div>
      <div class="stat-card"><div class="stat-value">${s.streakDays || 0} 天</div><div class="stat-label">连续学习天数</div></div>
      <div class="stat-card"><div class="stat-value">${learnedTotal}</div><div class="stat-label">累计已学词数</div></div>
      <div class="stat-card"><div class="stat-value">${s.quizzesCompleted || 0}</div><div class="stat-label">完成测验次数</div></div>
      <div class="stat-card"><div class="stat-value">${acc}</div><div class="stat-label">测验正确率</div></div>
      <div class="stat-card"><div class="stat-value">${unmastered}</div><div class="stat-label">待巩固生词</div></div>
      <div class="stat-card"><div class="stat-value">${s.messagesSent || 0}</div><div class="stat-label">英语对话轮数</div></div>
      <div class="stat-card"><div class="stat-value">${s.translationsDone || 0}</div><div class="stat-label">英文翻译次数</div></div>
      <div class="stat-card"><div class="stat-value">${totalKnowledge}</div><div class="stat-label">知识库总词条</div></div>
    `;
  }

  // ==================== SETTINGS & CLOUD SYNC (CLASH VERGE AUTO-SAVE CONTROLLER) ====================
  const ACTIVITY_HINTS = {
    off: "已关闭主动待机抽查，仅在你手动点击 Quiz 或按下快捷键时测验。",
    quiet: "待机满 30 分钟且未在全屏状态下，主动发起一组单词抽查。",
    normal: "待机满 12 分钟自动发起一组 4 题单词复习测验。",
    lively: "高强度伴学：待机满 5 分钟即发起一次快速单词抽查。",
    super: "高强度伴学：待机满 2 分钟即发起一次快速单词抽查。"
  };

  const CORRECTION_HINTS = {
    gentle: "自然对话不打断，仅在出现明显语法/拼写错误时温和提示。",
    strict: "逐句检查时态、介词与搭配，并给出更地道的母语改写建议。"
  };

  const ZH_MODE_HINTS = {
    always: "在桌宠气泡与对话回复下方始终展示中文辅助翻译。",
    hover: "盲听 / 盲看练习：默认模糊遮罩中文，悬停或点击即可揭晓释义。",
    hide: "纯英文沉浸环境：隐藏气泡与对话中的中文翻译（翻译模式除外）。"
  };

  const STT_HINTS = {
    auto: "已配置 API Key 时优先使用 Whisper 精准转写，否则自动使用浏览器本地识别。",
    webspeech: "使用内置实时语音识别，无需消耗 API 额度（无需填写 Whisper 模型）。",
    whisper: "强制通过上方 AI 接口的 /audio/transcriptions 端点进行高精度语音转写。"
  };

  const DEFAULT_MODEL_LOCAL = "models/haru/haru_greeter_t03.model3.json";
  const DEFAULT_MODEL_CDN = "https://cdn.jsdelivr.net/gh/guansss/pixi-live2d-display/test/assets/haru/haru_greeter_t03.model3.json";

  let resetConfirmTimer = null;
  let resetConfirming = false;
  let autoSaveBadgeTimer = null;
  let voicePreviewPlaying = false;
  let voicePreviewSeq = 0;
  let recordingHotkeyKey = null;

  function flashAutoSaved(label = "已自动保存") {
    const badge = document.getElementById("cv-autosave-badge");
    if (!badge) return;
    badge.textContent = label;
    badge.classList.add("visible");
    clearTimeout(autoSaveBadgeTimer);
    autoSaveBadgeTimer = setTimeout(() => badge.classList.remove("visible"), 1500);
  }

  async function autoSaveSettings(showToast = true) {
    if (!state.settings) return;
    await HostBridge.rpc("saveSettings", state.settings);
    updateChatHeaderBadges();
    updateSidebarStatus();
    if (showToast) flashAutoSaved("已自动保存");
  }

  function updateSidebarStatus() {
    const streakEl = document.getElementById("sb-streak-days");
    const dotEl = document.getElementById("sb-api-dot");
    const apiEl = document.getElementById("sb-api-status");

    updateDailyProgressBadges();
    if (streakEl) streakEl.textContent = `${state.stats?.streakDays || 0} 天`;

    const progressPill = document.getElementById("btn-sb-progress-pill");
    if (progressPill) {
      const stToday = getDailyProgressStats("all");
      progressPill.setAttribute("data-sb-tip", `今日进度 ${stToday.taughtToday} / ${stToday.goal} · 已连胜 ${state.stats?.streakDays || 0} 天`);
    }

    const hasKey = !!(state.settings?.api?.apiKey || "").trim();
    const isLocal = /localhost|127\.0\.0\.1/i.test(state.settings?.api?.baseUrl || "");
    let st = state.lastApiStatus;
    if (st.state === "idle") {
      st = (hasKey || isLocal)
        ? { state: "ok", text: `${state.settings?.api?.model || "API"} 已配置` }
        : { state: "idle", text: "离线词库模式" };
    }
    if (dotEl) dotEl.className = `cv-dot dot-${st.state}`;
    if (apiEl) apiEl.textContent = st.text;

    const sumWords = document.getElementById("data-summary-words");
    const sumPacks = document.getElementById("data-summary-packs");
    const sumStreak = document.getElementById("data-summary-streak");
    if (sumWords) sumWords.textContent = String((state.weakWords || []).length);
    if (sumPacks) sumPacks.textContent = String((state.knowledgePacks || []).length);
    if (sumStreak) sumStreak.textContent = `${state.stats?.streakDays || 0} 天`;
  }

  function cancelResetConfirmation() {
    clearTimeout(resetConfirmTimer);
    resetConfirming = false;
    const btn = document.getElementById("btn-reset-settings");
    const cancelBtn = document.getElementById("btn-reset-cancel");
    if (btn) {
      btn.classList.remove("confirming");
      btn.textContent = "恢复默认";
    }
    cancelBtn?.classList.add("hidden");
  }

  function formatHotkeyDisplay(combo) {
    if (!combo) return "未设置";
    return combo.split("+").map((p) => p.trim()).filter(Boolean).join(" + ");
  }

  function syncApiUrlLockState(preset, forceUnlock = false) {
    const urlInput = document.getElementById("set-api-url");
    const unlockBtn = document.getElementById("btn-unlock-baseurl");
    if (!urlInput) return;
    const isOfficialPreset = preset !== "custom" && preset !== "ollama" && !forceUnlock;
    urlInput.readOnly = isOfficialPreset;
    if (unlockBtn) {
      unlockBtn.classList.toggle("hidden", !isOfficialPreset);
    }
  }

  const CURATED_EDGE_VOICES = ["en-GB-SoniaNeural", "en-US-AvaMultilingualNeural"];

  function getSelectedEdgeVoice() {
    const active = document.querySelector("[data-edge-voice].active");
    const v = active?.dataset?.edgeVoice || state.settings?.voice?.edgeVoice || "en-GB-SoniaNeural";
    return CURATED_EDGE_VOICES.includes(v) ? v : "en-GB-SoniaNeural";
  }

  function updateEdgeAccentTag() {
    const active = document.querySelector("[data-edge-voice].active");
    const tag = document.getElementById("edge-accent-tag");
    if (!tag) return;
    tag.textContent = active?.dataset?.accent || (getSelectedEdgeVoice() === "en-GB-SoniaNeural" ? "英音" : "美音");
  }

  function syncModelPresetCards(modelUrl) {
    const url = (modelUrl || "").trim();
    document.querySelectorAll(".model-preset-card[data-model-preset]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.modelPreset === url);
    });
    const lbl = document.getElementById("lbl-current-model");
    if (lbl) {
      if (url === DEFAULT_MODEL_LOCAL) {
        lbl.textContent = "当前模型：本地内置 Haru（无需联网）";
      } else if (url === DEFAULT_MODEL_CDN) {
        lbl.textContent = "当前模型：云端镜像 Haru（jsDelivr CDN）";
      } else {
        const shortName = url.split("/").pop() || url;
        lbl.textContent = `当前自定义模型：${decodeURIComponent(shortName)}`;
      }
    }
  }

  function updateVoicePreviewButton(playing) {
    voicePreviewPlaying = !!playing;
    const btn = document.getElementById("btn-preview-voice");
    if (!btn) return;
    btn.classList.toggle("playing", voicePreviewPlaying);
    btn.textContent = voicePreviewPlaying ? "停止试听" : "试听";
  }

  const SETTINGS_PAGE_IDS = ["overview", "learning", "words", "api", "voice", "data"];

  function switchSettingsTab(tabName, subTab = null) {
    const target = SETTINGS_PAGE_IDS.includes(tabName) ? tabName : "overview";
    let pageTitle = "";
    document.querySelectorAll(".cv-nav-item[data-set-tab]").forEach((t) => {
      const isAct = t.dataset.setTab === target;
      t.classList.toggle("active", isAct);
      if (isAct && t.dataset.pageTitle) pageTitle = t.dataset.pageTitle;
    });
    SETTINGS_PAGE_IDS.forEach((id) => {
      document.getElementById(`set-tab-${id}`)?.classList.toggle("hidden", id !== target);
    });
    const titleEl = document.getElementById("cv-page-title");
    if (titleEl && pageTitle) titleEl.textContent = pageTitle;
    const contentEl = document.querySelector("#settings-modal .cv-content");
    if (contentEl) contentEl.scrollTop = 0;
    if (target === "words") {
      requestAnimationFrame(async () => {
        renderWeakWordsList();
        renderKnowledgePacksList();
        const enabled = getEnabledBooks();
        const needLoad = enabled.some((id) => {
          const p = (state.knowledgePacks || []).find((x) => normalizeBookId(x.id || x.bookId) === id);
          return !p || p.lazyUnloaded || !Array.isArray(p.entries) || p.entries.length === 0;
        });
        if (needLoad) {
          await ensureBooksLoaded(enabled);
          renderKnowledgePacksList();
          renderWeakWordsList();
        }
      });
    }

    if (target === "words") {
      renderKnowledgePacksList();
      renderStatsDashboard();
      if (subTab === "weak") {
        selectVocabBook("weak");
      } else if (subTab === "knowledge" || subTab === "stats") {
        switchWordsTab(subTab);
      } else {
        selectVocabBook(vocabView.book || "all");
      }
    } else if (target === "voice") {
      prewarmVoicePreviews();
    } else if (target === "data") {
      updateSidebarStatus();
    }
  }

  function setupSettingsModal() {
    // 1. Left Sidebar 6-Page Navigation (including merged 词库中心)
    document.querySelectorAll(".cv-nav-item[data-set-tab]").forEach((tab) => {
      tab.addEventListener("click", () => {
        if (tab.classList.contains("active")) return;
        switchSettingsTab(tab.dataset.setTab);
      });
    });

    // 2. Integrated Topbar & Brand Native Dragging (moves standalone SettingsWindow smoothly at 125Hz!)
    const dragHandles = [document.getElementById("cv-drag-topbar"), document.getElementById("cv-drag-brand")];
    dragHandles.forEach((handle) => {
      handle?.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || e.target.closest("button, input, select")) return;
        if (IS_SETTINGS_VIEW) {
          HostBridge.settingsWinDragStart();
        }
      });
      const endWinDrag = () => {
        if (IS_SETTINGS_VIEW) HostBridge.settingsWinDragEnd();
      };
      handle?.addEventListener("pointerup", endWinDrag);
      handle?.addEventListener("pointercancel", endWinDrag);
    });

    // 3. Topbar Quick Actions & Window Controls (Theme Toggle, Pin/Topmost, Maximize/Restore)
    document.getElementById("btn-settings-maximize")?.addEventListener("click", () => {
      if (IS_SETTINGS_VIEW) {
        HostBridge.settingsWinToggleMax();
      } else {
        applySettingsMaximized(!state.settingsMaximized);
      }
    });

    // Collapsible Material 3 Settings Sidebar (persisted in localStorage)
    const applySidebarCollapsed = (collapsed) => {
      const modal = document.getElementById("settings-modal");
      const btn = document.getElementById("btn-toggle-sidebar");
      const iconCol = document.getElementById("icon-sidebar-collapse");
      const iconExp = document.getElementById("icon-sidebar-expand");
      modal?.classList.toggle("sidebar-collapsed", collapsed);
      iconCol?.classList.toggle("hidden", collapsed);
      iconExp?.classList.toggle("hidden", !collapsed);
      if (btn) btn.setAttribute("data-sb-tip", collapsed ? "展开导航" : "收起导航");
    };
    try {
      applySidebarCollapsed(localStorage.getItem("harumate_sidebar_collapsed") === "1");
    } catch {}
    document.getElementById("btn-toggle-sidebar")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const modal = document.getElementById("settings-modal");
      const next = !modal?.classList.contains("sidebar-collapsed");
      applySidebarCollapsed(next);
      try { localStorage.setItem("harumate_sidebar_collapsed", next ? "1" : "0"); } catch {}
    });

    document.getElementById("btn-sb-theme")?.addEventListener("click", () => {
      const curResolved = resolveEffectiveTheme(state.settings.uiTheme);
      state.settings.uiTheme = curResolved === "dark" ? "light" : "dark";
      applyAppearance(state.settings.uiTheme, state.settings.uiBorderColor);
      autoSaveSettings();
    });
    document.getElementById("btn-sb-progress-pill")?.addEventListener("click", () => {
      switchSettingsTab("words");
      switchWordsTab("stats");
    });
    document.getElementById("btn-sb-about")?.addEventListener("click", () => {
      switchSettingsTab("data");
    });

    document.getElementById("btn-quick-theme")?.addEventListener("click", () => {
      const curResolved = resolveEffectiveTheme(state.settings.uiTheme);
      state.settings.uiTheme = curResolved === "dark" ? "light" : "dark";
      applyAppearance(state.settings.uiTheme, state.settings.uiBorderColor);
      autoSaveSettings();
    });

    document.getElementById("btn-quick-topmost")?.addEventListener("click", () => {
      state.settings.alwaysOnTop = !state.settings.alwaysOnTop;
      const cb = document.getElementById("set-topmost");
      if (cb) cb.checked = state.settings.alwaysOnTop;
      document.getElementById("btn-quick-topmost")?.classList.toggle("active", state.settings.alwaysOnTop);
      autoSaveSettings();
    });

    // 4. Page 1: Theme, Accent, Pet Scale, Window Switches, Model Presets + Import Dialog, Global Hotkeys
    document.querySelectorAll(".theme-seg-btn[data-ui-theme]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.settings.uiTheme = btn.dataset.uiTheme;
        applyAppearance(state.settings.uiTheme, state.settings.uiBorderColor);
        autoSaveSettings();
      });
    });

    document.querySelectorAll(".border-swatch[data-ui-border]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.settings.uiBorderColor = btn.dataset.uiBorder;
        applyAppearance(state.settings.uiTheme, state.settings.uiBorderColor);
        autoSaveSettings();
      });
    });

    const scaleSlider = document.getElementById("set-scale");
    scaleSlider?.addEventListener("input", (e) => {
      const nextScale = Number(e.target.value);
      updateRangeProgress(e.target);
      const lbl = document.getElementById("lbl-scale");
      if (lbl) lbl.textContent = `${Math.round(nextScale * 100)}%`;
      HostBridge.livePetScale(nextScale, false);
    });
    scaleSlider?.addEventListener("change", (e) => {
      const nextScale = Number(e.target.value);
      updateRangeProgress(e.target);
      state.settings.petScale = nextScale;
      HostBridge.livePetScale(nextScale, true);
      autoSaveSettings();
    });

    document.getElementById("set-topmost")?.addEventListener("change", (e) => {
      state.settings.alwaysOnTop = !!e.target.checked;
      document.getElementById("btn-quick-topmost")?.classList.toggle("active", state.settings.alwaysOnTop);
      autoSaveSettings();
    });
    document.getElementById("set-lock")?.addEventListener("change", (e) => {
      state.settings.lockPosition = !!e.target.checked;
      autoSaveSettings();
    });
    document.getElementById("set-fullscreen-dnd")?.addEventListener("change", (e) => {
      state.settings.fullscreenDnd = !!e.target.checked;
      autoSaveSettings();
    });
    document.getElementById("set-autostart")?.addEventListener("change", (e) => {
      state.settings.launchAtStartup = !!e.target.checked;
      autoSaveSettings();
    });

    // Model Preset Cards + Custom Model Import Sub-dialog
    document.querySelectorAll(".model-preset-card[data-model-preset]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const nextUrl = btn.dataset.modelPreset;
        if (!nextUrl || state.settings.modelUrl === nextUrl) return;
        state.settings.modelUrl = nextUrl;
        syncModelPresetCards(nextUrl);
        document.getElementById("set-model-url").value = nextUrl;
        await autoSaveSettings();
      });
    });

    const modelDialog = document.getElementById("model-import-dialog");
    const closeModelDialog = () => modelDialog?.classList.add("hidden");
    document.getElementById("btn-open-model-dialog")?.addEventListener("click", () => {
      document.getElementById("set-model-url").value = state.settings.modelUrl || DEFAULT_MODEL_LOCAL;
      const st = document.getElementById("model-dialog-status");
      if (st) {
        st.className = "bento-hint-strip";
        st.textContent = "支持 Live2D Cubism 4 格式（.model3.json），切换后立即加载生效。";
      }
      modelDialog?.classList.remove("hidden");
    });
    document.getElementById("btn-close-model-dialog")?.addEventListener("click", closeModelDialog);
    document.getElementById("btn-cancel-model-dialog")?.addEventListener("click", closeModelDialog);
    document.getElementById("btn-reset-model-url")?.addEventListener("click", () => {
      document.getElementById("set-model-url").value = DEFAULT_MODEL_LOCAL;
    });
    document.getElementById("btn-browse-model")?.addEventListener("click", async () => {
      const res = await HostBridge.rpc("browseModelFile", {});
      if (res?.ok && res.modelUrl) {
        document.getElementById("set-model-url").value = res.modelUrl;
        const st = document.getElementById("model-dialog-status");
        if (st) {
          st.className = "bento-hint-strip ok";
          st.textContent = "已选择本地模型文件，点击「应用模型」立即加载。";
        }
      }
    });
    document.getElementById("btn-apply-model-url")?.addEventListener("click", async () => {
      const url = (document.getElementById("set-model-url")?.value || "").trim();
      if (!url) return;
      state.settings.modelUrl = url;
      syncModelPresetCards(url);
      await autoSaveSettings();
      closeModelDialog();
    });

    // Global Hotkey Recorder
    document.querySelectorAll(".hotkey-cap[data-hotkey-key]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.hotkeyKey;
        document.querySelectorAll(".hotkey-cap").forEach((b) => b.classList.remove("recording"));
        if (recordingHotkeyKey === key) {
          recordingHotkeyKey = null;
          populateHotkeysUI();
          return;
        }
        recordingHotkeyKey = key;
        btn.classList.add("recording");
        btn.textContent = "按下组合键...";
      });
    });

    window.addEventListener("keydown", (e) => {
      if (!recordingHotkeyKey || state.activeModal !== "settings") return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        recordingHotkeyKey = null;
        document.querySelectorAll(".hotkey-cap").forEach((b) => b.classList.remove("recording"));
        populateHotkeysUI();
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        state.settings.hotkeys = state.settings.hotkeys || { talk: "Alt+T", quiz: "Alt+Q", review: "Alt+R", scanUi: "Alt+S", togglePet: "Alt+H" };
        state.settings.hotkeys[recordingHotkeyKey] = "";
        recordingHotkeyKey = null;
        document.querySelectorAll(".hotkey-cap").forEach((b) => b.classList.remove("recording"));
        populateHotkeysUI();
        autoSaveSettings();
        return;
      }
      const modKeys = ["Control", "Alt", "Shift", "Meta"];
      if (modKeys.includes(e.key)) return;
      const parts = [];
      if (e.ctrlKey) parts.push("Ctrl");
      if (e.altKey) parts.push("Alt");
      if (e.shiftKey) parts.push("Shift");
      if (parts.length === 0) return; // Require at least one modifier for global hotkey safety
      let mainKey = e.key.length === 1 ? e.key.toUpperCase() : e.key.toUpperCase();
      if (e.code && e.code.startsWith("Key")) mainKey = e.code.slice(3);
      else if (e.code && e.code.startsWith("Digit")) mainKey = e.code.slice(5);
      else if (e.code === "Space") mainKey = "Space";
      parts.push(mainKey);
      state.settings.hotkeys = state.settings.hotkeys || { talk: "Alt+T", quiz: "Alt+Q", review: "Alt+R", scanUi: "Alt+S", togglePet: "Alt+H" };
      state.settings.hotkeys[recordingHotkeyKey] = parts.join("+");
      recordingHotkeyKey = null;
      document.querySelectorAll(".hotkey-cap").forEach((b) => b.classList.remove("recording"));
      populateHotkeysUI();
      autoSaveSettings();
    });

    document.getElementById("btn-reset-hotkeys")?.addEventListener("click", () => {
      recordingHotkeyKey = null;
      document.querySelectorAll(".hotkey-cap").forEach((b) => b.classList.remove("recording"));
      state.settings.hotkeys = { talk: "Alt+T", quiz: "Alt+Q", review: "Alt+R", scanUi: "Alt+S", togglePet: "Alt+H" };
      populateHotkeysUI();
      autoSaveSettings();
    });

    // 5. Page 2: Learning (Level, Correction Style, Idle Quiz Freq, Quiz Pack, Chinese Strategy, Auto Speak)
    document.querySelectorAll("[data-level]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.settings.englishLevel = btn.dataset.level;
        document.querySelectorAll("[data-level]").forEach((b) => b.classList.toggle("active", b === btn));
        autoSaveSettings();
      });
    });

    document.querySelectorAll("[data-correction-style]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const style = btn.dataset.correctionStyle;
        state.settings.correctionStyle = style;
        document.querySelectorAll("[data-correction-style]").forEach((b) => b.classList.toggle("active", b === btn));
        const hint = document.getElementById("hint-correction-style");
        if (hint) hint.textContent = CORRECTION_HINTS[style] || CORRECTION_HINTS.gentle;
        HostBridge.petAction(style === "strict" ? "strictWarn" : "wave");
        autoSaveSettings();
      });
    });

    document.querySelectorAll("[data-daily-goal]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const goal = Number(btn.dataset.dailyGoal) || 10;
        state.settings.dailyNewWordsGoal = goal;
        document.querySelectorAll("[data-daily-goal]").forEach((b) => b.classList.toggle("active", b === btn));
        rebuildUntaughtDailyQueue();
        renderWeakWordsList();
        autoSaveSettings();
      });
    });

    // Slide-over Book Picker Drawer in Learning Settings
    const bookDrawer = document.getElementById("book-picker-drawer-backdrop");
    const openBookDrawer = () => bookDrawer?.classList.remove("hidden");
    const closeBookDrawer = () => bookDrawer?.classList.add("hidden");
    document.getElementById("btn-open-book-drawer")?.addEventListener("click", openBookDrawer);
    document.getElementById("btn-close-book-drawer")?.addEventListener("click", closeBookDrawer);
    document.getElementById("btn-done-book-drawer")?.addEventListener("click", closeBookDrawer);
    bookDrawer?.addEventListener("click", (e) => {
      if (e.target === bookDrawer) closeBookDrawer();
    });

    document.querySelectorAll("[data-enable-book]").forEach((cb) => {
      cb.addEventListener("change", async () => {
        const enabled = Array.from(document.querySelectorAll("[data-enable-book]"))
          .filter((el) => el.checked)
          .map((el) => el.dataset.enableBook);
        if (enabled.length === 0) {
          cb.checked = true;
          return;
        }
        const toggledId = cb.dataset.enableBook;
        state.settings.enabledBooks = enabled;
        state.settings.dailyFocusBooks = [...enabled];
        const nextPack = enabled.length === 1 ? enabled[0] : "all";
        state.settings.quizPackId = nextPack;
        const quizPackSel = document.getElementById("set-quiz-pack");
        if (quizPackSel) {
          const displayVal = nextPack === "all" ? enabled[0] : nextPack;
          if (Array.from(quizPackSel.options).some((o) => o.value === displayVal)) {
            quizPackSel.value = displayVal;
          }
        }
        if (ALL_BUILTIN_BOOKS.includes(vocabView.book) && !enabled.includes(vocabView.book)) {
          vocabView.book = "daily";
        }
        if (cb.checked && toggledId) {
          await ensureBookLoaded(toggledId);
        } else {
          unloadDisabledBuiltInPacks(enabled);
        }
        applyEnabledBooksVisibility();
        renderDailyFocusBooksUI();
        populateQuizPackDropdown();
        rebuildUntaughtDailyQueue();
        renderWeakWordsList();
        renderKnowledgePacksList();
        autoSaveSettings();
      });
    });

    document.querySelectorAll("[data-focus-book]").forEach((cb) => {
      cb.addEventListener("change", () => {
        const selected = Array.from(document.querySelectorAll("[data-focus-book]"))
          .filter((el) => el.checked)
          .map((el) => el.dataset.focusBook);
        // Keep at least 1 module checked
        if (selected.length === 0) {
          cb.checked = true;
          return;
        }
        state.settings.dailyFocusBooks = selected;
        // Sync default Quiz pack: 1 checked => that exact book; 2+ checked => "all" (equal split across checked books)
        const nextPack = selected.length === 1 ? selected[0] : "all";
        state.settings.quizPackId = nextPack;
        const quizPackSel = document.getElementById("set-quiz-pack");
        if (quizPackSel) {
          const displayVal = nextPack === "all" ? selected[0] : nextPack;
          if (Array.from(quizPackSel.options).some((o) => o.value === displayVal)) {
            quizPackSel.value = displayVal;
          }
        }
        renderDailyFocusBooksUI();
        rebuildUntaughtDailyQueue();
        renderWeakWordsList();
        autoSaveSettings();
      });
    });

    document.querySelectorAll("[data-activity]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const act = btn.dataset.activity;
        state.settings.activityLevel = act;
        state.settings.enableIdleQuiz = act !== "off";
        document.querySelectorAll("[data-activity]").forEach((b) => b.classList.toggle("active", b === btn));
        const hint = document.getElementById("hint-activity-level");
        if (hint) hint.textContent = ACTIVITY_HINTS[act] || ACTIVITY_HINTS.normal;
        autoSaveSettings();
      });
    });

    document.getElementById("set-quiz-pack")?.addEventListener("change", (e) => {
      const next = e.target.value || "toefl";
      state.settings.quizPackId = next;
      if (ALL_BUILTIN_BOOKS.includes(next)) {
        state.settings.enabledBooks = [next];
        state.settings.dailyFocusBooks = [next];
        applyEnabledBooksVisibility();
        renderDailyFocusBooksUI();
      }
      rebuildUntaughtDailyQueue();
      renderWeakWordsList();
      autoSaveSettings();
    });

    document.querySelectorAll("[data-zh-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.zhMode;
        state.settings.chineseSubtitleMode = mode;
        state.settings.showChineseSubtitles = mode !== "hide";
        document.querySelectorAll("[data-zh-mode]").forEach((b) => b.classList.toggle("active", b === btn));
        const hint = document.getElementById("hint-zh-mode");
        if (hint) hint.textContent = ZH_MODE_HINTS[mode] || ZH_MODE_HINTS.always;
        autoSaveSettings();
      });
    });

    document.getElementById("set-auto-speak")?.addEventListener("change", (e) => {
      state.settings.autoSpeak = !!e.target.checked;
      autoSaveSettings();
    });

    // 6. Page 3: AI API Provider, Base URL, Key, Model & Inline Latency Test
    document.querySelectorAll("[data-api-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const preset = btn.dataset.apiPreset;
        state.settings.api.providerPreset = preset;
        document.querySelectorAll("[data-api-preset]").forEach((b) => b.classList.toggle("active", b === btn));
        const p = API_PRESETS[preset];
        if (p) {
          document.getElementById("set-api-url").value = p.url;
          document.getElementById("set-api-model").value = p.model;
          document.getElementById("set-whisper-model").value = p.whisper;
          state.settings.api.baseUrl = p.url;
          state.settings.api.model = p.model;
          state.settings.api.whisperModel = p.whisper;
        }
        syncApiUrlLockState(preset, false);
        autoSaveSettings();
      });
    });

    document.getElementById("btn-unlock-baseurl")?.addEventListener("click", () => {
      syncApiUrlLockState("custom", true);
      document.getElementById("set-api-url")?.focus();
    });

    document.getElementById("btn-toggle-apikey")?.addEventListener("click", () => {
      const inp = document.getElementById("set-api-key");
      if (inp) inp.type = inp.type === "password" ? "text" : "password";
    });

    const saveApiInputs = () => {
      state.settings.api = readApiForm();
      autoSaveSettings();
    };
    ["set-api-url", "set-api-key", "set-api-model", "set-whisper-model"].forEach((id) => {
      const el = document.getElementById(id);
      el?.addEventListener("blur", saveApiInputs);
      el?.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          el.blur();
        }
      });
    });

    document.getElementById("btn-test-api")?.addEventListener("click", async () => {
      state.settings.api = readApiForm();
      await HostBridge.rpc("saveSettings", state.settings);
      const pill = document.getElementById("api-test-pill");
      const dot = pill?.querySelector(".cv-dot");
      const st = document.getElementById("api-test-status");
      if (pill) pill.className = "api-status-pill idle";
      if (dot) dot.className = "cv-dot dot-idle";
      if (st) st.textContent = "正在测试连通性...";

      const res = await HostBridge.rpc("aiTestConnection", state.settings.api);
      if (res?.ok) {
        const latencyText = res.latencyMs != null ? `已连接 · ${res.latencyMs}ms` : "已连接";
        if (pill) pill.className = "api-status-pill ok";
        if (dot) dot.className = "cv-dot dot-ok";
        if (st) st.textContent = latencyText;
        state.lastApiStatus = { state: "ok", text: latencyText };
        flashAutoSaved("已测试并应用");
      } else {
        const errText = res?.message || "连接失败";
        if (pill) pill.className = "api-status-pill err";
        if (dot) dot.className = "cv-dot dot-err";
        if (st) st.textContent = errText;
        state.lastApiStatus = { state: "err", text: "API 连接异常" };
      }
      updateSidebarStatus();
    });

    // 7. Page 4: Voice (Microsoft Edge Neural TTS with debounced rate save & reliable preview unlock)
    let voiceSaveDebounce = null;
    const commitVoiceChange = () => {
      voicePreviewSeq++;
      VoiceEngine.stopSpeaking(false);
      updateVoicePreviewButton(false);
      state.settings.voice = readVoiceForm();
      updateEdgeAccentTag();
      autoSaveSettings();
      prewarmVoicePreviews(state.settings.voice);
    };

    const onVoiceChanged = (debounced = false) => {
      if (voiceSaveDebounce) {
        clearTimeout(voiceSaveDebounce);
        voiceSaveDebounce = null;
      }
      if (debounced) {
        voiceSaveDebounce = setTimeout(commitVoiceChange, 260);
      } else {
        commitVoiceChange();
      }
    };

    document.querySelectorAll("[data-edge-voice]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("[data-edge-voice]").forEach((b) => b.classList.toggle("active", b === btn));
        onVoiceChanged(false);
      });
    });

    document.getElementById("set-rate")?.addEventListener("input", (e) => {
      updateRangeProgress(e.target);
      const val = Math.min(1.5, Math.max(0.6, Number(e.target.value) || 1.0));
      document.getElementById("lbl-rate").textContent = `${val.toFixed(2)}x`;
      onVoiceChanged(true);
    });
    document.getElementById("set-rate")?.addEventListener("change", () => onVoiceChanged(false));

    document.getElementById("btn-preview-voice")?.addEventListener("click", async () => {
      const st = document.getElementById("voice-preview-status");
      if (voicePreviewPlaying) {
        voicePreviewSeq++;
        VoiceEngine.stopSpeaking();
        updateVoicePreviewButton(false);
        if (st) {
          st.className = "bento-hint-strip";
          st.textContent = "已停止试听。";
        }
        return;
      }
      const reqId = ++voicePreviewSeq;
      const cfg = readVoiceForm();
      updateVoicePreviewButton(true);
      if (st) {
        st.className = "bento-hint-strip";
        st.textContent = "正在准备试听...";
      }
      if (IS_SETTINGS_VIEW) HostBridge.petAction("happy");
      else HaruPet.performAction("happy");
      let finalRes = null;
      try {
        finalRes = await VoiceEngine.speak(
          PREVIEW_SAMPLE_TEXT,
          cfg,
          (res) => {
            if (reqId !== voicePreviewSeq || !st || !res || res.cancelled) return;
            if (res.provider === "edge") {
              st.className = "bento-hint-strip ok";
              st.textContent = `正在播放 Microsoft Edge Neural TTS：${res.voice} (${Number(cfg.speechRate || 1).toFixed(2)}x)`;
            } else if (res.fallback) {
              st.className = "bento-hint-strip err";
              st.textContent = `当前离线，已静默切换系统本地语音兜底 (${res.voice})`;
            }
          }
        );
      } catch {
        if (reqId === voicePreviewSeq && st) {
          st.className = "bento-hint-strip err";
          st.textContent = "语音试听失败，请检查网络连接。";
        }
      } finally {
        if (reqId === voicePreviewSeq) {
          updateVoicePreviewButton(false);
          if (finalRes?.cancelled && st) {
            st.className = "bento-hint-strip";
            st.textContent = "内置 Microsoft Edge Neural TTS 免费在线人声，点击右上角「试听」立即体验当前音色与语速。";
          }
        }
      }
    });

    document.querySelectorAll("[data-stt-provider]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const stt = btn.dataset.sttProvider;
        state.settings.voice.sttProvider = stt;
        document.querySelectorAll("[data-stt-provider]").forEach((b) => b.classList.toggle("active", b === btn));
        updateSttProviderUI();
        autoSaveSettings();
      });
    });

    // 8. Page 5: Data, Cloud Sync, Local Export/Import & Two-Step Reset
    document.getElementById("btn-open-data-dir")?.addEventListener("click", () => HostBridge.rpc("openDataFolder", {}));

    document.querySelectorAll("[data-cloud-provider]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.settings.cloudSync.provider = btn.dataset.cloudProvider;
        document.querySelectorAll("[data-cloud-provider]").forEach((b) => b.classList.toggle("active", b === btn));
        updateCloudProviderRows();
        autoSaveSettings();
      });
    });

    const saveCloudInputs = () => {
      state.settings.cloudSync = readCloudForm();
      autoSaveSettings();
    };
    ["set-cloud-endpoint", "set-cloud-user", "set-cloud-token", "set-cloud-filename", "set-cloud-gistid"].forEach((id) => {
      document.getElementById(id)?.addEventListener("blur", saveCloudInputs);
    });
    document.getElementById("set-cloud-autosync")?.addEventListener("change", saveCloudInputs);

    document.getElementById("btn-cloud-merge")?.addEventListener("click", () => { saveCloudInputs(); runCloudSync("merge"); });
    document.getElementById("btn-cloud-push")?.addEventListener("click", () => { saveCloudInputs(); runCloudSync("push"); });
    document.getElementById("btn-cloud-pull")?.addEventListener("click", () => { saveCloudInputs(); runCloudSync("pull"); });

    document.getElementById("btn-replay-onboarding")?.addEventListener("click", () => {
      VoiceEngine.stopSpeaking();
      HostBridge.openOnboarding();
    });

    document.getElementById("btn-export-backup")?.addEventListener("click", async () => {
      const st = document.getElementById("backup-status");
      const res = await HostBridge.rpc("exportBackup", {});
      if (res?.cancelled) return;
      if (st) {
        st.className = `bento-hint-strip ${res?.ok ? "ok" : "err"}`;
        st.textContent = res?.message || (res?.ok ? "导出成功" : "导出失败");
      }
    });

    document.getElementById("btn-import-backup")?.addEventListener("click", async () => {
      const st = document.getElementById("backup-status");
      const res = await HostBridge.rpc("importBackup", {});
      if (res?.cancelled) return;
      if (res?.ok) {
        if (res.weakWords) state.weakWords = res.weakWords;
        if (res.stats) state.stats = res.stats;
        if (res.knowledgePacks) state.knowledgePacks = res.knowledgePacks;
        if (res.settings) state.settings = { ...defaultSettings(), ...res.settings };
        populateSettingsForm();
        updateChatHeaderBadges();
      }
      if (st) {
        st.className = `bento-hint-strip ${res?.ok ? "ok" : "err"}`;
        st.textContent = res?.message || (res?.ok ? "导入成功" : "导入失败");
      }
    });

    document.getElementById("btn-reset-cancel")?.addEventListener("click", cancelResetConfirmation);
    document.getElementById("btn-reset-settings")?.addEventListener("click", async () => {
      const btn = document.getElementById("btn-reset-settings");
      const cancelBtn = document.getElementById("btn-reset-cancel");
      if (!resetConfirming) {
        resetConfirming = true;
        if (btn) {
          btn.classList.add("confirming");
          btn.textContent = "确认恢复出厂默认？";
        }
        cancelBtn?.classList.remove("hidden");
        clearTimeout(resetConfirmTimer);
        resetConfirmTimer = setTimeout(cancelResetConfirmation, 4500);
        return;
      }
      cancelResetConfirmation();
      const preservedPos = { petX: state.settings.petX, petY: state.settings.petY };
      state.settings = { ...defaultSettings(), ...preservedPos };
      await HostBridge.rpc("saveSettings", state.settings);
      applyAppearance(state.settings.uiTheme, state.settings.uiBorderColor);
      ensureTodayBatch(state.settings.quizPackId);
      updateChatHeaderBadges();
      populateSettingsForm();
      prewarmBodyReactions(state.settings.voice);
      flashAutoSaved("已恢复出厂默认");
    });
  }

  function populateHotkeysUI() {
    const hk = state.settings?.hotkeys || { talk: "Alt+T", quiz: "Alt+Q", review: "Alt+R", scanUi: "Alt+S", togglePet: "Alt+H" };
    const t = document.getElementById("hk-talk");
    const q = document.getElementById("hk-quiz");
    const r = document.getElementById("hk-review");
    const s = document.getElementById("hk-scan");
    const p = document.getElementById("hk-toggle");
    if (t) t.textContent = formatHotkeyDisplay(hk.talk);
    if (q) q.textContent = formatHotkeyDisplay(hk.quiz);
    if (r) r.textContent = formatHotkeyDisplay(hk.review || "Alt+R");
    if (s) s.textContent = formatHotkeyDisplay(hk.scanUi || "Alt+S");
    if (p) p.textContent = formatHotkeyDisplay(hk.togglePet);
  }

  function populateQuizPackDropdown() {
    const quizPackSel = document.getElementById("set-quiz-pack");
    if (!quizPackSel) return;
    const s = state.settings || {};
    quizPackSel.innerHTML = "";
    (state.knowledgePacks || []).forEach((pack) => {
      const opt = document.createElement("option");
      opt.value = pack.id;
      opt.textContent = `${pack.name}（${(pack.entries || []).length} 词）`;
      quizPackSel.appendChild(opt);
    });
    const weakOpt = document.createElement("option");
    weakOpt.value = "weak";
    weakOpt.textContent = "仅个人生词本";
    quizPackSel.appendChild(weakOpt);

    const activeFocus = getActiveFocusBooks();
    const desiredPack = (s.quizPackId && s.quizPackId !== "all")
      ? s.quizPackId
      : (activeFocus[0] || "toefl");
    quizPackSel.value = Array.from(quizPackSel.options).some((o) => o.value === desiredPack)
      ? desiredPack
      : (quizPackSel.options[0]?.value || "toefl");
  }

  function updateSttProviderUI() {
    const stt = state.settings?.voice?.sttProvider || "auto";
    document.querySelectorAll("[data-stt-provider]").forEach((b) => {
      b.classList.toggle("active", b.dataset.sttProvider === stt);
    });
    const hint = document.getElementById("hint-stt-provider");
    if (hint) hint.textContent = STT_HINTS[stt] || STT_HINTS.auto;
    // Only show Whisper model input when cloud Whisper can be used (auto or whisper)
    document.getElementById("row-whisper-model")?.classList.toggle("hidden", stt === "webspeech");
  }

  function renderDailyFocusBooksUI() {
    applyEnabledBooksVisibility();
    const active = getEnabledBooks();
    const count = active.length || 1;
    const basePct = Math.floor(100 / count);
    let rem = 100 - basePct * count;
    const pctMap = {};
    active.forEach((id) => {
      pctMap[id] = basePct + (rem > 0 ? 1 : 0);
      if (rem > 0) rem--;
    });
    ALL_BUILTIN_BOOKS.forEach((id) => {
      const checked = active.includes(id);
      const pctEl = document.querySelector(`[data-enable-pct="${id}"]`);
      if (pctEl) pctEl.textContent = checked ? `${pctMap[id]}%` : "0%";
    });
  }

  function populateSettingsForm() {
    const s = state.settings;
    if (!s.hotkeys) s.hotkeys = { talk: "Alt+T", quiz: "Alt+Q", togglePet: "Alt+H" };
    cancelResetConfirmation();
    recordingHotkeyKey = null;
    document.querySelectorAll(".hotkey-cap").forEach((b) => b.classList.remove("recording"));
    updateVoicePreviewButton(false);

    applyAppearance(s.uiTheme || "light", s.uiBorderColor || "blue");
    applySettingsMaximized(!!state.settingsMaximized, true);

    const scaleEl = document.getElementById("set-scale");
    if (scaleEl) {
      scaleEl.value = s.petScale;
      updateRangeProgress(scaleEl);
    }
    const lblScale = document.getElementById("lbl-scale");
    if (lblScale) lblScale.textContent = `${Math.round(s.petScale * 100)}%`;

    const topCb = document.getElementById("set-topmost");
    if (topCb) topCb.checked = !!s.alwaysOnTop;
    document.getElementById("btn-quick-topmost")?.classList.toggle("active", !!s.alwaysOnTop);
    const lockCb = document.getElementById("set-lock");
    if (lockCb) lockCb.checked = !!s.lockPosition;
    const dndCb = document.getElementById("set-fullscreen-dnd");
    if (dndCb) dndCb.checked = s.fullscreenDnd !== false;
    const autostartCb = document.getElementById("set-autostart");
    if (autostartCb) autostartCb.checked = !!s.launchAtStartup;

    syncModelPresetCards(s.modelUrl);
    const modelInput = document.getElementById("set-model-url");
    if (modelInput) modelInput.value = s.modelUrl || DEFAULT_MODEL_LOCAL;
    populateHotkeysUI();

    // Learning page
    const lvl = s.englishLevel === "C2" ? "C1" : (s.englishLevel || "B1");
    document.querySelectorAll("[data-level]").forEach((b) => {
      b.classList.toggle("active", b.dataset.level === lvl);
    });
    const corrStyle = s.correctionStyle === "strict" ? "strict" : "gentle";
    document.querySelectorAll("[data-correction-style]").forEach((b) => {
      b.classList.toggle("active", b.dataset.correctionStyle === corrStyle);
    });
    const corrHint = document.getElementById("hint-correction-style");
    if (corrHint) corrHint.textContent = CORRECTION_HINTS[corrStyle];

    const dailyGoal = Number(s.dailyNewWordsGoal) || 10;
    document.querySelectorAll("[data-daily-goal]").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.dailyGoal) === dailyGoal);
    });
    renderDailyFocusBooksUI();

    const effectiveAct = !s.enableIdleQuiz ? "off" : (s.activityLevel === "super" ? "lively" : (s.activityLevel || "normal"));
    document.querySelectorAll("[data-activity]").forEach((b) => {
      b.classList.toggle("active", b.dataset.activity === effectiveAct);
    });
    const actHint = document.getElementById("hint-activity-level");
    if (actHint) actHint.textContent = ACTIVITY_HINTS[effectiveAct] || ACTIVITY_HINTS.normal;

    populateQuizPackDropdown();

    const zhMode = getChineseMode();
    document.querySelectorAll("[data-zh-mode]").forEach((b) => {
      b.classList.toggle("active", b.dataset.zhMode === zhMode);
    });
    const zhHint = document.getElementById("hint-zh-mode");
    if (zhHint) zhHint.textContent = ZH_MODE_HINTS[zhMode];

    const autoSpeakCb = document.getElementById("set-auto-speak");
    if (autoSpeakCb) autoSpeakCb.checked = !!s.autoSpeak;

    // API page
    const apiPreset = s.api.providerPreset || "openai";
    document.querySelectorAll("[data-api-preset]").forEach((b) => {
      b.classList.toggle("active", b.dataset.apiPreset === apiPreset);
    });
    document.getElementById("set-api-url").value = s.api.baseUrl || "";
    document.getElementById("set-api-key").value = s.api.apiKey || "";
    document.getElementById("set-api-model").value = s.api.model || "";
    document.getElementById("set-whisper-model").value = s.api.whisperModel || "whisper-1";
    syncApiUrlLockState(apiPreset, false);

    // Voice page
    const ttsProv = s.voice.ttsProvider || "edge";
    document.querySelectorAll("[data-tts-provider]").forEach((b) => {
      b.classList.toggle("active", b.dataset.ttsProvider === ttsProv);
    });
    const desiredEdgeVoice = CURATED_EDGE_VOICES.includes(s.voice.edgeVoice)
      ? s.voice.edgeVoice
      : "en-GB-SoniaNeural";
    document.querySelectorAll("[data-edge-voice]").forEach((b) => {
      b.classList.toggle("active", b.dataset.edgeVoice === desiredEdgeVoice);
    });
    updateEdgeAccentTag();
    const rateEl = document.getElementById("set-rate");
    if (rateEl) {
      rateEl.value = s.voice.speechRate || 1.0;
      updateRangeProgress(rateEl);
    }
    document.getElementById("lbl-rate").textContent = `${Number(s.voice.speechRate || 1.0).toFixed(2)}x`;
    updateVoiceProviderRows();
    updateSttProviderUI();

    // Data & Cloud page
    const dataDirEl = document.getElementById("settings-data-dir");
    if (dataDirEl) {
      dataDirEl.textContent = state.dataDir || "%APPDATA%\\HaruEnglishPet";
    }
    const cloudProv = s.cloudSync.provider || "none";
    document.querySelectorAll("[data-cloud-provider]").forEach((b) => {
      b.classList.toggle("active", b.dataset.cloudProvider === cloudProv);
    });
    document.getElementById("set-cloud-endpoint").value = s.cloudSync.endpoint || "";
    document.getElementById("set-cloud-user").value = s.cloudSync.username || "";
    document.getElementById("set-cloud-token").value = s.cloudSync.tokenOrPassword || "";
    document.getElementById("set-cloud-filename").value = s.cloudSync.remoteFileName || "haru-english-pet-sync.json";
    document.getElementById("set-cloud-gistid").value = s.cloudSync.gistId || "";
    document.getElementById("set-cloud-autosync").checked = !!s.cloudSync.autoSync;
    const cloudSt = document.getElementById("cloud-sync-status");
    if (cloudSt) {
      cloudSt.className = "bento-hint-strip";
      cloudSt.textContent = s.cloudSync.lastSyncAt
        ? `上次同步：${s.cloudSync.lastSyncAt}`
        : "支持 WebDAV / GitHub 私有 Gist / 自定义 REST 同步。";
    }
    updateCloudProviderRows();
    updateSidebarStatus();
  }

  function updateVoiceProviderRows() {
    if (state.settings?.voice) state.settings.voice.ttsProvider = "edge";
    document.getElementById("row-edge-voice")?.classList.remove("hidden");
  }

  function updateCloudProviderRows() {
    const p = state.settings?.cloudSync?.provider || "none";
    document.getElementById("cloud-fields")?.classList.toggle("hidden", p === "none");
    document.getElementById("row-cloud-endpoint")?.classList.toggle("hidden", p === "gist");
    document.getElementById("row-cloud-user")?.classList.toggle("hidden", p !== "webdav");
    document.getElementById("row-cloud-gist")?.classList.toggle("hidden", p !== "gist");
    const lbl = document.getElementById("lbl-cloud-token");
    if (lbl) {
      lbl.textContent =
        p === "gist" ? "GitHub Token (gist 权限)"
        : p === "webdav" ? "WebDAV 应用密码"
        : "Bearer Token (可选)";
    }
  }

  function populateWebSpeechVoices() {
    const sel = document.getElementById("set-webspeech-voice");
    if (!sel) return;
    const voices = VoiceEngine.getWebSpeechVoices();
    sel.innerHTML = `<option value="">自动选择最佳英文女声</option>`;
    voices.forEach((v) => {
      const opt = document.createElement("option");
      opt.value = v.name;
      opt.textContent = `${v.name} (${v.lang})`;
      sel.appendChild(opt);
    });
  }

  function readApiForm() {
    return {
      providerPreset: state.settings?.api?.providerPreset || "openai",
      baseUrl: (document.getElementById("set-api-url")?.value || "").trim(),
      apiKey: (document.getElementById("set-api-key")?.value || "").trim(),
      model: (document.getElementById("set-api-model")?.value || "").trim(),
      whisperModel: (document.getElementById("set-whisper-model")?.value || "").trim() || "whisper-1",
      ttsModel: state.settings?.api?.ttsModel || "tts-1",
      temperature: state.settings?.api?.temperature ?? 0.7
    };
  }

  function readVoiceForm() {
    const rawRate = Number(document.getElementById("set-rate")?.value);
    const safeRate = Number.isFinite(rawRate) && rawRate > 0 ? Math.min(1.5, Math.max(0.6, rawRate)) : 1.0;
    return {
      ttsProvider: "edge",
      edgeVoice: getSelectedEdgeVoice(),
      openAiVoice: state.settings?.voice?.openAiVoice || "nova",
      webSpeechVoice: state.settings?.voice?.webSpeechVoice || "",
      speechRate: safeRate,
      speechPitch: state.settings?.voice?.speechPitch ?? 1.0,
      sttProvider: state.settings?.voice?.sttProvider || "auto"
    };
  }

  function readCloudForm() {
    return {
      provider: state.settings?.cloudSync?.provider || "none",
      endpoint: (document.getElementById("set-cloud-endpoint")?.value || "").trim(),
      username: (document.getElementById("set-cloud-user")?.value || "").trim(),
      tokenOrPassword: (document.getElementById("set-cloud-token")?.value || "").trim(),
      remoteFileName: (document.getElementById("set-cloud-filename")?.value || "").trim() || "haru-english-pet-sync.json",
      gistId: (document.getElementById("set-cloud-gistid")?.value || "").trim(),
      autoSync: !!document.getElementById("set-cloud-autosync")?.checked,
      lastSyncAt: state.settings?.cloudSync?.lastSyncAt || ""
    };
  }

  async function runCloudSync(mode = "merge", silent = false) {
    const cfg = state.activeModal === "settings" ? readCloudForm() : state.settings.cloudSync;
    const statusEl = document.getElementById("cloud-sync-status");
    if (statusEl && !silent) {
      statusEl.className = "bento-hint-strip";
      statusEl.textContent = "正在同步云端...";
    }

    const res = await HostBridge.rpc("cloudSync", { config: cfg, mode });
    if (res && res.ok) {
      if (res.weakWords) state.weakWords = res.weakWords;
      if (res.stats) state.stats = res.stats;
      if (res.knowledgePacks) state.knowledgePacks = res.knowledgePacks;
      if (res.settings) state.settings = res.settings;
      if (res.gistId && document.getElementById("set-cloud-gistid")) {
        document.getElementById("set-cloud-gistid").value = res.gistId;
      }
      if (statusEl) {
        statusEl.className = "bento-hint-strip ok";
        statusEl.textContent = res.message;
      }
      updateSidebarStatus();
      if (!silent) showBubble("Cloud sync complete!", res.message, { badge: "Cloud Sync" });
    } else if (!silent) {
      if (statusEl) {
        statusEl.className = "bento-hint-strip err";
        statusEl.textContent = res?.message || "同步失败";
      }
      showBubble("Cloud sync failed.", res?.message || "请检查云端配置", { badge: "Cloud Error" });
    }
  }

  function maybeAutoCloudSync() {
    if (state.settings?.cloudSync?.autoSync && state.settings.cloudSync.provider !== "none") {
      runCloudSync("merge", true);
    }
  }

  // ==================== TRAY & CONTEXT MENU ====================
  function handleTrayCommand(cmd, value) {
    markUserInteraction();
    switch (cmd) {
      case "openChat": toggleFloatingPanel("chat", true); break;
      case "openUiScan":
        if (state.activeModal) closeModals(true);
        toggleFloatingPanel("chat", true);
        setChatMode("scan");
        break;
      case "startQuizSection":
        if (value && typeof value === "object") {
          startSectionQuiz(value.bookId, value.uiSection);
        }
        break;
      case "openTalk":
        if (state.activeModal) closeModals(true);
        setChatMode("chat");
        if (state.activePanel !== "chat") toggleFloatingPanel("chat", true);
        enterVoiceCall();
        break;
      case "openActions": toggleFloatingPanel("actions", true); break;
      case "openBlackboard":
        openBlackboardDirectly();
        break;
      case "startQuiz": startWordQuiz(false); break;
      case "startReviewMode": startReviewMode(); break;
      case "startQuizWeak": startWordQuiz(true); break;
      case "startQuizBook": startWordQuiz(value === "weak", false, value || "all"); break;
      case "openWeakWords": HostBridge.openSettings("words", "weak"); break;
      case "openKnowledge": HostBridge.openSettings("words", "knowledge"); break;
      case "openSettings": HostBridge.openSettings("overview", null); break;
      case "syncCloud": runCloudSync("merge", false); break;
      case "setScale":
        state.settings.petScale = Number(value) || 1.0;
        HaruPet.setScale(state.settings.petScale);
        setPetPosition(state.petPos.x, state.petPos.y, true);
        break;
      case "setActivity":
        state.settings.activityLevel = value || "normal";
        state.settings.enableIdleQuiz = state.settings.activityLevel !== "off";
        HaruPet.performAction("excited");
        showBubble(`Activity level set to ${state.settings.activityLevel}!`, `活跃度已调整为：${state.settings.activityLevel}`, { badge: "Activity" });
        break;
      case "setLevel":
        state.settings.englishLevel = value || "B1";
        updateChatHeaderBadges();
        HaruPet.performAction("nod");
        showBubble(`Great! I'll adapt our English to ${state.settings.englishLevel} level.`, `已切换英语水平为 ${state.settings.englishLevel}！`, { badge: "Level", speak: state.settings.autoSpeak });
        break;
      case "resetPosition":
        state.settings.petX = -1;
        state.settings.petY = -1;
        initPetPosition();
        HostBridge.rpc("saveSettings", state.settings);
        break;
    }
  }

  function syncContextMenuState() {
    const progEl = document.getElementById("ctx-progress-label");
    if (progEl) {
      const st = getDailyProgressStats("all");
      progEl.textContent = `HaruMate · 今日 ${st.taughtToday}/${st.goal}`;
    }
    const s = state.settings || defaultSettings();
    document.getElementById("ctx-q-topmost")?.classList.toggle("active", s.alwaysOnTop !== false);
    document.getElementById("ctx-q-lock")?.classList.toggle("active", !!s.lockPosition);
    const soundOn = s.autoSpeak !== false && !isBlackboardSfxMuted();
    document.getElementById("ctx-q-sound")?.classList.toggle("active", soundOn);
  }

  function setupContextMenu() {
    const menu = document.getElementById("pet-context-menu");
    if (!menu) return;
    menu.querySelectorAll("[data-ctx-toggle]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const kind = btn.dataset.ctxToggle;
        if (kind === "topmost") {
          state.settings.alwaysOnTop = !state.settings.alwaysOnTop;
          HostBridge.rpc("saveSettings", state.settings);
        } else if (kind === "lock") {
          state.settings.lockPosition = !state.settings.lockPosition;
          HostBridge.rpc("saveSettings", state.settings);
        } else if (kind === "sound") {
          const nextOn = !(state.settings.autoSpeak !== false && !isBlackboardSfxMuted());
          state.settings.autoSpeak = nextOn;
          setBlackboardSfxMuted(!nextOn);
          HostBridge.rpc("saveSettings", state.settings);
        }
        syncContextMenuState();
      });
    });

    menu.querySelectorAll("button[data-ctx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        hideContextMenu();
        const act = btn.dataset.ctx;
        if (act === "quiz") startWordQuiz(false);
        else if (act === "chat") {
          setChatMode("chat");
          toggleFloatingPanel("chat", true);
        } else if (act === "blackboard") {
          openBlackboardDirectly();
        } else if (act === "review") {
          startReviewMode();
        } else if (act === "scan") {
          toggleFloatingPanel("chat", true);
          setChatMode("scan");
        } else if (act === "settings") {
          HostBridge.openSettings("overview", null);
        } else if (act === "hide") {
          HostBridge.rpc("toggleHidePet");
        }
      });
    });
    document.addEventListener("click", (e) => {
      if (!menu.contains(e.target)) hideContextMenu();
    });
  }

  function showContextMenu(x, y) {
    const menu = document.getElementById("pet-context-menu");
    if (!menu) return;
    syncContextMenuState();
    menu.classList.remove("hidden");
    const mw = menu.offsetWidth || 256;
    const mh = menu.offsetHeight || 356;
    const rawDeskX = state.winBounds.x + x;
    const rawDeskY = state.winBounds.y + y;
    const c = clampPopupToWorkArea(rawDeskX, rawDeskY, mw, mh, POPUP_SAFE_MARGIN);
    state.ctxDeskPos = { x: c.left, y: c.top };
    syncWindowBounds();
  }

  function hideContextMenu() {
    const menu = document.getElementById("pet-context-menu");
    const wasVisible = !!state.ctxDeskPos || (menu && !menu.classList.contains("hidden"));
    state.ctxDeskPos = null;
    if (menu) menu.classList.add("hidden");
    if (wasVisible) {
      syncWindowBounds(true);
    }
  }

  // ==================== HELPERS ====================
  function saveWeakWords() {
    HostBridge.rpc("saveWeakWords", { words: state.weakWords });
  }

  function saveStats() {
    HostBridge.rpc("saveStats", state.stats);
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // ==================== FIRST-RUN VIRTUAL ONBOARDING (680x420 3-STEP WIZARD) ====================
  const OB_STEP_DIALOGUES = {
    1: {
      en: "Hi! I'm Haru, your desktop English buddy!",
      zh: "初次见面！先挑一个你最喜欢的界面风格与强调色吧～",
      expr: "f01"
    },
    2: {
      en: "What shall we learn together each day?",
      zh: "选几个你最关心的词库方向，我会自动帮你均分每日词单！",
      expr: "f05"
    },
    3: {
      en: "Pick my voice and let's say hello!",
      zh: "选个顺耳的免费语音跟我打声招呼，马上就可以召唤我啦✨",
      expr: "f06"
    }
  };

  const obState = {
    step: 1,
    theme: "light",
    accent: "amber",
    books: ["toefl"],
    dailyGoal: 5,
    correctionStyle: "gentle",
    voice: "en-US-AvaMultilingualNeural",
    haruApp: null,
    haruModel: null,
    haruLoading: false
  };

  async function initOnboardingHaru() {
    if (obState.haruApp) {
      try { obState.haruApp.ticker?.start(); } catch {}
      return;
    }
    if (obState.haruLoading) return;
    const canvas = document.getElementById("ob-haru-canvas");
    if (!canvas || typeof PIXI === "undefined" || !PIXI.live2d?.Live2DModel) return;
    obState.haruLoading = true;
    try {
      const app = new PIXI.Application({
        view: canvas,
        width: 248,
        height: 278,
        backgroundAlpha: 0,
        autoDensity: true,
        resolution: Math.min(window.devicePixelRatio || 1, 2)
      });
      obState.haruApp = app;
      const modelUrl = state.settings?.modelUrl || DEFAULT_MODEL_LOCAL;
      const model = await PIXI.live2d.Live2DModel.from(modelUrl, { autoInteract: false });
      obState.haruModel = model;
      model.anchor.set(0.5, 0);
      const fitScale = 248 / Math.max(1, model.internalModel?.originalWidth || 2400) * 1.42;
      model.scale.set(fitScale);
      model.x = 124;
      model.y = 4;
      app.stage.addChild(model);
      try { model.expression("f01"); } catch {}
    } catch (err) {
      console.warn("Onboarding Live2D preview fallback:", err);
    } finally {
      obState.haruLoading = false;
    }
  }

  function triggerObHaruExpression(expr) {
    try {
      if (obState.haruModel && expr) obState.haruModel.expression(expr);
    } catch {}
  }

  function renderOnboardingBooksPct() {
    ALL_BUILTIN_BOOKS.forEach((id) => {
      const on = obState.books.includes(id);
      const card = document.querySelector(`[data-ob-book="${id}"]`);
      if (card) card.classList.toggle("active", on);
    });
    if (obState.books.length > 0) {
      document.getElementById("ob-book-error")?.classList.add("hidden");
    }
  }

  function renderOnboardingStep() {
    const step = obState.step;
    const badge = document.getElementById("ob-step-badge");
    if (badge) badge.textContent = `步骤 ${step} / 3`;

    [1, 2, 3].forEach((n) => {
      document.getElementById(`ob-step-${n}`)?.classList.toggle("hidden", n !== step);
      document.querySelector(`[data-ob-dot="${n}"]`)?.classList.toggle("active", n === step);
    });

    const prevBtn = document.getElementById("btn-ob-prev");
    const nextBtn = document.getElementById("btn-ob-next");
    if (prevBtn) prevBtn.classList.toggle("hidden", step <= 1);
    if (nextBtn) {
      nextBtn.textContent = step < 3 ? "下一步 →" : "开始学习之旅 ✨";
      nextBtn.classList.toggle("ob-amber-final", step === 3);
    }

    const dlg = OB_STEP_DIALOGUES[step] || OB_STEP_DIALOGUES[1];
    const enEl = document.getElementById("ob-bubble-en");
    const zhEl = document.getElementById("ob-bubble-zh");
    if (step === 3 && obState.correctionStyle === "strict") {
      if (enEl) enEl.textContent = "Strict coaching mode ready! Let's sharpen every sentence.";
      if (zhEl) zhEl.textContent = "严格纠错已就绪！我会逐句帮你揪出语法与用词漏洞。";
      triggerObHaruExpression("f07");
    } else {
      if (enEl) enEl.textContent = dlg.en;
      if (zhEl) zhEl.textContent = dlg.zh;
      triggerObHaruExpression(dlg.expr);
    }

    // Sync controls to obState
    document.querySelectorAll("[data-ob-theme]").forEach((b) => {
      b.classList.toggle("active", b.dataset.obTheme === obState.theme);
    });
    document.querySelectorAll("[data-ob-accent]").forEach((b) => {
      b.classList.toggle("active", b.dataset.obAccent === obState.accent);
    });
    document.querySelectorAll("[data-ob-goal]").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.obGoal) === obState.dailyGoal);
    });
    document.querySelectorAll("[data-ob-style]").forEach((b) => {
      b.classList.toggle("active", b.dataset.obStyle === obState.correctionStyle);
    });
    document.querySelectorAll("[data-ob-voice]").forEach((b) => {
      b.classList.toggle("active", b.dataset.obVoice === obState.voice);
    });
    renderOnboardingBooksPct();
  }

  const OB_GREETINGS = {
    "en-GB-SoniaNeural": "Hello! I'm Haru with a British accent. Lovely to meet you, let's learn English together!",
    "en-US-AvaMultilingualNeural": "Hi there! I'm Haru with an American accent. Super excited to practice English with you every day!"
  };

  function prewarmOnboardingGreetings() {
    if (!window.HostBridge || typeof HostBridge.prewarmTts !== "function") return;
    const baseVoice = {
      ...(state.settings?.voice || defaultSettings().voice),
      ttsProvider: "edge",
      speechRate: 1.0,
      speechPitch: 1.0
    };
    HostBridge.prewarmTts([
      { text: OB_GREETINGS["en-GB-SoniaNeural"], voice: { ...baseVoice, edgeVoice: "en-GB-SoniaNeural" } },
      { text: OB_GREETINGS["en-US-AvaMultilingualNeural"], voice: { ...baseVoice, edgeVoice: "en-US-AvaMultilingualNeural" } }
    ]);
  }

  function openOnboardingView() {
    // Always start fresh from clean initial state
    obState.step = 1;
    obState.theme = "light";
    obState.accent = "amber";
    obState.books = ["toefl"];
    obState.dailyGoal = 5;
    obState.correctionStyle = "gentle";
    obState.voice = "en-US-AvaMultilingualNeural";

    document.getElementById("ob-book-error")?.classList.add("hidden");
    document.getElementById("settings-modal")?.classList.add("hidden");
    document.getElementById("onboarding-modal")?.classList.remove("hidden");
    applyAppearance(obState.theme, obState.accent);
    renderOnboardingStep();
    initOnboardingHaru();
    prewarmOnboardingGreetings();
  }

  function closeOnboardingView() {
    document.getElementById("onboarding-modal")?.classList.add("hidden");
    document.getElementById("settings-modal")?.classList.remove("hidden");
    try { obState.haruApp?.ticker?.stop(); } catch {}
  }

  async function finalizeOnboarding(useSkipDefaults = false) {
    VoiceEngine.stopSpeaking();
    const s = state.settings || defaultSettings();

    if (useSkipDefaults) {
      // Safe fallback defaults when skipping onboarding (never leave books empty!)
      s.uiTheme = "light";
      s.uiBorderColor = "amber";
      s.enabledBooks = ["toefl"];
      s.dailyFocusBooks = ["toefl"];
      s.quizPackId = "toefl";
      s.dailyNewWordsGoal = 5;
      s.correctionStyle = "gentle";
      s.alwaysOnTop = true;
      s.fullscreenDnd = true;
      s.launchAtStartup = true;
      if (!s.voice) s.voice = defaultSettings().voice;
      s.voice.ttsProvider = "edge";
      s.voice.edgeVoice = "en-US-AvaMultilingualNeural";
    } else {
      const books = obState.books.length > 0 ? [...obState.books] : ["toefl"];
      s.uiTheme = obState.theme;
      s.uiBorderColor = obState.accent;
      s.enabledBooks = books;
      s.dailyFocusBooks = [...books];
      s.quizPackId = books[0];
      s.dailyNewWordsGoal = obState.dailyGoal;
      s.correctionStyle = obState.correctionStyle === "strict" ? "strict" : "gentle";
      s.alwaysOnTop = true;
      s.fullscreenDnd = true;
      s.launchAtStartup = true;
      if (!s.voice) s.voice = defaultSettings().voice;
      s.voice.ttsProvider = "edge";
      s.voice.edgeVoice = obState.voice;
    }

    s.hasCompletedOnboarding = true;
    state.settings = s;
    applyAppearance(s.uiTheme, s.uiBorderColor);
    rebuildUntaughtDailyQueue();
    ensureTodayBatch(s.quizPackId);
    await HostBridge.rpc("saveSettings", s);
    try { obState.haruApp?.ticker?.stop(); } catch {}
    HostBridge.completeOnboarding();
  }

  function setupOnboardingModal() {
    // Allow dragging the borderless onboarding window by left pane or top bar
    ["ob-drag-left", "ob-drag-top"].forEach((id) => {
      const el = document.getElementById(id);
      el?.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || e.target.closest("button, input, select")) return;
        if (IS_SETTINGS_VIEW) HostBridge.settingsWinDragStart();
      });
      const endDrag = () => { if (IS_SETTINGS_VIEW) HostBridge.settingsWinDragEnd(); };
      el?.addEventListener("pointerup", endDrag);
      el?.addEventListener("pointercancel", endDrag);
    });

    // Step 1: Live theme & accent preview
    document.querySelectorAll("[data-ob-theme]").forEach((btn) => {
      btn.addEventListener("click", () => {
        obState.theme = btn.dataset.obTheme || "system";
        applyAppearance(obState.theme, obState.accent);
        renderOnboardingStep();
      });
    });

    document.querySelectorAll("[data-ob-accent]").forEach((btn) => {
      btn.addEventListener("click", () => {
        obState.accent = btn.dataset.obAccent || "blue";
        applyAppearance(obState.theme, obState.accent);
        renderOnboardingStep();
      });
    });

    // Step 2: Multi-select learning books (all start unchecked, user manually checks) & daily goal
    document.querySelectorAll("[data-ob-book]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.obBook;
        if (!id) return;
        const idx = obState.books.indexOf(id);
        if (idx >= 0) {
          obState.books.splice(idx, 1);
        } else {
          obState.books.push(id);
        }
        renderOnboardingBooksPct();
      });
    });

    document.querySelectorAll("[data-ob-goal]").forEach((btn) => {
      btn.addEventListener("click", () => {
        obState.dailyGoal = Number(btn.dataset.obGoal) || 10;
        renderOnboardingStep();
      });
    });

    // Step 3: Teaching style, voice selection & greeting preview
    document.querySelectorAll("[data-ob-style]").forEach((btn) => {
      btn.addEventListener("click", () => {
        obState.correctionStyle = btn.dataset.obStyle === "strict" ? "strict" : "gentle";
        renderOnboardingStep();
      });
    });

    document.querySelectorAll("[data-ob-voice]").forEach((btn) => {
      btn.addEventListener("click", () => {
        obState.voice = btn.dataset.obVoice || "en-US-AvaMultilingualNeural";
        renderOnboardingStep();
      });
    });

    document.getElementById("btn-ob-preview-voice")?.addEventListener("click", async () => {
      const btn = document.getElementById("btn-ob-preview-voice");
      if (btn) btn.innerHTML = "<span>🔊 播报中...</span>";
      triggerObHaruExpression(obState.correctionStyle === "strict" ? "f07" : "f06");
      const cfg = {
        ...(state.settings?.voice || defaultSettings().voice),
        ttsProvider: "edge",
        edgeVoice: obState.voice,
        speechRate: 1.0,
        speechPitch: 1.0
      };
      const greeting = OB_GREETINGS[obState.voice] || OB_GREETINGS["en-US-AvaMultilingualNeural"];
      try {
        await VoiceEngine.speak(greeting, cfg);
      } finally {
        if (btn) btn.innerHTML = "<span>🔊 试听</span>";
      }
    });

    // Navigation buttons
    document.getElementById("btn-ob-prev")?.addEventListener("click", () => {
      if (obState.step > 1) {
        obState.step--;
        renderOnboardingStep();
      }
    });

    document.getElementById("btn-ob-next")?.addEventListener("click", () => {
      if (obState.step === 2 && obState.books.length === 0) {
        document.getElementById("ob-book-error")?.classList.remove("hidden");
        return;
      }
      if (obState.step < 3) {
        obState.step++;
        renderOnboardingStep();
      } else {
        finalizeOnboarding(false);
      }
    });

    document.getElementById("btn-ob-skip")?.addEventListener("click", () => {
      finalizeOnboarding(true);
    });
  }

  window.addEventListener("DOMContentLoaded", boot);
})();
