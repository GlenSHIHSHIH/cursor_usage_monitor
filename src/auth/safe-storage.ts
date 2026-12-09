import { execFile } from "node:child_process";
import { createDecipheriv, pbkdf2Sync } from "node:crypto";

/** Cursor 寫入 state.vscdb 的 access/refresh token 前綴。後面是 safeStorage 的 base64 密文。 */
export const CURSOR_SAFE_STORAGE_PREFIX = "cursor-safe-storage:v1:";

const CURSOR_KEYCHAIN_SERVICE = "Cursor Safe Storage";
const SECURITY_BIN = "/usr/bin/security";
const PBKDF2_SALT = "saltysalt";
const PBKDF2_ITERATIONS = 1003;
const KEY_BYTES = 16;

const keychainPasswords = new Map<string, string>();

export function isCursorSafeStorage(value: string): boolean {
  return value.startsWith(CURSOR_SAFE_STORAGE_PREFIX);
}

/**
 * 解密 Electron safeStorage v10 密文（base64，內容以 `v10` 開頭）。
 * AES-128-CBC，PBKDF2-SHA1、salt `saltysalt`、1003 次，IV 為 16 個空白。
 * 金鑰只留在記憶體。解密失敗返回 null，不返回密文。
 */
export function decryptElectronSafeStorageV10(base64Ciphertext: string, password: string): string | null {
  try {
    const encrypted = Buffer.from(base64Ciphertext, "base64");
    if (encrypted.subarray(0, 3).toString("latin1") !== "v10" || encrypted.length <= 3) return null;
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

/**
 * 解密 Cursor state.vscdb 的 safeStorage 值。
 * 不是 `cursor-safe-storage:v1:` 前綴時原樣返回；解密失敗返回 null，不返回密文。
 */
export function decryptCursorSafeStorage(stored: string, password: string): string | null {
  if (!isCursorSafeStorage(stored)) return stored;
  return decryptElectronSafeStorageV10(stored.slice(CURSOR_SAFE_STORAGE_PREFIX.length), password);
}

/**
 * 從登入鑰匙圈讀取指定 service 的密碼。成功結果依 service 快取。
 * 失敗或非 macOS 返回 null，不把 stdout／stderr 往外丟，也不快取失敗。
 */
export function readKeychainPassword(service: string): Promise<string | null> {
  const cached = keychainPasswords.get(service);
  if (cached) return Promise.resolve(cached);
  if (process.platform !== "darwin") return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      SECURITY_BIN,
      ["find-generic-password", "-s", service, "-w"],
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
        keychainPasswords.set(service, password);
        resolve(password);
      },
    );
  });
}

/** 從登入鑰匙圈讀取 Cursor Safe Storage 密碼。 */
export function readCursorSafeStoragePassword(): Promise<string | null> {
  return readKeychainPassword(CURSOR_KEYCHAIN_SERVICE);
}
