import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import updaterNetRaw from "./updater-net.cjs";
import updaterManifestRaw from "./updater-manifest.cjs";

interface UpdaterManifestModule {
  parseLatestMacYaml: (yamlText: string) => {
    version: string | null;
    path: string | null;
    files: Array<{ url: string; size: number; sha512: string }>;
  };
  buildReleaseFromManifest: (opts: {
    repo: string;
    manifest: {
      version?: string;
      tag?: string;
      prerelease?: boolean;
      releaseUrl?: string;
    };
    macYaml?: string | null;
    arch?: string;
  }) => {
    tag_name: string;
    prerelease: boolean;
    html_url: string;
    assets: Array<{ name: string; size: number; browser_download_url: string }>;
  } | null;
  formatGithubHttpError: (opts: {
    status: number;
    resetEpochSec?: number | null;
    body?: string;
  }) => string;
}

const {
  parseLatestMacYaml,
  buildReleaseFromManifest,
  formatGithubHttpError,
} = updaterManifestRaw as unknown as UpdaterManifestModule;

interface UpdaterNetModule {
  detectMacSystemProxy: (opts?: {
    platform?: string;
    execFileSyncImpl?: (cmd: string, args: string[], opts: unknown) => string;
  }) => string | null;
  buildProxyCandidates: (opts?: {
    proxyMode?: "system" | "custom" | "direct";
    proxyUrl?: string;
    env?: Record<string, string | undefined>;
    systemProxy?: string | null;
  }) => Array<string | null>;
  fetchJsonWithFallback: (
    url: string,
    opts?: {
      proxyMode?: "system" | "custom" | "direct";
      proxyUrl?: string;
      userAgent?: string;
      systemProxy?: string | null;
      useCurl?: boolean;
      curlRunner?: (
        url: string,
        opts?: { proxy?: string | null; userAgent?: string; accept?: string }
      ) => Promise<{
        status: number;
        body: string;
        resetEpochSec?: number | null;
      }>;
    }
  ) => Promise<{
    status: number;
    ok: boolean;
    data: unknown;
    resetEpochSec?: number | null;
    body?: string;
  }>;
  fetchTextWithFallback: (
    url: string,
    opts?: {
      proxyMode?: "system" | "custom" | "direct";
      proxyUrl?: string;
      userAgent?: string;
      accept?: string;
      systemProxy?: string | null;
      useCurl?: boolean;
      curlRunner?: (
        url: string,
        opts?: { proxy?: string | null; userAgent?: string; accept?: string }
      ) => Promise<{
        status: number;
        body: string;
        resetEpochSec?: number | null;
      }>;
    }
  ) => Promise<{
    status: number;
    ok: boolean;
    text: string | null;
    resetEpochSec?: number | null;
  }>;
  downloadFileWithFallback: (
    url: string,
    destPartPath: string,
    opts?: {
      proxyMode?: "system" | "custom" | "direct";
      proxyUrl?: string;
      userAgent?: string;
      totalBytes?: number;
      systemProxy?: string | null;
      useCurl?: boolean;
      onProgress?: (p: {
        transferredBytes: number;
        totalBytes: number;
        percent: number;
      }) => void;
      curlDownloader?: (
        url: string,
        dest: string,
        opts?: {
          proxy?: string | null;
          onProgress?: (p: {
            transferredBytes: number;
            totalBytes: number;
            percent: number;
          }) => void;
        }
      ) => Promise<{ transferredBytes: number; totalBytes: number }>;
    }
  ) => Promise<{ transferredBytes: number; totalBytes: number }>;
}

const {
  buildProxyCandidates,
  detectMacSystemProxy,
  downloadFileWithFallback,
  fetchJsonWithFallback,
  fetchTextWithFallback,
} = updaterNetRaw as unknown as UpdaterNetModule;

describe("Electron OTA updater network transport", () => {
  it("parses macOS scutil --proxy output for HTTPS, HTTP, and SOCKS proxies", () => {
    const httpsProxy = detectMacSystemProxy({
      platform: "darwin",
      execFileSyncImpl: () =>
        "HTTPEnable : 1\nHTTPPort : 1082\nHTTPProxy : 127.0.0.1\nHTTPSEnable : 1\nHTTPSPort : 1082\nHTTPSProxy : 127.0.0.1\n",
    });
    expect(httpsProxy).toBe("http://127.0.0.1:1082");

    const socksProxy = detectMacSystemProxy({
      platform: "darwin",
      execFileSyncImpl: () =>
        "HTTPSEnable : 0\nHTTPEnable : 0\nSOCKSEnable : 1\nSOCKSPort : 1080\nSOCKSProxy : 127.0.0.1\n",
    });
    expect(socksProxy).toBe("socks5://127.0.0.1:1080");
  });

  it("builds ordered proxy + direct fallback candidates for each proxyMode", () => {
    expect(
      buildProxyCandidates({
        proxyMode: "system",
        env: {},
        systemProxy: "http://127.0.0.1:1082",
      })
    ).toEqual(["http://127.0.0.1:1082", null]);

    expect(
      buildProxyCandidates({
        proxyMode: "custom",
        proxyUrl: "http://127.0.0.1:7890",
        env: {},
        systemProxy: "http://127.0.0.1:1082",
      })
    ).toEqual(["http://127.0.0.1:7890", "http://127.0.0.1:1082", null]);

    expect(
      buildProxyCandidates({
        proxyMode: "direct",
        env: {},
        systemProxy: "http://127.0.0.1:1082",
      })
    ).toEqual([null, "http://127.0.0.1:1082"]);
  });

  it("falls back automatically to direct when proxy fails during JSON check", async () => {
    const triedProxies: Array<string | null> = [];
    const curlRunner = vi.fn(
      async (_url: string, opts?: { proxy?: string | null }) => {
        triedProxies.push(opts?.proxy ?? null);
        if (opts?.proxy) {
          throw new Error("curl: (7) Failed to connect to 127.0.0.1 port 1082");
        }
        return {
          status: 200,
          body: JSON.stringify({ tag_name: "v0.2.3" }),
        };
      }
    );

    const res = await fetchJsonWithFallback(
      "https://api.github.com/repos/luqiming19820311/Arbok1/releases/latest",
      {
        proxyMode: "system",
        systemProxy: "http://127.0.0.1:1082",
        useCurl: true,
        curlRunner,
      }
    );

    expect(triedProxies).toEqual(["http://127.0.0.1:1082", null]);
    expect(res.ok).toBe(true);
    expect(res.data).toEqual({ tag_name: "v0.2.3" });
  });

  it("falls back cleanly across proxy candidates during asset download", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arbok-ota-test-"));
    const partPath = path.join(tmpDir, "Arbok-0.2.3-arm64-mac.zip.part");
    const triedProxies: Array<string | null> = [];

    const curlDownloader = vi.fn(
      async (
        _url: string,
        dest: string,
        opts?: {
          proxy?: string | null;
          onProgress?: (p: {
            percent: number;
            transferredBytes: number;
            totalBytes: number;
          }) => void;
        }
      ) => {
        triedProxies.push(opts?.proxy ?? null);
        if (opts?.proxy === "http://127.0.0.1:7890") {
          throw new Error("net::ERR_PROXY_CONNECTION_FAILED");
        }
        fs.writeFileSync(dest, Buffer.alloc(2048, 1));
        opts?.onProgress?.({
          percent: 50,
          transferredBytes: 1024,
          totalBytes: 2048,
        });
        return { transferredBytes: 2048, totalBytes: 2048 };
      }
    );

    try {
      const progressEvents: number[] = [];
      const result = await downloadFileWithFallback(
        "https://github.com/luqiming19820311/Arbok1/releases/download/v0.2.3/Arbok-0.2.3-arm64-mac.zip",
        partPath,
        {
          proxyMode: "custom",
          proxyUrl: "http://127.0.0.1:7890",
          systemProxy: "http://127.0.0.1:1082",
          useCurl: true,
          curlDownloader,
          onProgress: (p) => progressEvents.push(p.percent),
        }
      );

      expect(triedProxies).toEqual([
        "http://127.0.0.1:7890",
        "http://127.0.0.1:1082",
      ]);
      expect(result.transferredBytes).toBe(2048);
      expect(progressEvents).toEqual([50]);
      expect(fs.existsSync(partPath)).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("retries direct/next proxy candidate when GitHub returns 403 rate limit", async () => {
    const triedProxies: Array<string | null> = [];
    const curlRunner = vi.fn(
      async (_url: string, opts?: { proxy?: string | null }) => {
        triedProxies.push(opts?.proxy ?? null);
        if (opts?.proxy) {
          return {
            status: 403,
            body: JSON.stringify({ message: "API rate limit exceeded" }),
            resetEpochSec: 1797646303,
          };
        }
        return {
          status: 200,
          body: JSON.stringify({ tag_name: "v0.3.0" }),
        };
      }
    );

    const res = await fetchJsonWithFallback(
      "https://api.github.com/repos/luqiming19820311/Arbok1/releases/latest",
      {
        proxyMode: "system",
        systemProxy: "http://127.0.0.1:1082",
        useCurl: true,
        curlRunner,
      }
    );

    expect(triedProxies).toEqual(["http://127.0.0.1:1082", null]);
    expect(res.ok).toBe(true);
    expect(res.data).toEqual({ tag_name: "v0.3.0" });
  });

  it("returns 403 with resetEpochSec when all candidates are rate-limited", async () => {
    const curlRunner = vi.fn(async () => ({
      status: 403,
      body: JSON.stringify({ message: "API rate limit exceeded" }),
      resetEpochSec: 1797646303,
    }));

    const res = await fetchJsonWithFallback(
      "https://api.github.com/repos/luqiming19820311/Arbok1/releases/latest",
      {
        proxyMode: "system",
        systemProxy: "http://127.0.0.1:1082",
        useCurl: true,
        curlRunner,
      }
    );

    expect(res.ok).toBe(false);
    expect(res.status).toBe(403);
    expect(res.resetEpochSec).toBe(1797646303);
    const msg = formatGithubHttpError({
      status: res.status,
      resetEpochSec: res.resetEpochSec,
      body: res.body,
    });
    expect(msg).toContain("403");
    expect(msg).toContain("频率");
    expect(msg).not.toContain("检查更新失败");
  });

  it("fetches static latest-mac.yml text and builds a release payload without GitHub API", async () => {
    const sampleYaml = [
      "version: 0.3.0",
      "files:",
      "  - url: Arbok-0.3.0-arm64-mac.zip",
      "    sha512: abc==",
      "    size: 283440516",
      "  - url: Arbok-0.3.0-arm64.dmg",
      "    sha512: def==",
      "    size: 291429669",
      "path: Arbok-0.3.0-arm64-mac.zip",
      "releaseDate: '2026-12-19T01:33:39.816Z'",
    ].join("\n");

    const textRes = await fetchTextWithFallback(
      "https://github.com/luqiming19820311/Arbok1/releases/latest/download/latest-mac.yml",
      {
        proxyMode: "system",
        systemProxy: null,
        useCurl: true,
        curlRunner: vi.fn(async () => ({ status: 200, body: sampleYaml })),
      }
    );

    expect(textRes.ok).toBe(true);
    const parsed = parseLatestMacYaml(textRes.text || "");
    expect(parsed.version).toBe("0.3.0");
    expect(parsed.files).toHaveLength(2);
    expect(parsed.files[0]).toMatchObject({
      url: "Arbok-0.3.0-arm64-mac.zip",
      size: 283440516,
    });

    const release = buildReleaseFromManifest({
      repo: "luqiming19820311/Arbok1",
      manifest: {
        version: "0.3.0",
        tag: "v0.3.0",
        prerelease: false,
        releaseUrl:
          "https://github.com/luqiming19820311/Arbok1/releases/tag/v0.3.0",
      },
      macYaml: textRes.text,
      arch: "arm64",
    });

    expect(release).toEqual({
      tag_name: "v0.3.0",
      prerelease: false,
      html_url:
        "https://github.com/luqiming19820311/Arbok1/releases/tag/v0.3.0",
      assets: [
        {
          name: "Arbok-0.3.0-arm64-mac.zip",
          size: 283440516,
          browser_download_url:
            "https://github.com/luqiming19820311/Arbok1/releases/download/v0.3.0/Arbok-0.3.0-arm64-mac.zip",
        },
        {
          name: "Arbok-0.3.0-arm64.dmg",
          size: 291429669,
          browser_download_url:
            "https://github.com/luqiming19820311/Arbok1/releases/download/v0.3.0/Arbok-0.3.0-arm64.dmg",
        },
      ],
    });
  });

  it("falls back to canonical arm64 asset URLs when latest-mac.yml is missing", () => {
    const release = buildReleaseFromManifest({
      repo: "luqiming19820311/Arbok1",
      manifest: { version: "0.3.0", tag: "v0.3.0", prerelease: false },
      macYaml: null,
      arch: "arm64",
    });

    expect(release?.assets.map((a) => a.name)).toEqual([
      "Arbok-0.3.0-arm64-mac.zip",
      "Arbok-0.3.0-arm64.dmg",
    ]);
    expect(release?.assets[0].browser_download_url).toBe(
      "https://github.com/luqiming19820311/Arbok1/releases/download/v0.3.0/Arbok-0.3.0-arm64-mac.zip"
    );
  });
});
