/**
 * Shared recursive file walk for the `nsh package` release scripts
 * (`package-linux.ts`, `package-macos.ts`).
 *
 * Previously each packager carried a verbatim copy of this walk. Both
 * use it to enumerate the files `nsh package` wrote into a `-o` dir so
 * the generated payload can be validated before anything is published;
 * a missing or unreadable directory yields no entries and the caller's
 * validation then reports the missing payload.
 */
import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";

/** Recursively collect file paths under `dir`, as `/`-separated relative paths. */
export async function collectRelativeFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (current: string): Promise<void> => {
    let dirents;
    try {
      dirents = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const dirent of dirents) {
      const full = join(current, dirent.name);
      if (dirent.isDirectory()) {
        await walk(full);
      } else if (dirent.isFile()) {
        found.push(relative(dir, full).split(sep).join("/"));
      }
    }
  };
  await walk(dir);
  return found;
}
