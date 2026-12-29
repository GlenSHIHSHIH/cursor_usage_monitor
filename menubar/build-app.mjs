import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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
  <string>com.glenshih.cursor-usage-monitor.menubar</string>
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

function loadEnvFile(filePath, externalEnvKeys) {
  if (!existsSync(filePath)) {
    return;
  }

  const content = readFileSync(filePath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const normalizedLine = trimmed.replace(/^export\s+/, "").trim();
    const eqIndex = normalizedLine.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }

    const key = normalizedLine.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || externalEnvKeys.has(key)) {
      continue;
    }

    const rawValue = normalizedLine.slice(eqIndex + 1).trim();
    let value;
    if (
      rawValue.length >= 2 &&
      ((rawValue.startsWith('"') && rawValue.endsWith('"')) ||
        (rawValue.startsWith("'") && rawValue.endsWith("'")))
    ) {
      value = rawValue.slice(1, -1);
    } else {
      value = rawValue.replace(/\s+#.*$/, "").trim();
    }

    process.env[key] = value;
  }
}

function loadLocalEnvFiles() {
  const externalEnvKeys = new Set(
    Object.entries(process.env)
      .filter(([, value]) => typeof value === "string" && value.trim() !== "")
      .map(([key]) => key),
  );

  loadEnvFile(join(rootDir, ".env"), externalEnvKeys);
  loadEnvFile(join(rootDir, ".env.local"), externalEnvKeys);
}

function readTrimmedEnv(name) {
  const value = process.env[name];
  return typeof value === "string" ? value.trim() : "";
}

function runCodesign({ targetPath, identity, keychainPath, hardenedRuntime }) {
  const args = ["--force"];
  if (hardenedRuntime) {
    args.push("--options", "runtime");
  }
  args.push("--timestamp");
  if (keychainPath) {
    args.push("--keychain", keychainPath);
  }
  args.push("--sign", identity, targetPath);
  execFileSync("codesign", args, { stdio: "inherit" });
}

function signAppBundle({ identity, keychainPath }) {
  if (!identity) {
    try {
      execFileSync("codesign", ["--force", "--deep", "--sign", "-", appBundleDir], {
        stdio: "pipe",
      });
    } catch {
      // Ad-hoc codesign is best-effort.
    }
    return;
  }

  runCodesign({ targetPath: binaryPath, identity, keychainPath, hardenedRuntime: true });
  runCodesign({ targetPath: appBundleDir, identity, keychainPath, hardenedRuntime: true });
}

function createZipArchive(sourceDir, zipPath) {
  rmSync(zipPath, { force: true });
  execFileSync("ditto", ["-c", "-k", "--keepParent", sourceDir, zipPath], { stdio: "inherit" });
}

function notarizeArtifact(artifactPath, { appleId, applePassword, teamId }) {
  try {
    execFileSync(
      "xcrun",
      [
        "notarytool",
        "submit",
        artifactPath,
        "--apple-id",
        appleId,
        "--password",
        applePassword,
        "--team-id",
        teamId,
        "--wait",
      ],
      { stdio: "inherit" },
    );
  } catch (err) {
    const status = err && typeof err === "object" && "status" in err ? err.status : "unknown";
    throw new Error(`Notarization failed for ${artifactPath} (exit code: ${status})`);
  }
}

function stapleArtifact(artifactPath) {
  execFileSync("xcrun", ["stapler", "staple", artifactPath], { stdio: "inherit" });
}

function buildDmgArchive(dmgPath) {
  const stagingDir = mkdtempSync(join(tmpdir(), "cursor-usage-monitor-dmg-"));
  try {
    execFileSync("ditto", [appBundleDir, join(stagingDir, "Cursor Usage Monitor.app")], {
      stdio: "inherit",
    });
    symlinkSync("/Applications", join(stagingDir, "Applications"));
    rmSync(dmgPath, { force: true });
    execFileSync(
      "hdiutil",
      [
        "create",
        "-volname",
        "Cursor Usage Monitor",
        "-srcfolder",
        stagingDir,
        "-ov",
        "-format",
        "UDZO",
        dmgPath,
      ],
      { stdio: "inherit" },
    );
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }
}

function main() {
  loadLocalEnvFiles();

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

  const signingIdentity = readTrimmedEnv("APPLE_SIGNING_IDENTITY");
  const keychainPath = readTrimmedEnv("APPLE_KEYCHAIN_PATH");
  const appleId = readTrimmedEnv("APPLE_ID");
  const applePassword = readTrimmedEnv("APPLE_APP_SPECIFIC_PASSWORD");
  const teamId = readTrimmedEnv("APPLE_TEAM_ID");
  const shouldNotarize = Boolean(signingIdentity && appleId && applePassword && teamId);

  if (signingIdentity && !shouldNotarize) {
    const missingNotarizeVars = [
      !appleId ? "APPLE_ID" : "",
      !applePassword ? "APPLE_APP_SPECIFIC_PASSWORD" : "",
      !teamId ? "APPLE_TEAM_ID" : "",
    ].filter(Boolean);
    console.log(
      `Signing with Developer ID, skipping notarization (missing: ${missingNotarizeVars.join(", ")}).`,
    );
  } else if (shouldNotarize) {
    console.log("Signing with Developer ID and Apple notarization enabled.");
  } else {
    console.log("APPLE_SIGNING_IDENTITY not set; using ad-hoc signing and skipping notarization.");
  }

  signAppBundle({ identity: signingIdentity, keychainPath });

  const zipPath = join(distAppDir, "Cursor-Usage-Monitor-macOS.zip");
  createZipArchive(appBundleDir, zipPath);

  if (shouldNotarize) {
    console.log("Notarizing Cursor Usage Monitor.app...");
    notarizeArtifact(zipPath, { appleId, applePassword, teamId });
    stapleArtifact(appBundleDir);
    createZipArchive(appBundleDir, zipPath);
  }

  const dmgPath = join(distAppDir, "Cursor-Usage-Monitor-macOS.dmg");
  buildDmgArchive(dmgPath);

  if (signingIdentity) {
    runCodesign({
      targetPath: dmgPath,
      identity: signingIdentity,
      keychainPath,
      hardenedRuntime: false,
    });
  }

  if (shouldNotarize) {
    console.log("Notarizing Cursor-Usage-Monitor-macOS.dmg...");
    notarizeArtifact(dmgPath, { appleId, applePassword, teamId });
    stapleArtifact(dmgPath);
  }

  console.log(`Built ${appBundleDir}`);
  console.log(`Zipped ${zipPath}`);
  console.log(`Packaged ${dmgPath}`);
}

main();
