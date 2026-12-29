import { execFile, execFileSync } from "node:child_process";
import { ProxyAgent, Socks5ProxyAgent, type Dispatcher } from "undici";
import { getAppSettings } from "./db";

let cachedMacProxy: { value: string | null; expiresAt: number } | null = null;
let inFlightMacProxyProbe: Promise<string | null> | null = null;
const dispatcherCache = new Map<string, Dispatcher>();

function parseMacProxyOutput(out: string): string | null {
  const getVal = (key: string): string | null => {
    const m = out.match(new RegExp(`\\b${key}\\s*:\\s*([^\\s\\n]+)`));
    return m ? m[1].trim() : null;
  };
  if (getVal("HTTPSEnable") === "1") {
    const host = getVal("HTTPSProxy");
    const port = getVal("HTTPSPort");
    if (host && port) return `http://${host}:${port}`;
  }
  if (getVal("HTTPEnable") === "1") {
    const host = getVal("HTTPProxy");
    const port = getVal("HTTPPort");
    if (host && port) return `http://${host}:${port}`;
  }
  if (getVal("SOCKSEnable") === "1") {
    const host = getVal("SOCKSProxy");
    const port = getVal("SOCKSPort");
    if (host && port) return `socks5://${host}:${port}`;
  }
  return null;
}

function refreshMacSystemProxyAsync(): Promise<string | null> {
  if (process.platform !== "darwin") return Promise.resolve(null);
  if (inFlightMacProxyProbe) return inFlightMacProxyProbe;
  const task = new Promise<string | null>((resolve) => {
    execFile(
      "/usr/sbin/scutil",
      ["--proxy"],
      { encoding: "utf8", timeout: 2000 },
      (err, stdout) => {
        const detected = err ? null : parseMacProxyOutput(String(stdout ?? ""));
        cachedMacProxy = { value: detected, expiresAt: Date.now() + 120_000 };
        resolve(detected);
      }
    );
  }).finally(() => {
    if (inFlightMacProxyProbe === task) inFlightMacProxyProbe = null;
  });
  inFlightMacProxyProbe = task;
  return task;
}

export function detectMacSystemProxy(): string | null {
  if (process.platform !== "darwin") return null;
  if (cachedMacProxy) {
    if (cachedMacProxy.expiresAt <= Date.now()) {
      // Stale-while-revalidate asynchronously so subsequent requests never block the event loop.
      void refreshMacSystemProxyAsync();
    }
    return cachedMacProxy.value;
  }

  let detected: string | null = null;
  try {
    const out = execFileSync("/usr/sbin/scutil", ["--proxy"], {
      encoding: "utf8",
      timeout: 2000,
    });
    detected = parseMacProxyOutput(out);
  } catch {
    detected = null;
  }

  cachedMacProxy = { value: detected, expiresAt: Date.now() + 120_000 };
  return detected;
}

function resolveConfiguredOrEnvProxy(): { decided: boolean; value: string | null } {
  if (process.env.NODE_ENV === "test") return { decided: true, value: null };

  let proxyMode: "system" | "custom" | "direct" = "system";
  let proxyUrl = "";
  try {
    const settings = getAppSettings();
    proxyMode = settings.proxyMode;
    proxyUrl = settings.proxyUrl;
  } catch {
    proxyMode = "system";
  }

  if (proxyMode === "direct") return { decided: true, value: null };
  if (proxyMode === "custom" && proxyUrl.trim()) {
    return { decided: true, value: proxyUrl.trim() };
  }

  const envProxy =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.ALL_PROXY ||
    process.env.all_proxy;
  if (envProxy?.trim()) return { decided: true, value: envProxy.trim() };

  return { decided: false, value: null };
}

export function resolveEffectiveProxyUrl(): string | null {
  const fixed = resolveConfiguredOrEnvProxy();
  if (fixed.decided) return fixed.value;
  return detectMacSystemProxy();
}

async function resolveEffectiveProxyUrlAsync(signal?: AbortSignal | null): Promise<string | null> {
  const fixed = resolveConfiguredOrEnvProxy();
  if (fixed.decided) return fixed.value;
  if (process.platform !== "darwin") return null;
  if (cachedMacProxy) {
    if (cachedMacProxy.expiresAt <= Date.now()) {
      void refreshMacSystemProxyAsync();
    }
    return cachedMacProxy.value;
  }
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error("Proxy resolution aborted");
  }
  const probe = refreshMacSystemProxyAsync();
  if (!signal) return probe;
  return new Promise<string | null>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason instanceof Error ? signal.reason : new Error("Proxy resolution aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    probe.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

function getDispatcherForProxy(proxyUrl: string): Dispatcher {
  const existing = dispatcherCache.get(proxyUrl);
  if (existing) return existing;
  const agent = proxyUrl.toLowerCase().startsWith("socks")
    ? new Socks5ProxyAgent(proxyUrl)
    : new ProxyAgent({
        uri: proxyUrl,
        headersTimeout: 45_000,
        bodyTimeout: 60_000,
        keepAliveTimeout: 15_000,
      });
  dispatcherCache.set(proxyUrl, agent);
  return agent;
}

function isLocalhostUrl(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

export async function proxyFetch(
  input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const proxyUrl = await resolveEffectiveProxyUrlAsync(init?.signal);
  if (!proxyUrl || isLocalhostUrl(urlStr)) {
    return fetch(input, init);
  }

  const dispatcher = getDispatcherForProxy(proxyUrl);
  return fetch(input, {
    ...init,
    dispatcher,
  } as RequestInit);
}
