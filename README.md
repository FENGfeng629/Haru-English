<div align="center">

<p align="center">
  <img src="wwwroot/assets/haru-icon.png" alt="HaruMate" width="110" />
</p>

# HaruMate

**专为电脑桌面用户打造的 2D 透明悬浮学习搭子 — 帮你秒懂专业软件英文界面里的每一个按钮与快捷键**  
*A transparent 2D Live2D desktop companion for PC — helping you quickly master English UI buttons, panels, and hotkeys in desktop software.*

[![Platform: Windows](https://img.shields.io/badge/Desktop-Windows%2010%2F11-0078D6?style=flat-square)](#)
[![macOS Desktop: Planned](https://img.shields.io/badge/Desktop-macOS%20Planned-lightgrey?style=flat-square)](#)
[![Live2D Cubism 4](https://img.shields.io/badge/Live2D-PixiJS%20%2B%20Cubism%204-ff69b4?style=flat-square)](#)

</div>

---

## ✨ 这是什么软件？ / What Is This?

在电脑上使用 **Blender 3D、IDE 编辑器、AI 工具** 或看海外软件教程时，很多人不是英语不好，而是**不知道软件界面上那一个个英文按钮、菜单选项和快捷键到底代表什么功能**。  
**HaruMate** 是一款常驻你电脑桌面的轻量化 2D 学习桌宠——不切手机、不打断工作流，让你开着软件干活的同时，快速把界面英文按钮和键位记住：

When using desktop software like **Blender 3D**, **code editors**, or **AI IDEs**, the biggest hurdle is often **not knowing what each English UI button, menu item, and shortcut key actually does**.  
**HaruMate** sits gently on your desktop as a transparent 2D companion so you can learn software UI vocabulary and hotkeys right beside the apps you use every day:

- 🖱️ **软件界面按钮 & 键位图谱 / Software UI Buttons & Keybinds**  
  聚焦桌面专业工具（内置 **Blender 3D**、**Antigravity**、**编程开发与报错**），每张词卡直接标明 **`界面位置`** + **`英文按钮原名`** + **`快捷键角标 (如 Ctrl+B / Ctrl+I)`** + **`中文功能解释`**。  
  *Built around real desktop workflows (**Blender 3D**, **Antigravity**, **Dev & Compiler terms**), showing each button's **UI location**, **English label**, **hotkey badge**, and clear function.*

- ⏰ **待机定时自动轻抽查 / Idle Auto-Quiz Companion**  
  当桌面无操作或待机达到设定时间（支持 `5 / 12 / 30` 分钟自定义）时，桌宠头顶会自动飘出轻量化气泡进行 1 题抽查或单词速览；鼠标未点击则几秒后自动收起，全屏工作/看视频时自动勿扰隐身，无痛利用桌面碎片时间加深记忆。  
  *Automatically triggers a non-intrusive hover bubble quiz or quick preview after a configurable idle period (`5 / 12 / 30` min), fading out automatically when ignored and pausing automatically in full-screen apps.*

- 🎯 **认按钮 · 找按钮 · 记键位 三向抽查 / 3-Way UI Drills**  
  提供同屏词单速览（支持一键遮住中文自测 + 发音朗读），以及「看英文按钮选功能」「看功能找英文按钮」「看操作记快捷键」三向互考。  
  *Features a scannable word list with audio & click-to-reveal self-check, plus 3-way quizzes (Button → Meaning, Meaning → Button, Action → Hotkey).*

- 📅 **错题重练 & 北京时间日历复习 / Mistake Drill & Calendar Review**  
  自动按真实学习日期记录学过的按钮词条（跳过未学习日），随时按日历或错题本回顾巩固，学过的界面词不再遗忘。  
  *Automatically logs studied days on a clean calendar (skipping inactive days) alongside a dedicated mistake drill.*

- 🎙️ **桌面沉浸式陪伴 & 扩展词库 / Desktop Companion & Custom Packs**  
  支持桌面透明置顶、微软 Edge 英/美高清发音、自定义 AI 接口对话，并支持导入自定义 JSON 词库（已附带托福等扩展词汇包）。  
  *Includes transparent always-on-top overlay, free Microsoft Edge UK/US voices, custom AI chat, and JSON pack imports (including optional TOEFL pack).*

---

## 💻 桌面端平台支持 / Desktop Support

- **Windows 10 / 11（已支持 / Available）**：基于 `WPF + WebView2 + PixiJS + Cubism 4` 构建，支持透明悬浮、全局快捷键（`Alt+Q` / `Alt+R` / `Alt+T`）与开机自启。  
  *Native Windows desktop overlay powered by `WPF, WebView2, PixiJS & Cubism 4` with global hotkeys and auto-launch.*
- **macOS 桌面端（规划中 / Planned）**：专注桌面端跨平台适配，后续计划将现有 Web 前端核心迁移至 Electron / Tauri 以推出 macOS 桌面版本。  
  *Desktop-only roadmap: planning a macOS desktop release by porting the web UI core to Electron / Tauri.*

---

## 🚀 快速开始 / Quick Start

### 方式一：直接下载运行（推荐）
前往本仓库 **[Releases](https://github.com/FENGfeng629/Haru-English/releases)** 页面下载最新压缩包，解压后双击 `HaruEnglishPet.exe` 即可运行。

> 环境要求：Windows 10 / 11 (x64)，需安装 [.NET 10 Desktop Runtime](https://dotnet.microsoft.com/) 与 Microsoft Edge WebView2 Runtime（Windows 11 默认自带）。

### 方式二：从源码编译运行

```powershell
# 1. 克隆仓库
git clone https://github.com/FENGfeng629/Haru-English.git
cd Haru-English

# 2. 编译 Release 版本
dotnet build HaruEnglishPet.csproj -c Release

# 3. 运行程序
.\bin\Release\net10.0-windows10.0.19041.0\HaruEnglishPet.exe
```

也可以直接双击项目根目录的 `启动Haru桌宠.bat` 启动。

## 📌 致谢与声明 / Credits

- Live2D 示例模型 `haru_greeter_t03` 及 Cubism Core 归 Live2D Inc. 所有，请遵守 [Live2D Free Material License](https://www.live2d.com/eula/live2d-free-material-license-agreement_en.html) 使用。
