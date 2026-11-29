/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require("node:fs");
const path = require("node:path");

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
};
