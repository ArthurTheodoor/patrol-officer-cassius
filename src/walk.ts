import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";
import { Rules } from "./rules/index.js";
import { InputError, limits } from "./types.js";
import { sanitizedSnippet, snippetKey } from "./agent.js";
import type { Evidence, UntrustedSnippet } from "./types.js";

const binaryExtension = /\.(?:exe|dll|so(?:\.\d+)*|dylib|node|wasm|class|jar|pyc|pyo|o|a|lib|bin|dat|deb|rpm|msi|dmg|apk|ipa|zip|gz|tgz|tar|bz2|xz|7z|rar|pdf|png|jpe?g|gif|webp|ico|bmp|tiff?|mp[34]|m4a|avi|mov|wav|flac|ogg|woff2?|ttf|otf|eot|sqlite3?|db|docx?|xlsx?|pptx?)$/i;

const decoder = new TextDecoder("utf-8", { fatal: true });

// Snippets are inspection-local metadata. They are deliberately not enumerable
// report properties and are never included in a provider request.
const collectedSnippets = new WeakMap<Evidence, ReadonlyMap<string, UntrustedSnippet>>();

export function snippetsFor(evidence: Evidence): ReadonlyMap<string, UntrustedSnippet> {
  return collectedSnippets.get(evidence) ?? new Map<string, UntrustedSnippet>();
}

export function validName(name: string): boolean {
  if (!name || name.length > limits.path || /[\\\x00-\x1f\x7f]/.test(name)) return false;
  if (/^[A-Za-z]:/.test(name) || name.startsWith("/")) return false;
  const parts = name.split("/");
  return parts.length <= limits.depth &&
    parts.every(p => p !== "" && p !== "." && p !== "..");
}

export class Scanner {
  private readonly engine = new Rules();
  private readonly notes = new Set<string>();
  private readonly kinds = new Set<string>();
  private readonly snippets = new Map<string, UntrustedSnippet>();
  private entries = 0;
  private considered = 0;
  private files = 0;
  private bytes = 0;
  private incomplete = false;
  stopped = false;

  note(message: string): void {
    this.notes.add(message);
  }

  gap(message: string): void {
    this.incomplete = true;
    this.note(message);
  }

  stop(message: string): void {
    this.gap(message);
    this.stopped = true;
  }

  entry(): boolean {
    if (this.stopped) return false;
    if (++this.entries > limits.entries) {
      this.stop("Entry count limit reached.");
      return false;
    }
    return true;
  }

  excluded(name: string, directory = false): boolean {
    const parts = name.split("/");
    if (!directory) parts.pop();
    for (const p of parts) {
      if (p === ".git" || p === "node_modules") {
        this.note(`Excluded ${p} directories by policy.`);
        return true;
      }
    }
    return false;
  }

  reserve(name: string, size: number): boolean {
    if (this.stopped) return false;
    if (++this.considered > limits.files) {
      this.stop("File count limit reached.");
      return false;
    }
    if (size > limits.file) {
      this.gap("One or more files exceed the per-file size limit.");
      return false;
    }
    if (this.bytes + size > limits.bytes) {
      this.stop("Total file size limit reached.");
      return false;
    }
    this.bytes += size;
    if (binaryExtension.test(name)) {
      this.binary(name);
      return false;
    }
    return true;
  }

  private binary(file: string): void {
    this.gap("Binary or non-UTF-8 content was not inspected.");
    this.engine.add({
      id: "binary",
      category: "Code transparency",
      file,
      line: 1,
      penalty: 5,
      cap: 84,
      message: "Binary or unsupported text encoding; contents not inspected"
    });
  }

  read(name: string, content: Buffer): void {
    if (content.includes(0)) {
      this.binary(name);
      return;
    }
    let text: string;
    try {
      text = decoder.decode(content);
    } catch {
      this.binary(name);
      return;
    }
    this.files++;
    if (/(?:^|\/)SKILL\.md$/i.test(name)) this.kinds.add("agent skill");
    if (/(?:^|\/)(?:mcp\.json|\.mcp\.json|mcp-server\.[^/]+)$/i.test(name) ||
        /@modelcontextprotocol\/sdk|\bmcpServers\b/.test(text)) {
      this.kinds.add("MCP-related configuration or code");
    }
    if (/\.(?:[cm]?[jt]sx?|py|rb|sh|bash|ps1|go|rs|php|java)$/i.test(name)) {
      this.kinds.add("source code");
    }
    if (/\.(?:md|txt|prompt|rst)$/i.test(name)) this.kinds.add("text instructions");
    if (/(?:^|\/)(?:package\.json|requirements\.txt|pyproject\.toml|Cargo\.toml)$/i.test(name)) {
      this.kinds.add("dependency manifest");
    }

    this.engine.scan(name, text);

    // Capture only bounded, allowlisted vocabulary from lines with findings.
    // Do not retain the source file itself after this call.
    const matches = this.engine.findings.filter(f =>
      f.file === name && f.id !== "binary"
    );

    if (matches.length && this.snippets.size < limits.findings) {
      const lines = text.split(/\r\n?|\n|\u2028|\u2029/);
      for (const finding of matches) {
        if (this.snippets.size >= limits.findings) break;
        const key = snippetKey(name, finding.line);
        if (this.snippets.has(key)) continue;
        const line = lines[finding.line - 1];
        if (!line) continue;
        const snippet = sanitizedSnippet(line);
        if (snippet) this.snippets.set(key, snippet);
      }
    }
  }

  finish(source: Evidence["source"]): Evidence {
    this.engine.finish();
    if (!this.files) this.gap("No readable text files were inspected.");
    if (this.engine.truncated) this.gap("Finding count limit reached; repeated evidence omitted.");

    const evidence: Evidence = {
      source,
      findings: this.engine.findings,
      incomplete: this.incomplete,
      notes: [...this.notes],
      kinds: [...this.kinds].sort(),
      files: this.files,
      bytes: this.bytes
    };

    collectedSnippets.set(evidence, this.snippets);
    return evidence;
  }
}

// Open regular files only. Recheck the inode after opening and bound the
// actual read rather than relying on an earlier, potentially stale stat.
export async function readRegular(path: string, maximum: number): Promise<Buffer> {
  const before = await lstat(path);
  if (!before.isFile() || before.size > maximum) throw new InputError("Not a bounded regular file.");
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const handle = await open(path, flags);
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.dev !== before.dev || st.ino !== before.ino ||
        st.size !== before.size || st.size > maximum) {
      throw new InputError("File changed during inspection.");
    }
    const buffer = Buffer.alloc(st.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== st.size) throw new InputError("File changed during inspection.");
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

export async function walkLocal(target: string, scanner: Scanner): Promise<void> {
  const root = resolve(target);
  const initial = await lstat(root);
  if (initial.isSymbolicLink()) throw new InputError("A symlink cannot be the scan root.");
  if (!initial.isDirectory() && !initial.isFile()) {
    throw new InputError("Expected a regular file or directory.");
  }
  const canonical = await realpath(root);

  async function visit(path: string, name: string): Promise<void> {
    if (!scanner.entry()) return;
    if (name && !validName(name)) {
      scanner.gap("Unsupported filename or directory depth.");
      return;
    }
    try {
      const info = await lstat(path);
      if (info.isSymbolicLink()) {
        scanner.gap("Symlinks were skipped.");
        return;
      }
      if (scanner.excluded(name, info.isDirectory())) return;

      const actual = await realpath(path);
      const rel = relative(canonical, actual);
      if (rel === ".." || rel.startsWith(`..${sep}`) || resolve(canonical, rel) !== actual) {
        scanner.gap("A path escaped the scan root.");
        return;
      }
      if (info.isDirectory()) {
        const dir = await opendir(path);
        const children: string[] = [];
        for await (const child of dir) {
          if (children.length >= limits.entries) {
            scanner.gap("Directory entry limit reached.");
            break;
          }
          children.push(child.name);
        }
        children.sort();
        for (const child of children) {
          if (scanner.stopped) break;
          await visit(join(path, child), name ? `${name}/${child}` : child);
        }
      } else if (info.isFile()) {
        if (!scanner.reserve(name, info.size)) return;
        const content = await readRegular(path, info.size);
        if (content.length !== info.size) {
          scanner.gap("A file changed during inspection.");
          return;
        }
        scanner.read(name, content);
      } else {
        scanner.gap("Special filesystem entries were skipped.");
      }
    } catch {
      scanner.gap("One or more paths were unreadable or changed during inspection.");
    }
  }

  await visit(root, initial.isFile() ? basename(root) : "");
}
