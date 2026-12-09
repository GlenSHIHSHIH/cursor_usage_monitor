import { execFile } from "node:child_process";
import { createDecipheriv, pbkdf2Sync } from "node:crypto";

/** Cursor 寫入 state.vscdb 的 access/refresh token 前綴。後面是 safeStorage 的 base64 密文。 */
export const CURSOR_SAFE_STORAGE_PREFIX = "cursor-safe-storage:v1:";

const KEYCHAIN_SERVICE = "Cursor Safe Storage";
const SECURITY_BIN = "/usr/bin/security";
const PBKDF2_SALT = "saltysalt";
const PBKDF2_ITERATIONS = 1003;
const KEY_BYTES = 16;

let cachedPassword: string | null = null;

export function isCursorSafeStorage(value: string): boolean {
  return value.startsWith(CURSOR_SAFE_STORAGE_PREFIX);
}

/**
 * 解密 macOS 上 Electron safeStorage 的 v10 密文。
 * 金鑰只留在記憶體，呼叫端不得寫入日誌。
 * 明文不是這個前綴時原樣返回；解密失敗返回 null，不返回密文。
 */
export function decryptCursorSafeStorage(stored: string, password: string): string | null {
  if (!isCursorSafeStorage(stored)) return stored;
  const encrypted = Buffer.from(stored.slice(CURSOR_SAFE_STORAGE_PREFIX.length), "base64");
  if (encrypted.subarray(0, 3).toString("latin1") !== "v10" || encrypted.length <= 3) return null;
  try {
    const key = pbkdf2Sync(password, PBKDF2_SALT, PBKDF2_ITERATIONS, KEY_BYTES, "sha1");
    const decipher = createDecipheriv("aes-128-cbc", key, Buffer.alloc(16, " "));
    const plain = Buffer.concat([decipher.update(encrypted.subarray(3)), decipher.final()])
      .toString("utf8")
      .replace(/\0+$/g, "")
      .trim();
    return plain || null;
  } catch {
    return null;
  }
}

/** 從登入鑰匙圈讀取 Cursor Safe Storage 密碼。失敗時返回 null，不把 stdout 往外丟。 */
export function readCursorSafeStoragePassword(): Promise<string | null> {
  if (cachedPassword) return Promise.resolve(cachedPassword);
  if (process.platform !== "darwin") return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      SECURITY_BIN,
      ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"],
      { timeout: 5_000, maxBuffer: 1024 * 1024, encoding: "utf8", windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        const password = String(stdout).trim();
        if (!password) {
          resolve(null);
          return;
        }
        cachedPassword = password;
        resolve(password);
      },
    );
  });
}
