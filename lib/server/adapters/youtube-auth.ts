import { randomUUID } from "node:crypto";

interface ParentPort {
  on(event: "message", fn: (event: { data: Reply }) => void): void;
  off(event: "message", fn: (event: { data: Reply }) => void): void;
  postMessage(value: unknown): void;
}

type Authorization = string | { jar: string };
type Reply = { type: string; id: string; browser?: Authorization };

export function requestSubtitleBrowser(videoId: string, prompt = false, audio = false): Promise<Authorization | undefined> {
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
      finish(typeof browser === "string" && ["chrome", "edge", "firefox", "safari"].includes(browser) ? browser : undefined);
    }
    const timer = setTimeout(finish, 60_000);
    port.on("message", receive);
    port.postMessage({ type: "youtube-subtitle-auth", videoId, id, prompt, audio });
  });
}
