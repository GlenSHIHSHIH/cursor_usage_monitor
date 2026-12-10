import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = dirname(scriptDir);
const distDir = join(rootDir, "dist");
const swiftSource = join(scriptDir, "Sources", "main.swift");
const sourceIconPath = join(rootDir, "media", "icon.png");
const distAppDir = join(rootDir, "dist-app");
const appBundleDir = join(distAppDir, "Cursor Usage Monitor.app");
const contentsDir = join(appBundleDir, "Contents");
const macOsDir = join(contentsDir, "MacOS");
const resourcesDir = join(contentsDir, "Resources");
const binaryPath = join(macOsDir, "CursorUsageMonitor");

const requiredArtifacts = [
  "menubar-server.cjs",
  "webview.js",
  "webview.css",
  "sql-wasm.wasm",
];

function ensureDistArtifacts() {
  const missing = requiredArtifacts.filter((name) => !existsSync(join(distDir, name)));
  if (missing.length > 0) {
    execFileSync(process.execPath, [join(rootDir, "esbuild.config.mjs")], {
      cwd: rootDir,
      stdio: "inherit",
    });
  }
  const stillMissing = requiredArtifacts.filter((name) => !existsSync(join(distDir, name)));
  if (stillMissing.length > 0) {
    throw new Error(`Missing required dist artifacts: ${stillMissing.join(", ")}`);
  }
}

function resolveNodeBin() {
  if (process.env.NODE_BIN && existsSync(process.env.NODE_BIN)) {
    return process.env.NODE_BIN;
  }
  try {
    const resolved = execFileSync("which", ["node"], { encoding: "utf8" }).trim();
    if (resolved && existsSync(resolved)) return resolved;
  } catch {
    // Fallback to current Node executable path.
  }
  return process.execPath;
}

function readBundleVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8"));
    if (typeof pkg.version === "string" && pkg.version.trim()) {
      return pkg.version.trim();
    }
  } catch {
    // Use default version if package.json cannot be parsed.
  }
  return "0.1.0";
}

function buildInfoPlist(version) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>Cursor Usage Monitor</string>
  <key>CFBundleExecutable</key>
  <string>CursorUsageMonitor</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>com.local.cursor-usage-monitor.menubar</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Cursor Usage Monitor</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${version}</string>
  <key>CFBundleVersion</key>
  <string>${version}</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
`;
}

function buildAppIcon() {
  if (!existsSync(sourceIconPath)) {
    return;
  }

  const tempDir = mkdtempSync(join(tmpdir(), "cursor-usage-monitor-icon-"));
  const iconsetDir = join(tempDir, "AppIcon.iconset");
  const icnsOutputPath = join(resourcesDir, "AppIcon.icns");
  const iconSizes = [
    ["icon_16x16.png", 16],
    ["icon_16x16@2x.png", 32],
    ["icon_32x32.png", 32],
    ["icon_32x32@2x.png", 64],
    ["icon_128x128.png", 128],
    ["icon_128x128@2x.png", 256],
    ["icon_256x256.png", 256],
    ["icon_256x256@2x.png", 512],
    ["icon_512x512.png", 512],
    ["icon_512x512@2x.png", 1024],
  ];

  try {
    mkdirSync(iconsetDir, { recursive: true });
    for (const [filename, size] of iconSizes) {
      execFileSync(
        "sips",
        ["-z", String(size), String(size), sourceIconPath, "--out", join(iconsetDir, filename)],
        { stdio: "pipe" },
      );
    }
    execFileSync("iconutil", ["-c", "icns", iconsetDir, "-o", icnsOutputPath], {
      stdio: "pipe",
    });
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function main() {
  if (process.platform !== "darwin") {
    throw new Error("menubar/build-app.mjs only supports macOS (darwin).");
  }
  if (!existsSync(swiftSource)) {
    throw new Error(`Swift entrypoint not found: ${swiftSource}`);
  }

  ensureDistArtifacts();

  rmSync(appBundleDir, { recursive: true, force: true });
  mkdirSync(macOsDir, { recursive: true });
  mkdirSync(resourcesDir, { recursive: true });

  const arch =
    process.arch === "arm64"
      ? "arm64"
      : process.arch === "x64"
        ? "x86_64"
        : (() => {
            throw new Error(`Unsupported macOS architecture: ${process.arch}`);
          })();

  execFileSync(
    "swiftc",
    [
      "-O",
      "-target",
      `${arch}-apple-macosx13.0`,
      "-framework",
      "Cocoa",
      "-framework",
      "WebKit",
      swiftSource,
      "-o",
      binaryPath,
    ],
    {
      cwd: rootDir,
      stdio: "inherit",
    },
  );
  chmodSync(binaryPath, 0o755);

  writeFileSync(join(contentsDir, "Info.plist"), buildInfoPlist(readBundleVersion()), "utf8");

  for (const artifact of requiredArtifacts) {
    copyFileSync(join(distDir, artifact), join(resourcesDir, artifact));
  }
  writeFileSync(join(resourcesDir, "node-path.txt"), `${resolveNodeBin()}\n`, "utf8");
  buildAppIcon();

  try {
    execFileSync("codesign", ["--force", "--deep", "--sign", "-", appBundleDir], {
      stdio: "pipe",
    });
  } catch {
    // Ad-hoc codesign is best-effort.
  }

  const zipPath = join(distAppDir, "Cursor-Usage-Monitor-macOS.zip");
  rmSync(zipPath, { force: true });
  execFileSync("ditto", ["-c", "-k", "--keepParent", appBundleDir, zipPath], { stdio: "inherit" });

  console.log(`Built ${appBundleDir}`);
  console.log(`Zipped ${zipPath}`);
}

main();
