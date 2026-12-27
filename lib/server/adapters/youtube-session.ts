import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export async function withYoutubeSession<T>(
  auth: string | { jar: string } | undefined,
  run: (args: string[]) => Promise<T>,
) {
  if (!auth) return run([]);
  if (typeof auth === "string") return run(["--cookies-from-browser", auth]);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "arbok-session-"));
  try {
    const file = path.join(/*turbopackIgnore: true*/ dir, "session.txt");
    await fs.writeFile(file, auth.jar, { flag: "wx", mode: 0o600 });
    return await run(["--cookies", file]);
  } finally {
    await fs.rm(/*turbopackIgnore: true*/ dir, { recursive: true, force: true });
  }
}
