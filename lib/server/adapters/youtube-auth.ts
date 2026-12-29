import { randomUUID } from "node:crypto";

interface ParentPort {
  on(event: "message", fn: (event: { data: Reply }) => void): void;
  off(event: "message", fn: (event: { data: Reply }) => void): void;
  postMessage(value: unknown): void;
}

type Authorization = string | { jar: string };
type Reply = { type: string; id: string; browser?: Authorization };

export function requestSubtitleBrowser(
  videoId: string,
  prompt = false,
  audio = false,
  nativeOnly = false,
  timeoutMs = 60_000
): Promise<Authorization | undefined> {
  const port = (process as NodeJS.Process & { parentPort?: ParentPort }).parentPort;
  if (!port) return Promise.resolve(undefined);
  const id = randomUUID();
  return new Promise((resolve) => {
    function finish(browser?: Authorization) {
      clearTimeout(timer);
      port!.off("message", receive);
      resolve(browser);
    }
    function receive({ data }: { data: Reply }) {
      if (data?.type !== "youtube-subtitle-reply" || data.id !== id) return;
      const browser = data.browser;
      if (typeof browser === "object" && browser?.jar?.startsWith("# Netscape HTTP Cookie File")) return finish(browser);
      if (nativeOnly) return finish(undefined);
      finish(typeof browser === "string" && ["chrome", "edge", "firefox", "safari"].includes(browser) ? browser : undefined);
    }
    const timer = setTimeout(finish, Math.max(100, timeoutMs));
    port.on("message", receive);
    port.postMessage(
      nativeOnly
        ? { type: "youtube-subtitle-auth", videoId, id, prompt, audio, nativeOnly: true }
        : { type: "youtube-subtitle-auth", videoId, id, prompt, audio }
    );
  });
}
