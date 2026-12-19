/* eslint-disable @typescript-eslint/no-require-imports */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const MACHO_MAGICS = new Set([
  0xfeedface,
  0xcefaedfe,
  0xfeedfacf,
  0xcffaedfe,
  0xcafebabe,
  0xbebafeca,
]);

function isMachOFile(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(4);
    const bytesRead = fs.readSync(fd, buf, 0, 4, 0);
    if (bytesRead < 4) return false;
    return MACHO_MAGICS.has(buf.readUInt32BE(0));
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
}

function adHocSignMacApp(appPath) {
  if (process.env.CSC_LINK || process.env.CSC_NAME) {
    console.log(
      `[afterPack] Skipping ad-hoc signing because signing identity is configured.`
    );
    return;
  }

  try {
    execFileSync("/usr/bin/xattr", ["-cr", appPath], { stdio: "inherit" });
  } catch {
    // Best-effort cleanup of stale xattrs before signing.
  }

  // Ensure bundled Mach-O engines and dylibs under Contents/Resources/bin carry valid ad-hoc signatures.
  const binDir = path.join(appPath, "Contents", "Resources", "bin");
  if (fs.existsSync(binDir)) {
    const signTargets = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          walk(fullPath);
        } else if (isMachOFile(fullPath)) {
          signTargets.push(fullPath);
        }
      }
    };
    walk(binDir);

    for (const target of signTargets) {
      execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", target], {
        stdio: "inherit",
      });
    }
  }

  execFileSync("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", appPath], {
    stdio: "inherit",
  });
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath], {
    stdio: "inherit",
  });
  console.log(`[afterPack] Ad-hoc signed and verified ${appPath}`);
}

exports.default = async function afterPack(context) {
  const rootDir = process.cwd();
  const standaloneSrc = path.join(rootDir, ".next", "standalone");
  if (!fs.existsSync(path.join(standaloneSrc, "server.js"))) {
    throw new Error(
      `Missing ${standaloneSrc}/server.js. Run \`npm run dist:prepare\` before electron-builder.`
    );
  }

  const productName = context.packager.appInfo.productFilename;
  const resourcesDir =
    context.electronPlatformName === "darwin"
      ? path.join(
          context.appOutDir,
          `${productName}.app`,
          "Contents",
          "Resources"
        )
      : path.join(context.appOutDir, "resources");

  const standaloneDest = path.join(resourcesDir, "standalone");
  fs.rmSync(standaloneDest, { recursive: true, force: true });
  fs.mkdirSync(standaloneDest, { recursive: true });

  const entriesToCopy = [
    "server.js",
    "package.json",
    ".next",
    "public",
    "node_modules",
  ];

  for (const entry of entriesToCopy) {
    const src = path.join(standaloneSrc, entry);
    const dest = path.join(standaloneDest, entry);
    if (fs.existsSync(src)) {
      fs.cpSync(src, dest, { recursive: true, dereference: false });
    }
  }

  // Ensure server runtime node_modules/next exists
  const nextPkg = path.join(standaloneDest, "node_modules", "next", "package.json");
  if (!fs.existsSync(nextPkg)) {
    throw new Error(`afterPack verification failed: missing ${nextPkg}`);
  }

  // Bundle self-contained CLI binaries (ffmpeg, yt-dlp, whisper-cli, llama-mtmd-cli + dylibs)
  if (context.electronPlatformName === "darwin") {
    const bundledBinSrc = path.join(rootDir, "build", "bundled-bin");
    const requiredBins = ["ffmpeg", "yt-dlp", "whisper-cli", "llama-mtmd-cli"];
    for (const binName of requiredBins) {
      if (!fs.existsSync(path.join(bundledBinSrc, binName))) {
        throw new Error(
          `Missing bundled binary ${path.join(bundledBinSrc, binName)}. Run \`npm run dist:bins\` before electron-builder.`
        );
      }
    }

    const bundledBinDest = path.join(resourcesDir, "bin");
    fs.rmSync(bundledBinDest, { recursive: true, force: true });
    fs.cpSync(bundledBinSrc, bundledBinDest, {
      recursive: true,
      dereference: false,
    });

    for (const binName of requiredBins) {
      fs.chmodSync(path.join(bundledBinDest, binName), 0o755);
    }

    console.log(
      `[afterPack] Bundled macOS CLI engines (${requiredBins.join(", ")}) into ${bundledBinDest}`
    );
  }

  console.log(
    `[afterPack] Bundled Next.js standalone server + node_modules into ${standaloneDest}`
  );

  if (context.electronPlatformName === "darwin") {
    const appPath = path.join(context.appOutDir, `${productName}.app`);
    adHocSignMacApp(appPath);
  }
};
