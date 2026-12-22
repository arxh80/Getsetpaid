import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { repoRoot } from "../../support/source";

// deploy/receive.sh with `docker` and `gunzip` stubbed out.
const A = "a".repeat(40);
const B = "b".repeat(40);
let dir = "";
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function deploy(sha: string): void {
  execFileSync("bash", ["-c", 'PATH="$PWD/bin:$PATH" bash receive.sh'], {
    cwd: dir,
    input: "",
    env: { ...process.env, SSH_ORIGINAL_COMMAND: `deploy ${sha}` },
  });
}

describe("receive.sh", () => {
  it("keeps the rollback target when the running version is deployed again", () => {
    dir = mkdtempSync(path.join(tmpdir(), "receive-"));
    mkdirSync(path.join(dir, "bin"));
    copyFileSync(path.join(repoRoot, "deploy/receive.sh"), path.join(dir, "receive.sh"));
    for (const stub of ["docker", "gunzip"]) {
      const file = path.join(dir, "bin", stub);
      writeFileSync(file, "#!/usr/bin/env bash\nexit 0\n");
      chmodSync(file, 0o755);
    }
    deploy(A);
    deploy(B);
    deploy(B);
    expect(readFileSync(path.join(dir, "previous"), "utf8").trim()).toBe(A);
  }, 60_000);
});
