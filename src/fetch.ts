import { createHash } from "node:crypto";
import { lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { scanTarball, scanZip } from "./archive.js";
import { Scanner, readRegular, walkLocal } from "./walk.js";
import { InputError, limits } from "./types.js";
import type { Evidence } from "./types.js";

export function githubArchive(input: string): string {
  const match = /^https:\/\/github\.com\/([a-zA-Z0-9][a-zA-Z0-9-]{0,38})\/([a-zA-Z0-9_.-]{1,100})(?:\/tree\/([a-zA-Z0-9_.-]{1,128}))?\/?$/.exec(input);
  if (!match) {
    throw new InputError("Expected a public https://github.com/owner/repository URL, optionally /tree/ref.");
  }
  const owner = match[1]!;
  const repo = match[2]!.replace(/\.git$/, "");
  const ref = match[3] ?? "HEAD";
  if (!repo || [repo, ref].some(p => p === "." || p === "..")) {
    throw new InputError("Invalid GitHub project or reference.");
  }
  return `https://codeload.github.com/${owner}/${repo}/tar.gz/${ref}`;
}

async function download(url: string, scanner: Scanner): Promise<Buffer | undefined> {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(25000),
    headers: {
      "User-Agent": "patrol-officer-cassius/1.0",
      "Accept-Encoding": "identity"
    }
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new InputError(`GitHub archive unavailable (HTTP ${response.status}).`);
  }
  if (Number(response.headers.get("content-length")) > limits.archive) {
    await response.body.cancel();
    scanner.stop("Compressed archive size limit reached.");
    return;
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limits.archive) {
        await reader.cancel();
        scanner.stop("Compressed archive size limit reached.");
        return;
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

function digest(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export async function collect(target: string): Promise<Evidence> {
  if (!target || target.length > 4096 || /[\x00-\x1f\x7f]/.test(target)) {
    throw new InputError("Invalid target.");
  }
  const scanner = new Scanner();
  const remote = /^[a-z][a-z0-9+.-]*:\/\//i.test(target);
  const url = remote ? githubArchive(target) : undefined;
  const temp = await mkdtemp(join(tmpdir(), "cassius-"));

  try {
    if (url) {
      const data = await download(url, scanner);
      if (!data) return scanner.finish("github");
      await writeFile(join(temp, "source.tar.gz"), data, { flag: "wx", mode: 0o600 });
      const commit = scanTarball(data, scanner);
      const evidence = scanner.finish("github");
      evidence.archiveSha256 = digest(data);
      if (commit) evidence.commit = commit;
      else scannerCommitNote(evidence);
      return evidence;
    }

    const path = resolve(target);
    const info = await lstat(path);
    if (info.isSymbolicLink()) throw new InputError("A symlink cannot be the scan root.");
    if (info.isFile() && /\.zip$/i.test(path)) {
      if (info.size > limits.archive) {
        scanner.stop("Compressed archive size limit reached.");
        return scanner.finish("zip");
      }
      const data = await readRegular(path, limits.archive);
      await scanZip(data, temp, scanner);
      const evidence = scanner.finish("zip");
      evidence.archiveSha256 = digest(data);
      return evidence;
    }
    await walkLocal(path, scanner);
    return scanner.finish("local");
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError(remote
      ? "Could not retrieve or inspect the GitHub archive."
      : "Could not open or inspect the local target.");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

function scannerCommitNote(evidence: Evidence): void {
  evidence.notes.push("Git commit unavailable; use the archive SHA-256 to identify this snapshot.");
}
