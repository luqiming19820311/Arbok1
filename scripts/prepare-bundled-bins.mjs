#!/usr/bin/env node
/**
 * Prepares self-contained arm64 macOS CLI binaries for bundling into
 * Arbok.app/Contents/Resources/bin/:
 *   - ffmpeg         (static arm64 binary from ffmpeg-static)
 *   - yt-dlp         (official standalone yt-dlp_macos binary)
 *   - whisper-cli    (relocated with all dylibs & ggml Metal/CPU backends)
 *   - llama-mtmd-cli (relocated with all dylibs & ggml Metal/CPU backends)
 *
 * Every Mach-O binary, dylib, and ggml backend plugin (.so) is rewritten to
 * use @loader_path relative paths (zero /opt/homebrew or /usr/local refs),
 * libggml's compiled-in Homebrew backend search dir is neutralized so it
 * always loads the bundled plugins beside the executable, and every Mach-O
 * is ad-hoc signed so Apple Silicon macOS runs them cleanly without Homebrew.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, "build", "bundled-bin");
const LIB_DIR = path.join(OUT_DIR, "lib");
const CACHE_DIR = path.join(ROOT, "build", "bundled-bin-cache");

function isSystemLib(dep) {
  return (
    dep.startsWith("/usr/lib/") ||
    dep.startsWith("/System/Library/") ||
    dep.startsWith("/Library/Apple/")
  );
}

function getSystemProxyUrl() {
  const envProxy =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.ALL_PROXY ||
    process.env.all_proxy;
  if (envProxy) return envProxy.trim();
  if (process.platform !== "darwin") return null;
  try {
    const out = execFileSync("/usr/sbin/scutil", ["--proxy"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const httpsEnabled = /HTTPSEnable\s*:\s*1/.test(out);
    const httpsHost = out.match(/HTTPSProxy\s*:\s*(\S+)/)?.[1];
    const httpsPort = out.match(/HTTPSPort\s*:\s*(\d+)/)?.[1];
    if (httpsEnabled && httpsHost && httpsPort) {
      return `http://${httpsHost}:${httpsPort}`;
    }
    const httpEnabled = /HTTPEnable\s*:\s*1/.test(out);
    const httpHost = out.match(/HTTPProxy\s*:\s*(\S+)/)?.[1];
    const httpPort = out.match(/HTTPPort\s*:\s*(\d+)/)?.[1];
    if (httpEnabled && httpHost && httpPort) {
      return `http://${httpHost}:${httpPort}`;
    }
  } catch {
    // Ignore proxy lookup failure.
  }
  return null;
}

function findHostBinary(candidates) {
  for (const c of candidates) {
    if (c.startsWith("/") && fs.existsSync(c)) {
      return fs.realpathSync(c);
    }
    try {
      const found = execFileSync("/usr/bin/which", [c], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
      if (found && fs.existsSync(found)) {
        return fs.realpathSync(found);
      }
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

function parseOtoolDeps(machOPath) {
  const out = execFileSync("/usr/bin/otool", ["-L", machOPath], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines = out.split(/\r?\n/).slice(1);
  const deps = [];
  for (const line of lines) {
    const m = line.match(/^\s+(\S+)\s+\(/);
    if (m) deps.push(m[1]);
  }
  return deps;
}

function parseOtoolRpaths(machOPath) {
  const out = execFileSync("/usr/bin/otool", ["-l", machOPath], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const rpaths = [];
  const blocks = out.split("Load command ");
  for (const block of blocks) {
    if (!block.includes("cmd LC_RPATH")) continue;
    const m = block.match(/path\s+(\S+)\s+\(offset/);
    if (m) rpaths.push(m[1]);
  }
  return rpaths;
}

function resolveDylibOnHost(dep, ownerOriginalPath, searchDirs) {
  if (dep.startsWith("/") && fs.existsSync(dep)) {
    return fs.realpathSync(dep);
  }
  const baseName = path.basename(dep);
  const ownerDir = path.dirname(ownerOriginalPath);
  const rpaths = parseOtoolRpaths(ownerOriginalPath).map((rp) => {
    if (rp.startsWith("@loader_path")) {
      return path.resolve(ownerDir, rp.replace("@loader_path", "."));
    }
    if (rp.startsWith("@executable_path")) {
      return path.resolve(ownerDir, rp.replace("@executable_path", "."));
    }
    return rp;
  });

  const candidateDirs = [
    ...rpaths,
    ownerDir,
    path.resolve(ownerDir, "../lib"),
    ...searchDirs,
    "/opt/homebrew/lib",
    "/usr/local/lib",
  ];
  for (const dir of candidateDirs) {
    const full = path.join(dir, baseName);
    if (fs.existsSync(full)) {
      return fs.realpathSync(full);
    }
  }
  throw new Error(
    `Unable to locate dylib "${dep}" required by ${ownerOriginalPath}`
  );
}

function adhocSign(filePath) {
  execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", filePath], {
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * Neutralizes any compiled-in Homebrew GGML_BACKEND_DIR literal inside
 * libggml*.dylib (e.g. "/opt/homebrew/Cellar/ggml/0.24.0/libexec") so
 * ggml_backend_load_all() always falls through to the executable directory
 * (Resources/bin/) where our matching bundled libggml-*.so plugins live.
 */
function neutralizeCompiledGgmlBackendDir(dylibPath) {
  const buf = fs.readFileSync(dylibPath);
  const patterns = [
    /\/opt\/homebrew\/[^\x00]*ggml[^\x00]*libexec/g,
    /\/usr\/local\/[^\x00]*ggml[^\x00]*libexec/g,
  ];
  const latin1 = buf.toString("latin1");
  let patched = 0;

  for (const re of patterns) {
    let m;
    while ((m = re.exec(latin1)) !== null) {
      const start = m.index;
      const len = m[0].length;
      const replacement = "/arbok_bundled_ggml_dir".slice(0, len);
      buf.fill(0, start, start + len);
      buf.write(replacement, start, "latin1");
      patched += 1;
    }
  }

  if (patched > 0) {
    fs.writeFileSync(dylibPath, buf);
    console.log(
      `[bundled-bins] Neutralized ${patched} hardcoded Homebrew ggml backend path(s) in ${path.basename(dylibPath)}`
    );
  }
}

function rewriteMachO({ filePath, inTopDir, depRewrites }) {
  fs.chmodSync(filePath, 0o755);
  const baseName = path.basename(filePath);

  if (!inTopDir && baseName.endsWith(".dylib")) {
    execFileSync(
      "/usr/bin/install_name_tool",
      ["-id", `@rpath/${baseName}`, filePath],
      { stdio: ["ignore", "pipe", "pipe"] }
    );
  }

  for (const [oldDep, newDep] of depRewrites) {
    if (oldDep === newDep) continue;
    execFileSync(
      "/usr/bin/install_name_tool",
      ["-change", oldDep, newDep, filePath],
      { stdio: ["ignore", "pipe", "pipe"] }
    );
  }

  const existingRpaths = parseOtoolRpaths(filePath);
  for (const rp of existingRpaths) {
    if (
      rp.startsWith("/opt/homebrew") ||
      rp.startsWith("/usr/local") ||
      rp.includes("/Cellar/")
    ) {
      try {
        execFileSync(
          "/usr/bin/install_name_tool",
          ["-delete_rpath", rp, filePath],
          { stdio: ["ignore", "pipe", "pipe"] }
        );
      } catch {
        // Ignore if already absent.
      }
    }
  }

  const desiredRpath = inTopDir ? "@loader_path/lib" : "@loader_path";
  const refreshedRpaths = parseOtoolRpaths(filePath);
  if (!refreshedRpaths.includes(desiredRpath)) {
    execFileSync(
      "/usr/bin/install_name_tool",
      ["-add_rpath", desiredRpath, filePath],
      { stdio: ["ignore", "pipe", "pipe"] }
    );
  }

  if (baseName.startsWith("libggml") && baseName.endsWith(".dylib")) {
    neutralizeCompiledGgmlBackendDir(filePath);
  }

  adhocSign(filePath);
}

function stageFfmpeg() {
  const ffmpegStaticPath = require("ffmpeg-static");
  if (!ffmpegStaticPath || !fs.existsSync(ffmpegStaticPath)) {
    throw new Error("Missing ffmpeg-static binary. Run `npm install` first.");
  }
  const dest = path.join(OUT_DIR, "ffmpeg");
  fs.copyFileSync(ffmpegStaticPath, dest);
  fs.chmodSync(dest, 0o755);
  adhocSign(dest);
  console.log(`[bundled-bins] Staged static ffmpeg -> ${dest}`);
}

function stageYtDlp() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const cachedPath = path.join(CACHE_DIR, "yt-dlp");
  const minValidBytes = 5 * 1024 * 1024;

  const isCachedValid = () => {
    if (!fs.existsSync(cachedPath)) return false;
    const stat = fs.statSync(cachedPath);
    if (stat.size < minValidBytes) return false;
    try {
      execFileSync(cachedPath, ["--version"], {
        encoding: "utf8",
        timeout: 15_000,
        stdio: ["ignore", "pipe", "pipe"],
      });
      return true;
    } catch {
      return false;
    }
  };

  if (!isCachedValid()) {
    const url =
      process.env.ARBOK_YTDLP_MACOS_URL ||
      "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos";
    const tmpPath = `${cachedPath}.part`;
    const proxy = getSystemProxyUrl();
    const curlArgs = [
      "-fL",
      "--retry",
      "3",
      "--connect-timeout",
      "20",
      "-o",
      tmpPath,
    ];
    if (proxy) {
      curlArgs.push("--proxy", proxy);
    }
    curlArgs.push(url);
    console.log(
      `[bundled-bins] Downloading standalone yt-dlp_macos${proxy ? ` (via ${proxy})` : ""}...`
    );
    execFileSync("/usr/bin/curl", curlArgs, { stdio: "inherit" });
    fs.chmodSync(tmpPath, 0o755);
    fs.renameSync(tmpPath, cachedPath);
    if (!isCachedValid()) {
      throw new Error("Downloaded yt-dlp_macos failed validation.");
    }
  }

  const dest = path.join(OUT_DIR, "yt-dlp");
  fs.copyFileSync(cachedPath, dest);
  fs.chmodSync(dest, 0o755);
  console.log(`[bundled-bins] Staged standalone yt-dlp -> ${dest}`);
}

function collectGgmlBackendPlugins(extraSearchDirs) {
  const candidateDirs = [
    "/opt/homebrew/opt/ggml/libexec",
    "/usr/local/opt/ggml/libexec",
    ...extraSearchDirs.map((d) => path.resolve(d, "../libexec")),
  ];
  const plugins = new Map();
  for (const dir of candidateDirs) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      if (
        entry.startsWith("libggml-") &&
        (entry.endsWith(".so") || entry.endsWith(".dylib"))
      ) {
        const real = fs.realpathSync(path.join(dir, entry));
        if (!plugins.has(entry)) {
          plugins.set(entry, real);
        }
      }
    }
  }
  return plugins;
}

function stageRelocatedAsrBinaries() {
  const whisperSrc = findHostBinary([
    "/opt/homebrew/bin/whisper-cli",
    "/usr/local/bin/whisper-cli",
    "whisper-cli",
  ]);
  const llamaSrc = findHostBinary([
    "/opt/homebrew/bin/llama-mtmd-cli",
    "/usr/local/bin/llama-mtmd-cli",
    "llama-mtmd-cli",
  ]);

  if (!whisperSrc) {
    throw new Error(
      "Missing host whisper-cli for bundling. Install via `brew install whisper-cpp`."
    );
  }
  if (!llamaSrc) {
    throw new Error(
      "Missing host llama-mtmd-cli for bundling. Install via `brew install llama.cpp`."
    );
  }

  const searchDirs = [
    path.resolve(path.dirname(whisperSrc), "../lib"),
    path.resolve(path.dirname(llamaSrc), "../lib"),
    "/opt/homebrew/opt/ggml/lib",
    "/opt/homebrew/opt/libomp/lib",
    "/opt/homebrew/opt/openssl@3/lib",
    "/usr/local/opt/ggml/lib",
    "/usr/local/opt/libomp/lib",
    "/usr/local/opt/openssl@3/lib",
  ].filter((d) => fs.existsSync(d));

  // Map of destPath -> { destPath, srcPath, inTopDir }
  const staged = new Map();
  const queue = [];

  const enqueueTopDirFile = (name, srcPath) => {
    const dest = path.join(OUT_DIR, name);
    if (staged.has(dest)) return dest;
    fs.copyFileSync(srcPath, dest);
    fs.chmodSync(dest, 0o755);
    const entry = { destPath: dest, srcPath, inTopDir: true };
    staged.set(dest, entry);
    queue.push(entry);
    return dest;
  };

  const enqueueLib = (baseName, srcPath) => {
    const dest = path.join(LIB_DIR, baseName);
    if (staged.has(dest)) return dest;
    fs.copyFileSync(srcPath, dest);
    fs.chmodSync(dest, 0o755);
    const entry = { destPath: dest, srcPath, inTopDir: false };
    staged.set(dest, entry);
    queue.push(entry);
    return dest;
  };

  enqueueTopDirFile("whisper-cli", whisperSrc);
  enqueueTopDirFile("llama-mtmd-cli", llamaSrc);

  // Place ggml dynamic backend plugins directly beside whisper-cli & llama-mtmd-cli
  // in OUT_DIR so ggml_backend_load_all() discovers them automatically without Homebrew.
  const plugins = collectGgmlBackendPlugins(searchDirs);
  if (plugins.size === 0) {
    console.warn(
      "[bundled-bins] Warning: no libggml-*.so backend plugins found; ggml may use built-in backends."
    );
  } else {
    for (const [fileName, realPath] of plugins.entries()) {
      enqueueTopDirFile(fileName, realPath);
    }
    console.log(
      `[bundled-bins] Staged ${plugins.size} ggml backend plugins in bin/: ${Array.from(plugins.keys()).join(", ")}`
    );
  }

  // BFS over transitive non-system dylib dependencies
  const rewritePlan = new Map();
  while (queue.length > 0) {
    const current = queue.shift();
    const deps = parseOtoolDeps(current.srcPath);
    const ownBase = path.basename(current.destPath);
    const changes = [];

    for (const dep of deps) {
      if (isSystemLib(dep)) continue;
      const depBase = path.basename(dep);
      // Skip self-id line reported by otool -L on dylibs
      if (!current.inTopDir && depBase === ownBase) {
        continue;
      }
      const resolvedSrc = resolveDylibOnHost(dep, current.srcPath, searchDirs);
      enqueueLib(depBase, resolvedSrc);
      const targetRef = current.inTopDir
        ? `@loader_path/lib/${depBase}`
        : `@loader_path/${depBase}`;
      changes.push([dep, targetRef]);
    }
    rewritePlan.set(current.destPath, {
      filePath: current.destPath,
      inTopDir: current.inTopDir,
      depRewrites: changes,
    });
  }

  for (const plan of rewritePlan.values()) {
    rewriteMachO(plan);
  }

  console.log(
    `[bundled-bins] Relocated whisper-cli + llama-mtmd-cli with ${staged.size - 2} shared libraries/plugins.`
  );
}

function verifyZeroHomebrewRefs() {
  const filesToCheck = [];
  for (const name of fs.readdirSync(OUT_DIR)) {
    const full = path.join(OUT_DIR, name);
    if (fs.statSync(full).isDirectory()) continue;
    if (name === "yt-dlp") continue; // universal2 PyInstaller archive (already verified system-only)
    filesToCheck.push(full);
  }
  if (fs.existsSync(LIB_DIR)) {
    for (const name of fs.readdirSync(LIB_DIR)) {
      if (name.endsWith(".dylib") || name.endsWith(".so")) {
        filesToCheck.push(path.join(LIB_DIR, name));
      }
    }
  }

  const badRefs = [];
  for (const filePath of filesToCheck) {
    const deps = parseOtoolDeps(filePath);
    for (const dep of deps) {
      if (
        dep.startsWith("/opt/homebrew") ||
        dep.startsWith("/usr/local") ||
        dep.includes("/Cellar/")
      ) {
        badRefs.push(`${path.basename(filePath)} -> ${dep}`);
      }
    }
    const rpaths = parseOtoolRpaths(filePath);
    for (const rp of rpaths) {
      if (
        rp.startsWith("/opt/homebrew") ||
        rp.startsWith("/usr/local") ||
        rp.includes("/Cellar/")
      ) {
        badRefs.push(`${path.basename(filePath)} LC_RPATH -> ${rp}`);
      }
    }
  }

  if (badRefs.length > 0) {
    throw new Error(
      `Relocation verification failed — found host Homebrew references:\n${badRefs.join("\n")}`
    );
  }

  // Verify Mach-O minimum macOS deployment target (prevent accidentally shipping macOS 26-only bottles)
  const maxAllowedMajor =
    process.env.ARBOK_ALLOW_MACOS26_BINS === "1" ? 99 : 15;
  const tooNewBins = [];
  let highestMinos = "0.0";
  for (const filePath of filesToCheck) {
    try {
      const vtoolOut = execFileSync("/usr/bin/vtool", ["-show-build", filePath], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      const minosMatch = vtoolOut.match(/\bminos\s+(\d+(?:\.\d+)?)/);
      if (minosMatch) {
        const minos = minosMatch[1];
        const major = Number.parseInt(minos.split(".")[0], 10);
        if (
          Number.isFinite(major) &&
          major > Number.parseInt(highestMinos.split(".")[0], 10)
        ) {
          highestMinos = minos;
        }
        if (Number.isFinite(major) && major > maxAllowedMajor) {
          tooNewBins.push(`${path.basename(filePath)} (minos=${minos})`);
        }
      }
    } catch {
      // Non-Mach-O or vtool unavailable; skip minos check for this file.
    }
  }
  if (tooNewBins.length > 0) {
    throw new Error(
      `Bundled binaries require macOS > ${maxAllowedMajor}.x and will crash with SIGABRT/dyld on macOS 15:\n` +
        `${tooNewBins.join("\n")}\n` +
        `Build on macOS 15 (or pass ARBOK_ALLOW_MACOS26_BINS=1 to override).`
    );
  }
  console.log(
    `[bundled-bins] Verified macOS deployment target compatibility (max minos=${highestMinos} <= ${maxAllowedMajor}.x)`
  );

  // Smoke-test all 4 bundled binaries with a stripped PATH (simulating a clean Mac)
  const cleanEnv = {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: process.env.HOME || "/tmp",
  };

  const checks = [
    ["ffmpeg", ["-version"]],
    ["yt-dlp", ["--version"]],
    ["whisper-cli", ["--help"]],
    ["llama-mtmd-cli", ["--version"]],
  ];
  for (const [name, args] of checks) {
    const binPath = path.join(OUT_DIR, name);
    try {
      const out = execFileSync(binPath, args, {
        env: cleanEnv,
        encoding: "utf8",
        timeout: 45_000,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const firstLine = (out || "").split(/\r?\n/).find((l) => l.trim()) || "ok";
      console.log(`[bundled-bins] Verified ${name}: ${firstLine.slice(0, 80)}`);
    } catch (err) {
      const stderr = err?.stderr ? String(err.stderr) : "";
      const stdout = err?.stdout ? String(err.stdout) : "";
      if (name === "whisper-cli" && /usage:|whisper/i.test(stdout + stderr)) {
        if (stderr.includes("/opt/homebrew/")) {
          throw new Error(
            `whisper-cli still loaded a Homebrew backend:\n${stderr.slice(0, 600)}`
          );
        }
        console.log(`[bundled-bins] Verified ${name} (bundled Metal/CPU backends ok)`);
        continue;
      }
      throw new Error(
        `Bundled binary smoke test failed for ${name}: ${err?.message}\n${stderr.slice(0, 500)}`
      );
    }
  }
}

function main() {
  if (process.platform !== "darwin") {
    console.log(
      "[bundled-bins] Non-macOS platform detected; skipping macOS binary bundling."
    );
    return;
  }

  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(LIB_DIR, { recursive: true });

  stageFfmpeg();
  stageYtDlp();
  stageRelocatedAsrBinaries();
  verifyZeroHomebrewRefs();

  console.log(
    `[bundled-bins] All bundled macOS binaries are ready in ${OUT_DIR}`
  );
}

main();
