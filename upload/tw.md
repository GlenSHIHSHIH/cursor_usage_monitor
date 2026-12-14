# Cursor 用量監控（Cursor Usage Monitor）

> **語言切換**：[English](./en.md) | **繁體中文**

免開網頁，直接在 **Cursor IDE** 內即時掌握官方方案配額、On-Demand 花費、Grok 每週額度與各模型 API Token 消耗明細。

## 操作畫面

編輯器內：左側儀表板、底部狀態列，滑過可看模型花費。

![編輯器內的用量面板與狀態列](https://raw.githubusercontent.com/GlenSHIHSHIH/cursor_usage_monitor/main/media/screenshots/en/editor-statusbar.jpg)

即時監控：Cursor Models、Other Models、Grok Bot 與本期花費。

![即時監控](https://raw.githubusercontent.com/GlenSHIHSHIH/cursor_usage_monitor/main/media/screenshots/en/live-quota.png)

呼叫明細：逐筆 Token、快取命中率與費用。

![呼叫明細](https://raw.githubusercontent.com/GlenSHIHSHIH/cursor_usage_monitor/main/media/screenshots/en/call-details.png)

## 核心功能亮點

- **Live Quota Pools（即時配額池監控）**：同步追蹤 **Cursor Models**、**Other Models**、**Grok Bot Weekly**、**On-Demand** 與 **Credit Grants**，數據對齊官方 Spending 頁面。
- **Per-Model Token Analytics & Call Details（模型 Token 分析與逐筆明細）**：完整呈現逐筆呼叫明細、快取命中率（Cache Hit Rate）、對話與模型分組統計，以及按次計費標籤。
- **Multi-Source Local Auth Fallback（多來源本地認證備援）**：依序自動偵測已登入憑證：**Cursor IDE（`state.vscdb`）→ Cursor CLI（`auth.json`）→ Grok Bot（`sand-secrets.json`）**，並透過作業系統鑰匙圈在記憶體中本地解密。
- **Built-in Official Browser PKCE Login（內建官方瀏覽器 PKCE 登入）**：即使 Cursor IDE 已登出或尚未安裝也能使用 — 一鍵開啟官方 Cursor 瀏覽器登入，並支援取消與登出；權杖安全存放於 VS Code `SecretStorage`（IDE）或 macOS 鑰匙圈（選單列 App），絕不寫入明文檔案。
- **Native macOS Menu Bar Companion App（原生 macOS 選單列伴隨 App）**：輕量原生 Swift `NSStatusBar` 彈出式視窗 App，共用同一套儀表板與 10 國語系介面。
- **Multi-Currency & Live Exchange Rates（多幣別與即時匯率）**：支援 `USD` / `TWD` / `JPY` / `CNY` / `HKD` / `EUR` / `GBP` 切換顯示，支援線上即時匯率更新與內建備援匯率。
- **10 Languages Built-in（內建 10 國語系）**：完整支援繁體中文、簡體中文、英文、日文、韓文、西班牙文、法文、德文、巴西葡萄牙文與俄文，並支援 `auto` 自動跟隨編輯器語系。
- **Quick Access（快速存取入口）**：
  - 底部 **Status Bar** 膠囊狀態列（可透過 `cursorUsageMonitor.showStatusBar` 開關）
  - 快捷鍵：`Cmd+Option+U`（macOS） / `Ctrl+Alt+U`（Windows/Linux）
  - 編輯器右上角標題列快速按鈕與左側 Activity Bar 儀表板

## 隱私與資安聲明

- **多來源本地認證備援**：依序從 **Cursor IDE（`state.vscdb`）→ Cursor CLI（`auth.json`）→ Grok Bot（`sand-secrets.json`）** 讀取既有登入憑證，僅透過作業系統鑰匙圈在本地記憶體中解密。來源檔維持唯讀，絕不修改。
- **內建官方瀏覽器 PKCE 登入**：即使 Cursor IDE 已登出或尚未安裝，仍可一鍵完成官方瀏覽器登入，並支援取消與登出。權杖只存放於 VS Code `SecretStorage`（IDE）或 macOS 鑰匙圈（選單列 App），絕不寫入明文檔、日誌或第三方伺服器。
- **無侵入性設計**：不修改 Cursor 主程式 `app.asar` 或系統設定，不干擾編輯器更新與簽章驗證。
- **最小化網路連線**：僅連線至 Cursor 官方 API（及使用者主動/定期更新幣別匯率時的公開匯率介面）。Token 不會被記錄或外傳。

## 免責聲明

本專案為**非官方社群開發之擴充元件**，與 Cursor / Anysphere, Inc. 無官方隸屬或背書關係。各項配額與費用數據取自 Cursor 官方 API，實際計費仍以 Cursor 官方帳單頁面為準。

## 贊助支持

☕ 覺得這個小工具幫你省下時間與荷包嗎？

這是一款完全免費、無廣告、無追蹤的開源獨立開發工具。如果你喜歡這個專案，歡迎請我喝杯咖啡，支持我持續跟進 Cursor 官方 API 更新與開發更多實用功能！

👉 贊助連結（Ko-fi）：https://ko-fi.com/M5I62BSS6T

<a href='https://ko-fi.com/M5I62BSS6T' target='_blank'><img height='36' style='border:0px;height:36px;' src='https://storage.ko-fi.com/cdn/kofi2.png?v=6' border='0' alt='Buy Me a Coffee at ko-fi.com' /></a>

感謝每一位支持者，祝你寫程式順暢、額度控管得心應手！