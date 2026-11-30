import { execFileSync } from "node:child_process";

const commitSha = /^[a-f0-9]{40}$/i;

export function atlasSourceRevision(root: string): string {
  const deployed = process.env.VERCEL_GIT_COMMIT_SHA?.trim();
  if (deployed && commitSha.test(deployed)) return deployed;
  try {
    const local = execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
      windowsHide: true,
    }).trim();
    if (commitSha.test(local)) return local;
  } catch {
    // Source archives can be viewed in Backoffice without a Git installation.
  }
  return "preview";
}
