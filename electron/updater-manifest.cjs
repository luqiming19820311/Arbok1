function parseLatestMacYaml(yamlText) {
  const text = String(yamlText || "");
  let version = null;
  let pathVal = null;
  const files = [];
  let inFiles = false;
  let current = null;

  const flushCurrent = () => {
    if (current && current.url) {
      files.push({
        url: current.url,
        size: Number(current.size) || 0,
        sha512: current.sha512 || "",
      });
    }
    current = null;
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line.trim() || line.trim().startsWith("#")) continue;

    if (/^files\s*:/.test(line)) {
      inFiles = true;
      continue;
    }

    if (inFiles && /^\S/.test(line)) {
      flushCurrent();
      inFiles = false;
    }

    if (inFiles) {
      const itemStart = line.match(/^\s*-\s*url\s*:\s*(.+)$/);
      if (itemStart) {
        flushCurrent();
        current = { url: stripYamlQuotes(itemStart[1]), size: 0, sha512: "" };
        continue;
      }
      if (current) {
        const sizeMatch = line.match(/^\s+size\s*:\s*(\d+)/);
        if (sizeMatch) {
          current.size = Number.parseInt(sizeMatch[1], 10) || 0;
          continue;
        }
        const shaMatch = line.match(/^\s+sha512\s*:\s*(.+)$/);
        if (shaMatch) {
          current.sha512 = stripYamlQuotes(shaMatch[1]);
          continue;
        }
        const urlMatch = line.match(/^\s+url\s*:\s*(.+)$/);
        if (urlMatch) {
          current.url = stripYamlQuotes(urlMatch[1]);
        }
      }
      continue;
    }

    const versionMatch = line.match(/^version\s*:\s*(.+)$/);
    if (versionMatch) {
      version = stripYamlQuotes(versionMatch[1]);
      continue;
    }
    const pathMatch = line.match(/^path\s*:\s*(.+)$/);
    if (pathMatch) {
      pathVal = stripYamlQuotes(pathMatch[1]);
    }
  }
  flushCurrent();

  return { version, path: pathVal, files };
}

function stripYamlQuotes(raw) {
  const trimmed = String(raw || "").trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function buildReleaseFromManifest({
  repo,
  manifest,
  macYaml = null,
  arch = process.arch === "arm64" ? "arm64" : "x64",
} = {}) {
  if (!repo || !manifest || typeof manifest !== "object") return null;

  const rawVersion = String(manifest.version || manifest.tag || "")
    .trim()
    .replace(/^[vV]/, "");
  if (!rawVersion) return null;

  const tagName = manifest.tag
    ? String(manifest.tag).trim()
    : `v${rawVersion}`;
  const isPrerelease =
    Boolean(manifest.prerelease) || rawVersion.includes("-");
  const downloadBase = `https://github.com/${repo}/releases/download/${encodeURIComponent(tagName)}`;

  const parsedYaml = macYaml ? parseLatestMacYaml(macYaml) : null;
  let assets = [];
  if (
    parsedYaml &&
    (!parsedYaml.version || parsedYaml.version === rawVersion) &&
    parsedYaml.files.length > 0
  ) {
    assets = parsedYaml.files.map((file) => ({
      name: file.url,
      size: file.size || 0,
      browser_download_url: `${downloadBase}/${encodeURIComponent(file.url)}`,
    }));
  } else {
    const zipName = `Arbok-${rawVersion}-${arch}-mac.zip`;
    const dmgName = `Arbok-${rawVersion}-${arch}.dmg`;
    assets = [
      {
        name: zipName,
        size: 0,
        browser_download_url: `${downloadBase}/${encodeURIComponent(zipName)}`,
      },
      {
        name: dmgName,
        size: 0,
        browser_download_url: `${downloadBase}/${encodeURIComponent(dmgName)}`,
      },
    ];
  }

  return {
    tag_name: tagName,
    prerelease: isPrerelease,
    html_url:
      manifest.releaseUrl ||
      `https://github.com/${repo}/releases/tag/${encodeURIComponent(tagName)}`,
    assets,
  };
}

function formatRateLimitResetTime(resetEpochSec) {
  const num = Number(resetEpochSec);
  if (!Number.isFinite(num) || num <= 0) return "";
  try {
    return new Date(num * 1000).toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return "";
  }
}

function formatGithubHttpError({ status, resetEpochSec = null, body = "" } = {}) {
  const isRateLimited =
    status === 403 &&
    (Number(resetEpochSec) > 0 || /rate limit/i.test(String(body || "")));

  if (isRateLimited) {
    const resetStr = formatRateLimitResetTime(resetEpochSec);
    return resetStr
      ? `GitHub API 访问频率受限（403，预计 ${resetStr} 重置），请切换网络或稍后重试`
      : "GitHub API 访问频率受限（403），请切换网络或稍后重试";
  }
  return `GitHub 返回 HTTP ${status}`;
}

module.exports = {
  buildReleaseFromManifest,
  formatGithubHttpError,
  formatRateLimitResetTime,
  parseLatestMacYaml,
};
