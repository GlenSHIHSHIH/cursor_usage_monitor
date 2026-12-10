import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { copyNlsToRoot, removeRootNlsCopies } from "./sync-nls.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const vsceBin = join(root, "node_modules", ".bin", "vsce");
const readmePath = join(root, "README.md");
const packageJsonPath = join(root, "package.json");
const packageLockPath = join(root, "package-lock.json");
const noBump = process.argv.includes("--no-bump");

function bumpPatch(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) {
    throw new Error(`package-vsix: unsupported version "${version}" (expected major.minor.patch)`);
  }
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

function replaceVersionValue(text, nextVersion, pattern, missingMessage) {
  const match = pattern.exec(text);
  if (!match) {
    throw new Error(missingMessage);
  }
  return (
    text.slice(0, match.index) +
    `${match[1]}${nextVersion}${match[3]}` +
    text.slice(match.index + match[0].length)
  );
}

function updatePackageLockVersions(text, nextVersion) {
  const withRoot = replaceVersionValue(
    text,
    nextVersion,
    /("version"\s*:\s*")([^"]*)(")/,
    "package-vsix: package-lock.json is missing a root version",
  );
  return replaceVersionValue(
    withRoot,
    nextVersion,
    /("packages"\s*:\s*\{\s*""\s*:\s*\{[\s\S]*?"version"\s*:\s*")([^"]*)(")/,
    'package-vsix: package-lock.json is missing packages[""].version',
  );
}

let previousPackageJson = null;
let previousPackageLock = null;
let versionsBumped = false;

function bumpVersions() {
  const originalPackageJson = readFileSync(packageJsonPath, "utf8");
  const versionMatch = /("version"\s*:\s*")(\d+\.\d+\.\d+)(")/.exec(originalPackageJson);
  if (!versionMatch) {
    throw new Error("package-vsix: package.json is missing a major.minor.patch version");
  }
  const current = versionMatch[2];
  const next = bumpPatch(current);
  const updatedPackageJson =
    originalPackageJson.slice(0, versionMatch.index) +
    `${versionMatch[1]}${next}${versionMatch[3]}` +
    originalPackageJson.slice(versionMatch.index + versionMatch[0].length);

  let originalLock = null;
  let updatedLock = null;
  if (existsSync(packageLockPath)) {
    originalLock = readFileSync(packageLockPath, "utf8");
    updatedLock = updatePackageLockVersions(originalLock, next);
  }

  JSON.parse(updatedPackageJson);
  if (updatedLock !== null) {
    JSON.parse(updatedLock);
  }

  previousPackageJson = originalPackageJson;
  previousPackageLock = originalLock;
  writeFileSync(packageJsonPath, updatedPackageJson, "utf8");
  versionsBumped = true;
  if (updatedLock !== null) {
    try {
      writeFileSync(packageLockPath, updatedLock, "utf8");
    } catch (error) {
      writeFileSync(packageJsonPath, originalPackageJson, "utf8");
      versionsBumped = false;
      previousPackageJson = null;
      previousPackageLock = null;
      throw error;
    }
  }
  console.log(`Bumped version: ${current} -> ${next}`);
}

function rollbackVersions() {
  if (!versionsBumped) {
    return;
  }
  if (previousPackageJson !== null) {
    writeFileSync(packageJsonPath, previousPackageJson, "utf8");
  }
  if (previousPackageLock !== null) {
    writeFileSync(packageLockPath, previousPackageLock, "utf8");
  }
  versionsBumped = false;
  console.log("Rolled back version bump because packaging failed.");
}

function readUploadMarkdown(name) {
  const path = join(root, "upload", name);
  if (!existsSync(path)) {
    throw new Error(`package-vsix: missing ${path}`);
  }
  return readFileSync(path, "utf8").trim();
}

let exitCode = 1;
let createdTempReadme = false;
try {
  if (existsSync(readmePath)) {
    throw new Error(`package-vsix: refusing to overwrite existing ${readmePath}`);
  }
  createdTempReadme = true;
  const english = readUploadMarkdown("en.md").replaceAll("](./tw.md)", "](#tw)");
  const traditionalChinese = readUploadMarkdown("tw.md").replaceAll("](./en.md)", "](#en)");
  writeFileSync(
    readmePath,
    `<a id="en"></a>\n\n${english}\n\n---\n\n<a id="tw"></a>\n\n${traditionalChinese}\n`,
    "utf8",
  );

  copyNlsToRoot();
  if (!noBump) {
    bumpVersions();
  }
  const result = spawnSync(vsceBin, ["package", "--allow-missing-repository", "--no-rewrite-relative-links"], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error) {
    console.error(result.error.message);
    rollbackVersions();
    exitCode = 1;
  } else if ((result.status ?? 1) !== 0) {
    rollbackVersions();
    exitCode = result.status ?? 1;
  } else {
    exitCode = 0;
  }
} catch (error) {
  try {
    rollbackVersions();
  } catch (rollbackError) {
    console.error(rollbackError instanceof Error ? rollbackError.message : rollbackError);
  }
  console.error(error instanceof Error ? error.message : error);
  exitCode = 1;
} finally {
  if (createdTempReadme) {
    try {
      unlinkSync(readmePath);
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      if (code !== "ENOENT") {
        console.error(error instanceof Error ? error.message : error);
        exitCode = 1;
      }
    }
  }
  try {
    removeRootNlsCopies();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    exitCode = 1;
  }
}

process.exit(exitCode);
