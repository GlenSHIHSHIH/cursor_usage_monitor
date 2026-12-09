import type { WebviewToExtensionMessage } from "../protocol";

export interface VsCodeApi {
  postMessage(message: WebviewToExtensionMessage): void;
}

interface CursorUsageBridge {
  readonly token: string;
}

declare function acquireVsCodeApi(): VsCodeApi;

declare global {
  interface Window {
    __CURSOR_USAGE_BRIDGE__?: CursorUsageBridge;
  }
}

let bridgeApi: VsCodeApi | null = null;

export function getVsCodeApi(): VsCodeApi {
  if (typeof acquireVsCodeApi === "function") {
    return acquireVsCodeApi();
  }
  if (bridgeApi) return bridgeApi;
  bridgeApi = createMenuBarBridge();
  return bridgeApi;
}

function createMenuBarBridge(): VsCodeApi {
  const token = window.__CURSOR_USAGE_BRIDGE__?.token ?? "";
  if (typeof EventSource === "function" && token) {
    const events = new EventSource(`/events?token=${encodeURIComponent(token)}`);
    events.onmessage = (event) => {
      try {
        const data: unknown = JSON.parse(event.data);
        window.dispatchEvent(new MessageEvent("message", { data }));
      } catch {
        // Ignore malformed SSE payloads.
      }
    };
  }
  return {
    postMessage(message: WebviewToExtensionMessage): void {
      void fetch("/command", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Session-Token": token,
        },
        body: JSON.stringify(message),
      }).catch(() => {
        // Ignore transient network errors when the popover closes or server stops.
      });
    },
  };
}
