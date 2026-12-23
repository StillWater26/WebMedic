// Resolve worker tools independently of the caller's PATH.
export const gitExecutable = process.platform === "win32"
  ? "C:/Program Files/Git/cmd/git.exe"
  : "/usr/bin/git";
export const dockerExecutable = "/usr/bin/docker";
