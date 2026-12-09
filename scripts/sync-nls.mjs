import { copyFileSync, existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sourceDir = join(root, "locales", "nls");

export const nlsFileNames = [
  "package.nls.json",
  "package.nls.zh-tw.json",
  "package.nls.zh-cn.json",
  "package.nls.ja.json",
  "package.nls.ko.json",
  "package.nls.es.json",
  "package.nls.fr.json",
  "package.nls.de.json",
  "package.nls.pt-br.json",
  "package.nls.ru.json",
];

export function copyNlsToRoot() {
  if (!existsSync(sourceDir)) {
    throw new Error(`sync-nls: missing source directory ${sourceDir}`);
  }
  for (const name of nlsFileNames) {
    const source = join(sourceDir, name);
    if (!existsSync(source)) {
      throw new Error(`sync-nls: missing ${source}`);
    }
    copyFileSync(source, join(root, name));
  }
}

export function removeRootNlsCopies() {
  for (const name of nlsFileNames) {
    rmSync(join(root, name), { force: true });
  }
}
