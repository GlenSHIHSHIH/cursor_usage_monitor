import os from "node:os";
import path from "node:path";

export function cursorStateDbPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
): string {
  const paths = platform === "win32" ? path.win32 : path.posix;
  if (platform === "win32") {
    const base = env.APPDATA || paths.join(home, "AppData", "Roaming");
    return paths.join(base, "Cursor", "User", "globalStorage", "state.vscdb");
  }
  if (platform === "darwin") {
    return paths.join(home, "Library", "Application Support", "Cursor", "User", "globalStorage", "state.vscdb");
  }
  return paths.join(home, ".config", "Cursor", "User", "globalStorage", "state.vscdb");
}

export function cursorStateDbCandidates(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
): readonly string[] {
  return [cursorStateDbPath(platform, env, home)];
}

/** Cursor CLI 本機 auth.json 候選路徑，依序嘗試。 */
export function cursorCliAuthCandidates(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
): readonly string[] {
  const paths = platform === "win32" ? path.win32 : path.posix;
  if (platform === "darwin") {
    return [paths.join(home, ".cursor", "auth.json"), paths.join(home, ".config", "cursor", "auth.json")];
  }
  if (platform === "win32") {
    const base = env.APPDATA || paths.join(home, "AppData", "Roaming");
    return [paths.join(base, "Cursor", "auth.json")];
  }
  const configHome = env.XDG_CONFIG_HOME || paths.join(home, ".config");
  return [paths.join(configHome, "cursor", "auth.json"), paths.join(home, ".cursor", "auth.json")];
}

/** Grok Bot sand-secrets.json。 */
export function grokBotSecretsPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
): string {
  const paths = platform === "win32" ? path.win32 : path.posix;
  if (platform === "darwin") {
    return paths.join(home, "Library", "Application Support", "Grok Bot", "sand-secrets.json");
  }
  if (platform === "win32") {
    const base = env.APPDATA || paths.join(home, "AppData", "Roaming");
    return paths.join(base, "Grok Bot", "sand-secrets.json");
  }
  const configHome = env.XDG_CONFIG_HOME || paths.join(home, ".config");
  return paths.join(configHome, "Grok Bot", "sand-secrets.json");
}
