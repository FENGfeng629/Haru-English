// Live2D Haru Renderer, English Actions/Expressions Catalog, Hit-Area Interaction & Lip-Sync
window.HaruPet = (() => {
  // Exact 16 English Expressions & Motions mapped to Haru's real model3 expressions (f00-f07), motions (Idle/Tap), & smooth procedural choreography
  const ACTIONS_CATALOG = [
    // --- Expressions (haru_greeter_t03.model3.json f00-f07) ---
    {
      id: "happy",
      word: "Happy",
      emoji: "😊",
      phonetic: "/ˈhæpi/",
      type: "expression",
      meaning: "开心的，快乐的",
      example: "I'm so happy to practice English with you today!",
      expression: "f04",
      motion: { group: "Tap", index: 1 },
      choreo: "bounce",
      sparkle: "✨"
    },
    {
      id: "shy",
      word: "Shy",
      emoji: "😳",
      phonetic: "/ʃaɪ/",
      type: "expression",
      meaning: "害羞的，腼腆的",
      example: "Oh! You're making me feel a little shy!",
      expression: "f06",
      choreo: "shyTilt",
      sparkle: "💕"
    },
    {
      id: "surprised",
      word: "Surprised",
      emoji: "😮",
      phonetic: "/sərˈpraɪzd/",
      type: "expression",
      meaning: "惊讶的，吃惊的",
      example: "Whoa! That really surprised me!",
      expression: "f05",
      choreo: "startle",
      sparkle: "❗"
    },
    {
      id: "excited",
      word: "Excited",
      emoji: "🤩",
      phonetic: "/ɪkˈsaɪtɪd/",
      type: "expression",
      meaning: "兴奋的，激动的",
      example: "Yay! I'm super excited to learn new English words!",
      expression: "f01",
      motion: { group: "Tap", index: 0 },
      choreo: "bounce",
      sparkle: "🌟"
    },
    {
      id: "angry",
      word: "Angry",
      emoji: "😠",
      phonetic: "/ˈæŋɡri/",
      type: "expression",
      meaning: "生气的，愤怒的",
      example: "Hey! Don't get angry—just take a deep breath!",
      expression: "f02",
      choreo: "shake",
      sparkle: "💢"
    },
    {
      id: "sad",
      word: "Sad",
      emoji: "😢",
      phonetic: "/sæd/",
      type: "expression",
      meaning: "难过的，伤心的",
      example: "Aww, I feel a little sad when we don't chat.",
      expression: "f03",
      choreo: "droop",
      sparkle: "💧"
    },
    {
      id: "pouting",
      word: "Pouting",
      emoji: "😤",
      phonetic: "/ˈpaʊtɪŋ/",
      type: "expression",
      meaning: "嘟嘴生闷气的，娇嗔的",
      example: "Hmph! I'm pouting because you forgot our word review!",
      expression: "f07",
      choreo: "poutTurn",
      sparkle: "💨"
    },
    {
      id: "friendly",
      word: "Friendly",
      emoji: "🥰",
      phonetic: "/ˈfrendli/",
      type: "expression",
      meaning: "友好的，亲切的",
      example: "Hello there! It's always wonderful to see a friendly face.",
      expression: "f00",
      motion: { group: "Idle", index: 1 },
      choreo: "sway",
      sparkle: "🌸"
    },
    // --- Physical Motions & Gestures ---
    {
      id: "nod",
      word: "Nod",
      emoji: "👍",
      phonetic: "/nɑːd/",
      type: "motion",
      meaning: "点头（表示同意或认可）",
      example: "Yes, exactly! I nod in agreement—great job!",
      expression: "f04",
      choreo: "nod",
      sparkle: "✅"
    },
    {
      id: "shake",
      word: "Shake",
      emoji: "🙅‍♀️",
      phonetic: "/ʃeɪk/",
      type: "motion",
      meaning: "摇头（表示否定或没关系）",
      example: "No worries! Don't give up—let's try one more time!",
      expression: "f07",
      choreo: "shake",
      sparkle: "💫"
    },
    {
      id: "wink",
      word: "Wink",
      emoji: "😉",
      phonetic: "/wɪŋk/",
      type: "motion",
      meaning: "眨眼（俏皮或鼓励地眨一只眼）",
      example: "Here's a cheerful wink for good luck today!",
      expression: "f00",
      choreo: "wink",
      sparkle: "⭐"
    },
    {
      id: "wave",
      word: "Wave",
      emoji: "👋",
      phonetic: "/weɪv/",
      type: "motion",
      meaning: "挥手打招呼",
      example: "Hi there! Wave hello whenever you start practicing!",
      expression: "f04",
      motion: { group: "Tap", index: 0 },
      choreo: "sway",
      sparkle: "👋"
    },
    {
      id: "bow",
      word: "Bow",
      emoji: "🙇‍♀️",
      phonetic: "/baʊ/",
      type: "motion",
      meaning: "鞠躬致意",
      example: "Thank you very much! That's a polite bow.",
      expression: "f00",
      choreo: "bow",
      sparkle: "🎀"
    },
    {
      id: "confused",
      word: "Confused",
      emoji: "🤔",
      phonetic: "/kənˈfjuːzd/",
      type: "motion",
      meaning: "困惑的，歪头思考的",
      example: "Hmm, I'm a bit confused. Could you explain that again?",
      expression: "f07",
      choreo: "tiltThink",
      sparkle: "❓"
    },
    {
      id: "cheer",
      word: "Cheer",
      emoji: "🎉",
      phonetic: "/tʃɪr/",
      type: "motion",
      meaning: "欢呼，加油打气",
      example: "Hooray! Keep up the amazing English practice!",
      expression: "f04",
      motion: { group: "Tap", index: 1 },
      choreo: "cheer",
      sparkle: "🎉"
    },
    {
      id: "sleepy",
      word: "Sleepy",
      emoji: "😴",
      phonetic: "/ˈsliːpi/",
      type: "motion",
      meaning: "困倦的，打瞌睡的",
      example: "Yawn... I'm feeling a little sleepy. Let's wake up with a word!",
      expression: "f03",
      choreo: "sleepy",
      sparkle: "💤"
    },
    {
      id: "lecture",
      word: "Lecture",
      emoji: "👩‍🏫",
      phonetic: "/ˈlektʃər/",
      type: "motion",
      meaning: "讲解，授课",
      example: "Look at the blackboard and follow along with me!",
      expression: "f01",
      motion: { group: "Tap", index: 0 },
      choreo: "lecture",
      sparkle: "📝"
    },
    {
      id: "strictWarn",
      word: "Strict",
      emoji: "🤨",
      phonetic: "/strɪkt/",
      type: "expression",
      meaning: "严肃纠错",
      example: "Pay close attention! Let's fix that mistake right away.",
      expression: "f07",
      choreo: "strictWarn",
      sparkle: "⚠️"
    },
    {
      id: "refuse",
      word: "Refuse",
      emoji: "😖",
      phonetic: "/rɪˈfjuːz/",
      type: "motion",
      meaning: "害羞拒绝",
      example: "Hey! Please focus on the lesson instead of poking there!",
      expression: "f06",
      choreo: "refuse",
      sparkle: "💦"
    },
    {
      id: "furious",
      word: "Furious",
      emoji: "💢",
      phonetic: "/ˈfjʊriəs/",
      type: "expression",
      meaning: "生气警告",
      example: "That's enough! Focus on the blackboard right now!",
      expression: "f02",
      choreo: "furious",
      sparkle: "💢"
    }
  ];

  // Body part click reactions (normalized relX/relY zones)
  const BODY_REACTIONS = {
    headTop: [
      { action: "happy", en: "Hehe, thanks for the head pat! Ready to learn a new word?", zh: "嘿嘿，谢谢摸头！感觉充满干劲啦，继续加油学习吧～" },
      { action: "shy", en: "Pat my head anytime! That feels so comforting~", zh: "随时都可以摸摸头哦，感觉好温暖呀～" }
    ],
    face: [
      { action: "wink", en: "Boo! Did you tap my cheek to say hello?", zh: "呀！戳我脸颊是在跟我打招呼吗？记住 cheek（脸颊）哦！" },
      { action: "happy", en: "Hehe, you're smiling too! Let's look at the next word.", zh: "嘿嘿，看你心情不错，我们一起看下一个词吧！" }
    ],
    bodyUpper: [
      { action: "wave", en: "Hey there! Tap my shoulder whenever you want to practice!", zh: "嗨！想练英语或听我讲课时随时拍拍我的肩膀哦！" },
      { action: "excited", en: "I'm all ears! Let's practice together!", zh: "我随时都在！一起来攻克今天的词单吧！" }
    ],
    privacyChest: [
      { action: "refuse", en: "Hey! Please focus on the blackboard and don't poke there!", zh: "请专心看黑板学习，不要乱点这里！" },
      { action: "refuse", en: "Whoa—hands off! Keep your eyes on the lesson!", zh: "喂！不要乱碰这里，快把注意力放回学习上！" }
    ],
    privacySkirt: [
      { action: "refuse", en: "Hey! Mind my dress—please focus on studying!", zh: "哎呀！不要乱扯裙摆啦，请专心看黑板学习！" },
      { action: "refuse", en: "Stop poking there! Let's get back to our English words!", zh: "不许乱点这里哦！快认真看词条啦！" }
    ],
    privacyFurious: [
      { action: "furious", en: "I've warned you several times! I'm really upset—focus on studying!", zh: "已经提醒过你好几次了！我要生气啦，先冷静几秒钟，请你认真学习！" }
    ],
    privacyCooldown: [
      { action: "pouting", en: "Hmph! Still cooling down—please behave and focus on the lesson!", zh: "哼！还在生气冷却中，请先老老实实专心学习！" }
    ]
  };

  let app = null;
  let model = null;
  let modelBodyBounds = null;
  let baseWidth = 260;
  let baseHeight = 460;
  let currentScale = 1.0;
  let lipSyncTarget = 0;
  let lipSyncCurrent = 0;
  let activeChoreo = null; // { kind, startTime, duration }
  let onBodyTapCallback = null;
  let currentModelUrl = "";
  let strictMode = false;
  let privacyStrikeCount = 0;
  let lastPrivacyStrikeAt = 0;
  let privacyCooldownUntil = 0;

  function measureFullBodyBounds(m) {
    const im = m && m.internalModel;
    const fallback = {
      x: 0,
      y: 0,
      width: (im && im.originalWidth) || 2400,
      height: (im && im.originalHeight) || 4500,
    };
    if (!im) return fallback;
    try {
      if (typeof im.update === "function") im.update(0, performance.now());
      const ids = typeof im.getDrawableIDs === "function" ? im.getDrawableIDs() : [];
      const count = ids.length || (im.coreModel && typeof im.coreModel.getDrawableCount === "function" ? im.coreModel.getDrawableCount() : 0);
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      const tmp = {};
      for (let i = 0; i < count; i++) {
        const id = ids[i] || "";
        if (/hitarea/i.test(id)) continue;
        if (im.coreModel && typeof im.coreModel.getDrawableOpacity === "function" && im.coreModel.getDrawableOpacity(i) <= 0.01) continue;
        const b = im.getDrawableBounds(i, tmp);
        if (!Number.isFinite(b.x) || !Number.isFinite(b.y) || b.width <= 0 || b.height <= 0) continue;
        if (b.x < minX) minX = b.x;
        if (b.x + b.width > maxX) maxX = b.x + b.width;
        if (b.y < minY) minY = b.y;
        if (b.y + b.height > maxY) maxY = b.y + b.height;
      }
      if (Number.isFinite(minX) && maxX > minX && maxY > minY) {
        return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
      }
    } catch (e) {
      console.warn("measureFullBodyBounds fallback:", e);
    }
    return fallback;
  }

  function getDimensions(scale = currentScale) {
    const s = Math.max(0.45, Math.min(1.65, Number(scale) || 1.0));
    return {
      width: Math.round(baseWidth * s),
      height: Math.round(baseHeight * s),
    };
  }

  async function init(modelUrl, scale = 1.0) {
    currentScale = scale;
    const canvas = document.getElementById("live2d-canvas");

    // Disable built-in Japanese audio from motion3.json so only English speaks
    if (window.PIXI && PIXI.live2d) {
      if (PIXI.live2d.SoundManager) PIXI.live2d.SoundManager.volume = 0;
      if (PIXI.live2d.Live2DModel && PIXI.live2d.Live2DModel.registerTicker) {
        PIXI.live2d.Live2DModel.registerTicker(PIXI.Ticker);
      }
    }

    const w = Math.round(baseWidth * currentScale);
    const h = Math.round(baseHeight * currentScale);

    if (!app) {
      app = new PIXI.Application({
        view: canvas,
        width: w,
        height: h,
        transparent: true,
        backgroundAlpha: 0,
        clearBeforeRender: true,
        preserveDrawingBuffer: false,
        antialias: true,
        autoDensity: true,
        resolution: window.devicePixelRatio || 1,
      });

      app.ticker.add(onFrameTick);
    } else {
      app.renderer.resize(w, h);
    }

    await loadModel(modelUrl);
  }

  const LOCAL_HARU_URL = "models/haru/haru_greeter_t03.model3.json";
  const REMOTE_HARU_URL = "https://cdn.jsdelivr.net/gh/guansss/pixi-live2d-display/test/assets/haru/haru_greeter_t03.model3.json";

  async function loadModel(modelUrl) {
    const loaderEl = document.getElementById("pet-loading");
    loaderEl.classList.remove("hidden");
    loaderEl.querySelector("span").textContent = "Loading Haru...";

    // Prefer bundled local Haru if user has default CDN URL or empty URL
    let primaryUrl = (modelUrl || "").trim();
    if (!primaryUrl || primaryUrl === REMOTE_HARU_URL) {
      primaryUrl = LOCAL_HARU_URL;
    }

    const candidates = primaryUrl === LOCAL_HARU_URL
      ? [LOCAL_HARU_URL, REMOTE_HARU_URL]
      : [primaryUrl, LOCAL_HARU_URL];

    let lastErr = null;
    for (const candidate of candidates) {
      try {
        if (model) {
          app.stage.removeChild(model);
          model.destroy();
          model = null;
        }

        HostBridge.log(`Loading Live2D model from: ${candidate}`);
        currentModelUrl = candidate;
        model = await PIXI.live2d.Live2DModel.from(candidate, {
          autoInteract: false,
        });

        app.stage.addChild(model);
        modelBodyBounds = measureFullBodyBounds(model);
        if (modelBodyBounds.width > 0 && modelBodyBounds.height > 0) {
          const aspect = modelBodyBounds.width / modelBodyBounds.height;
          baseHeight = 460;
          baseWidth = Math.max(210, Math.min(310, Math.round(baseHeight * aspect) + 26));
        }
        layoutModel();
        loaderEl.classList.add("hidden");
        HostBridge.log(`Live2D loaded OK! internal=${model.internalModel.originalWidth}x${model.internalModel.originalHeight} fullBody=${Math.round(modelBodyBounds.width)}x${Math.round(modelBodyBounds.height)} base=${baseWidth}x${baseHeight} scale=${model.scale.x.toFixed(3)}`);

        // Friendly welcome animation
        setTimeout(() => performAction("wave"), 400);
        HostBridge.reportHitRects();
        return;
      } catch (err) {
        lastErr = err;
        HostBridge.log(`Live2D candidate failed (${candidate}): ${err?.message || err}`);
        console.error("Live2D load error:", candidate, err);
      }
    }

    loaderEl.querySelector("span").textContent = `Live2D load failed: ${lastErr?.message || "unknown error"}`;
  }

  function layoutModel() {
    if (!app || !model) return;
    const { width: w, height: h } = getDimensions(currentScale);
    app.renderer.resize(w, h);

    const wrap = document.getElementById("pet-canvas-wrap");
    wrap.style.width = `${w}px`;
    wrap.style.height = `${h}px`;

    // Proportionally fit Haru's full body (from hair top to shoes) at EVERY scale
    const bounds = modelBodyBounds || {
      x: 0,
      y: 0,
      width: model.internalModel.originalWidth || 2400,
      height: model.internalModel.originalHeight || 4500,
    };
    const fitScale = Math.min((w * 0.94) / bounds.width, (h * 0.96) / bounds.height);
    model.anchor.set(0, 0);
    model.scale.set(fitScale);
    model.x = (w - bounds.width * fitScale) * 0.5 - bounds.x * fitScale;
    model.y = (h - bounds.height * fitScale) * 0.5 - bounds.y * fitScale;
  }

  function setScale(scale) {
    currentScale = Math.max(0.45, Math.min(1.65, Number(scale) || 1.0));
    layoutModel();
    HostBridge.reportHitRects();
  }

  function lookAtGlobal(globalX, globalY) {
    if (!model) return;
    const canvas = document.getElementById("live2d-canvas");
    const rect = canvas.getBoundingClientRect();
    const localX = globalX - rect.left;
    const localY = globalY - rect.top;
    // Focus smoothly within a soft radius around Haru
    model.focus(localX, localY);
  }

  function setLipSync(level) {
    lipSyncTarget = Math.max(0, Math.min(1, level));
  }

  function spawnSparkle(emoji = "✨") {
    const layer = document.getElementById("pet-sparkle-layer");
    if (!layer) return;
    const el = document.createElement("div");
    el.className = "sparkle-float";
    el.textContent = emoji;
    el.style.left = `${35 + Math.random() * 35}%`;
    el.style.top = `${16 + Math.random() * 25}%`;
    layer.appendChild(el);
    setTimeout(() => el.remove(), 1350);
  }

  function performAction(actionId) {
    const item = ACTIONS_CATALOG.find((a) => a.id === actionId) || ACTIONS_CATALOG[0];
    if (!item || !model) return item;

    try {
      if (item.expression) {
        model.expression(item.expression);
      }
      if (item.motion) {
        model.motion(item.motion.group, item.motion.index, 3);
      }
    } catch (e) {
      console.warn("Motion/expression warning:", e);
    }

    if (item.choreo) {
      activeChoreo = {
        kind: item.choreo,
        startTime: performance.now(),
        duration: item.choreo === "sleepy" ? 2600 : 1650,
      };
    }

    if (item.sparkle) spawnSparkle(item.sparkle);
    return item;
  }

  function setStrictMode(enabled) {
    strictMode = !!enabled;
    if (!model) return;
    try {
      model.expression(strictMode ? "f07" : "f00");
    } catch { }
  }

  function playIdleAction() {
    if (!model) return;
    if (strictMode) {
      try { model.expression("f07"); } catch { }
      return;
    }
    const idleIdx = Math.floor(Math.random() * 3);
    try {
      model.motion("Idle", idleIdx, 1);
    } catch { }
  }

  // Handle clicks on Haru's body & head zones using normalized (relX, relY)
  function handleCanvasClick(clientX, clientY) {
    if (!model) return;
    const canvas = document.getElementById("live2d-canvas");
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;
    const relX = localX / rect.width;
    const relY = localY / rect.height;

    // Ignore clicks far outside Haru's silhouette margins
    if (relX < 0.14 || relX > 0.86 || relY < 0.04 || relY > 0.98) return;

    const now = Date.now();
    let hitAreas = [];
    try {
      hitAreas = model.hitTest(localX, localY) || [];
    } catch { }

    let zone = "bodyUpper";
    let isPrivacy = false;

    if (hitAreas.includes("Head") || relY < 0.34) {
      zone = relY < 0.21 ? "headTop" : "face";
      // Polite head interaction clears recent privacy warning strikes
      privacyStrikeCount = 0;
    } else if (relY >= 0.36 && relY <= 0.56 && relX >= 0.25 && relX <= 0.75) {
      zone = "privacyChest";
      isPrivacy = true;
    } else if (relY >= 0.64) {
      zone = "privacySkirt";
      isPrivacy = true;
    } else {
      zone = "bodyUpper";
    }

    let pool = BODY_REACTIONS[zone] || BODY_REACTIONS.bodyUpper;
    let strikeInfo = { isPrivacy, strikeCount: 0, inCooldown: false };

    if (isPrivacy) {
      if (now < privacyCooldownUntil) {
        pool = BODY_REACTIONS.privacyCooldown;
        strikeInfo = { isPrivacy: true, strikeCount: privacyStrikeCount, inCooldown: true };
      } else {
        if (now - lastPrivacyStrikeAt > 25000) {
          privacyStrikeCount = 0;
        }
        privacyStrikeCount++;
        lastPrivacyStrikeAt = now;
        if (privacyStrikeCount >= 3) {
          privacyCooldownUntil = now + 10000;
          pool = BODY_REACTIONS.privacyFurious;
          strikeInfo = { isPrivacy: true, strikeCount: privacyStrikeCount, inCooldown: false, furious: true };
        } else {
          strikeInfo = { isPrivacy: true, strikeCount: privacyStrikeCount, inCooldown: false, furious: false };
        }
      }
    }

    const chosen = pool[Math.floor(Math.random() * pool.length)];
    performAction(chosen.action);

    if (onBodyTapCallback) {
      onBodyTapCallback(zone, chosen, strikeInfo);
    }
  }

  // Per-frame Lip-Sync + Procedural Live2D Choreographies
  function onFrameTick() {
    if (!model || !model.internalModel || !model.internalModel.coreModel) return;
    const core = model.internalModel.coreModel;

    // Smooth Lip-Sync
    lipSyncCurrent += (lipSyncTarget - lipSyncCurrent) * 0.35;
    if (lipSyncCurrent > 0.015) {
      try {
        core.setParameterValueById("ParamMouthOpenY", Math.min(1, lipSyncCurrent));
      } catch { }
    }

    // Smooth Procedural Choreography overlays (Nod, Shake, Wink, Bow, Bounce, Shy, Sleepy...)
    if (activeChoreo) {
      const now = performance.now();
      const elapsed = now - activeChoreo.startTime;
      const t = Math.min(1, elapsed / activeChoreo.duration);
      const env = Math.sin(t * Math.PI); // Smooth ease-in / ease-out envelope

      const setP = (id, val) => {
        try { core.setParameterValueById(id, val); } catch { }
      };

      switch (activeChoreo.kind) {
        case "nod":
          setP("ParamAngleY", -22 * Math.abs(Math.sin(t * Math.PI * 2)) * env);
          break;
        case "shake":
          setP("ParamAngleX", 26 * Math.sin(t * Math.PI * 3.5) * env);
          break;
        case "wink":
          setP("ParamEyeROpen", Math.max(0, 1 - env * 1.4));
          setP("ParamEyeLSmile", 0.8 * env);
          setP("ParamAngleZ", 12 * env);
          break;
        case "bow":
          setP("ParamAngleY", -28 * env);
          setP("ParamBodyAngleZ", -5 * env);
          break;
        case "bounce":
          setP("ParamAngleZ", 10 * Math.sin(t * Math.PI * 2) * env);
          setP("ParamBodyAngleZ", 6 * Math.sin(t * Math.PI * 2) * env);
          break;
        case "cheer":
          setP("ParamAngleY", 14 * Math.sin(t * Math.PI * 3) * env);
          setP("ParamAngleZ", 14 * Math.sin(t * Math.PI * 2) * env);
          setP("ParamBodyAngleZ", 8 * Math.sin(t * Math.PI * 2) * env);
          break;
        case "shyTilt":
          setP("ParamTere", 1.0 * env);
          setP("ParamAngleZ", -16 * env);
          setP("ParamAngleY", -8 * env);
          break;
        case "startle":
          setP("ParamAngleY", 16 * env);
          setP("ParamBodyAngleX", -6 * env);
          break;
        case "droop":
          setP("ParamAngleY", -16 * env);
          setP("ParamAngleZ", -8 * env);
          break;
        case "poutTurn":
          setP("ParamAngleX", -22 * env);
          setP("ParamAngleZ", 8 * env);
          break;
        case "tiltThink":
          setP("ParamAngleZ", 24 * env);
          setP("ParamAngleX", 10 * env);
          break;
        case "sway":
          setP("ParamBodyAngleZ", 7 * Math.sin(t * Math.PI * 2) * env);
          setP("ParamAngleZ", 8 * Math.sin(t * Math.PI * 2) * env);
          break;
        case "sleepy":
          setP("ParamEyeLOpen", Math.max(0.15, 1 - env * 0.85));
          setP("ParamEyeROpen", Math.max(0.15, 1 - env * 0.85));
          setP("ParamAngleY", -14 * env);
          setP("ParamAngleZ", 12 * Math.sin(t * Math.PI) * env);
          break;
        case "lecture":
          setP("ParamAngleY", 8 * Math.sin(t * Math.PI * 2) * env);
          setP("ParamAngleX", -10 * env);
          setP("ParamBodyAngleZ", 5 * Math.sin(t * Math.PI * 2) * env);
          setP("ParamArmRA", 0.55 * env);
          break;
        case "strictWarn":
          setP("ParamBrowLY", -0.65 * env);
          setP("ParamBrowRY", -0.65 * env);
          setP("ParamAngleX", 18 * Math.sin(t * Math.PI * 3) * env);
          setP("ParamArmLA", -0.5 * env);
          setP("ParamArmRA", -0.5 * env);
          break;
        case "refuse":
          setP("ParamTere", 1.0 * env);
          setP("ParamBrowLY", -0.5 * env);
          setP("ParamBrowRY", -0.5 * env);
          setP("ParamAngleX", 22 * Math.sin(t * Math.PI * 3.5) * env);
          setP("ParamBodyAngleX", -8 * env);
          setP("ParamArmLA", -0.75 * env);
          setP("ParamArmRA", -0.75 * env);
          break;
        case "furious":
          setP("ParamBrowLY", -0.95 * env);
          setP("ParamBrowRY", -0.95 * env);
          setP("ParamAngleX", 28 * Math.sin(t * Math.PI * 4.5) * env);
          setP("ParamAngleY", -10 * env);
          setP("ParamBodyAngleZ", -7 * env);
          break;
      }

      if (t >= 1) {
        activeChoreo = null;
      }
    } else if (strictMode) {
      // Hold subtle serious attentive mentor posture while idle in strict mode
      try {
        core.setParameterValueById("ParamBrowLY", -0.35);
        core.setParameterValueById("ParamBrowRY", -0.35);
        core.setParameterValueById("ParamArmLA", -0.45);
        core.setParameterValueById("ParamArmRA", -0.45);
      } catch { }
    }
  }

  return {
    ACTIONS_CATALOG,
    BODY_REACTIONS,
    init,
    loadModel,
    setScale,
    getDimensions,
    lookAtGlobal,
    setLipSync,
    setStrictMode,
    performAction,
    playIdleAction,
    handleCanvasClick,
    spawnSparkle,
    getModelUrl: () => currentModelUrl,
    onBodyTap(fn) { onBodyTapCallback = fn; },
  };
})();
