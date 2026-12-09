import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { copyNlsToRoot, removeRootNlsCopies } from "./sync-nls.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const vsceBin = join(root, "node_modules", ".bin", "vsce");

let exitCode = 1;
try {
  copyNlsToRoot();
  const result = spawnSync(vsceBin, ["package", "--allow-missing-repository"], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error) {
    console.error(result.error.message);
    exitCode = 1;
  } else {
    exitCode = result.status ?? 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  exitCode = 1;
} finally {
  try {
    removeRootNlsCopies();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    exitCode = 1;
  }
}

process.exit(exitCode);
