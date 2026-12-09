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
