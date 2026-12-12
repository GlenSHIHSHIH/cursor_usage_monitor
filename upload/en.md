# Cursor Usage Monitor

> **Language**: **English** | [繁體中文](./tw.md)

Monitor your official **Cursor** plan quotas, on-demand spending, Grok weekly allowance, and per-model API token consumption directly inside **Cursor IDE** — no browser tabs required.

## Screenshots

Inside the editor: dashboard on the side, status-bar pill, and a hover breakdown of model spend.

![Usage dashboard and status bar inside the editor](https://raw.githubusercontent.com/GlenSHIHSHIH/cursor_usage_monitor/main/media/screenshots/en/editor-statusbar.jpg)

Live quotas: Cursor Models, Other Models, Grok Bot, and current-period spend.

![Live quota pools](https://raw.githubusercontent.com/GlenSHIHSHIH/cursor_usage_monitor/main/media/screenshots/en/live-quota.png)

Call details: per-request tokens, cache hit rate, and cost.

![Per-request call details](https://raw.githubusercontent.com/GlenSHIHSHIH/cursor_usage_monitor/main/media/screenshots/en/call-details.png)

## Highlights

- **Live Quota Pools**: Track **Cursor Models**, **Other Models**, **Grok Bot Weekly**, **On-Demand** spend, and **Credit Grants** in real time, aligned with official Cursor Spending metrics.
- **Per-Model Token Analytics & Call Details**: Inspect per-request call history, cache hit rates, conversation & model breakdowns, and per-call billing tags.
- **Multi-Source Local Auth Fallback**: Automatically detects signed-in credentials in order: **Cursor IDE (`state.vscdb`) → Cursor CLI (`auth.json`) → Grok Bot (`sand-secrets.json`)**, decrypted locally in memory via OS Keychain.
- **Built-in Official Browser PKCE Login**: Works even if Cursor IDE is signed out or not installed — one-click official Cursor browser sign-in with cancellation and sign-out support; tokens are stored securely in VS Code `SecretStorage` (IDE) or macOS Keychain (Menu Bar App), never written to plaintext files.
- **Native macOS Menu Bar Companion App**: Lightweight native Swift `NSStatusBar` popover app sharing the same dashboard and 10-language UI.
- **Multi-Currency & Live Exchange Rates**: View spending in `USD`, `TWD`, `JPY`, `CNY`, `HKD`, `EUR`, or `GBP` with live exchange rate updates and built-in fallback rates.
- **10 Languages Built-in**: Full localization in Traditional Chinese (`zh-TW`), Simplified Chinese (`zh-CN`), English (`en`), Japanese (`ja`), Korean (`ko`), Spanish (`es`), French (`fr`), German (`de`), Portuguese Brazil (`pt-BR`), and Russian (`ru`), with `auto` editor locale detection.
- **Quick Access Anywhere**:
  - Bottom **Status Bar** pill indicator (toggleable via `cursorUsageMonitor.showStatusBar`)
  - Keyboard shortcut: `Cmd+Option+U` (macOS) / `Ctrl+Alt+U` (Windows/Linux)
  - **Editor Title** action button & **Activity Bar** sidebar dashboard

## Privacy & Security

- **Multi-Source Local Auth Fallback**: Signed-in credentials are detected locally in order — **Cursor IDE (`state.vscdb`) → Cursor CLI (`auth.json`) → Grok Bot (`sand-secrets.json`)** — and decrypted in memory only via the OS Keychain. Source files are read-only and never modified.
- **Built-in Official Browser PKCE Login**: One-click official Cursor browser sign-in works even when Cursor IDE is signed out or not installed, with cancellation and sign-out. Tokens are stored only in VS Code `SecretStorage` (IDE) or the macOS Keychain (Menu Bar App), and are never written to plaintext files, logs, or third-party servers.
- **No `app.asar` Patching**: Does not alter any Cursor application binaries or installation files.
- **No Telemetry or Credential Exfiltration**: Requests are sent strictly to official Cursor API endpoints (and optional public exchange-rate APIs for currency conversion). Tokens are never logged or transmitted to third parties.

## Disclaimer

This is an **unofficial, community-maintained extension** and is not affiliated with, endorsed by, or officially connected to Cursor / Anysphere, Inc. Displayed quota and spend values rely on Cursor's internal/dashboard APIs and may change if upstream endpoints change.

## Support / Donate

☕ Found this tool helpful for tracking your Cursor quota and saving time?

This is a completely free, ad-free, and tracking-free open-source indie project. If you enjoy using it, consider buying me a coffee to support ongoing maintenance for Cursor API updates and new features!

👉 **Sponsor on Ko-fi**: https://ko-fi.com/M5I62BSS6T

<a href='https://ko-fi.com/M5I62BSS6T' target='_blank'><img height='36' style='border:0px;height:36px;' src='https://storage.ko-fi.com/cdn/kofi2.png?v=6' border='0' alt='Buy Me a Coffee at ko-fi.com' /></a>

Thank you to every supporter — happy coding!