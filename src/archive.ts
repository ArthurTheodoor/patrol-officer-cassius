import { execFile } from "node:child_process";
import { access, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { InputError, limits } from "./types.js";
import { Scanner, validName } from "./walk.js";

const utf8 = new TextDecoder("utf-8", { fatal: true });

function field(block: Buffer, offset: number, length: number): string {
  const b = block.subarray(offset, offset + length);
  const nul = b.indexOf(0);
  return utf8.decode(nul < 0 ? b : b.subarray(0, nul));
}

function octal(block: Buffer, offset: number, length: number): number {
  const raw = field(block, offset, length).trim();
  if (!/^[0-7]+$/.test(raw)) throw new InputError("Invalid tar numeric field.");
  const value = Number.parseInt(raw, 8);
  if (!Number.isSafeInteger(value)) throw new InputError("Invalid tar size.");
  return value;
}

function paxFields(data: Buffer): Map<string, string> {
  const values = new Map<string, string>();
  let cursor = 0;
  while (cursor < data.length) {
    const space = data.indexOf(32, cursor);
    if (space < 0 || space - cursor > 9) throw new InputError("Invalid PAX record.");
    const digits = data.toString("ascii", cursor, space);
    if (!/^\d+$/.test(digits)) throw new InputError("Invalid PAX record.");
    const end = cursor + Number(digits);
    if (end <= space + 1 || end > data.length || data[end - 1] !== 10) {
      throw new InputError("Invalid PAX record length.");
    }
    const record = utf8.decode(data.subarray(space + 1, end - 1));
    const eq = record.indexOf("=");
    if (eq <= 0) throw new InputError("Invalid PAX attribute.");
    values.set(record.slice(0, eq), record.slice(eq + 1));
    cursor = end;
  }
  return values;
}

// GitHub tarballs are parsed as data. No archive path is ever written to disk.
export function scanTarball(compressed: Buffer, scanner: Scanner): string | undefined {
  let tar: Buffer;
  try {
    tar = gunzipSync(compressed, { maxOutputLength: limits.expanded });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") {
      scanner.stop("Expanded archive size limit reached.");
      return;
    }
    throw new InputError("Invalid gzip archive.");
  }

  let cursor = 0;
  let prefix: string | undefined;
  let commit: string | undefined;
  let pending = new Map<string, string>();
  const seen = new Set<string>();
  let ended = false;

  while (cursor + 512 <= tar.length && !scanner.stopped) {
    const header = tar.subarray(cursor, cursor + 512);
    cursor += 512;
    if (header.every(byte => byte === 0)) {
      ended = true;
      if (tar.subarray(cursor).some(byte => byte !== 0)) {
        scanner.gap("Unexpected content after tar terminator.");
      }
      break;
    }
    if (!scanner.entry()) break;
    const checksum = octal(header, 148, 8);
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : header[i]!;
    if (sum !== checksum) throw new InputError("Invalid tar checksum.");

    const size = octal(header, 124, 12);
    const type = header[156]!;
    if (size > tar.length - cursor) throw new InputError("Truncated tar archive.");
    const content = tar.subarray(cursor, cursor + size);
    cursor += Math.ceil(size / 512) * 512;

    if (type === 103 || type === 120) {
      if (size > 65536) throw new InputError("Excessive tar metadata.");
      const values = paxFields(content);
      if (values.has("size") || [...values.keys()].some(k => k.startsWith("GNU.sparse"))) {
        throw new InputError("Unsupported tar size or sparse metadata.");
      }
      if (type === 103) {
        if (values.has("path") || values.has("linkpath")) {
          throw new InputError("Unsupported global tar path.");
        }
        const comment = values.get("comment");
        if (comment && /^[a-f0-9]{40,64}$/i.test(comment)) commit = comment;
      } else {
        pending = values;
      }
      continue;
    }

    const dir = type === 53;
    const base = field(header, 0, 100);
    const parent = field(header, 345, 155);
    let full = pending.get("path") ?? (parent ? `${parent}/${base}` : base);
    pending.clear();
    if (dir && full.endsWith("/")) full = full.slice(0, -1);

    if (!validName(full)) {
      scanner.gap("Unsafe or unsupported tar entry skipped.");
      continue;
    }
    const [root, ...rest] = full.split("/");
    prefix ??= root;
    if (root !== prefix) {
      scanner.gap("Unexpected archive root skipped.");
      continue;
    }
    const name = rest.join("/");
    if (!name && dir) continue;
    if (!name) {
      scanner.gap("Missing archive root directory.");
      continue;
    }
    if (scanner.excluded(name, dir) || dir) continue;
    if (type !== 0 && type !== 48) {
      scanner.gap("Archive links or special entries were skipped.");
      continue;
    }
    if (seen.has(name)) {
      scanner.gap("Duplicate archive entry.");
      continue;
    }
    seen.add(name);
    if (scanner.reserve(name, size)) scanner.read(name, content);
  }
  if (!ended && !scanner.stopped) throw new InputError("Missing tar terminator.");
  return commit;
}

async function unzipBinary(): Promise<string> {
  // Never discover executables in the target or invoke a shell.
  const paths = process.platform === "win32"
    ? ["C:\\Program Files\\Git\\usr\\bin\\unzip.exe"]
    : ["/usr/bin/unzip", "/bin/unzip", "/usr/local/bin/unzip"];
  for (const candidate of paths) {
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Try the next trusted system location.
    }
  }
  throw new InputError("ZIP unsupported: system unzip was not found.");
}

function unzipMember(binary: string, cwd: string, name: string, size: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(binary, ["-p", "input.zip", name], {
      cwd,
      env: { LANG: "C", LC_ALL: "C" },
      encoding: "buffer",
      maxBuffer: Math.max(1024, size + 1),
      timeout: 4000,
      killSignal: "SIGKILL",
      windowsHide: true
    }, (error, stdout) => {
      if (error || stdout.length !== size) reject(new InputError("ZIP member could not be read."));
      else resolve(stdout);
    }).stdin?.end();
  });
}

// Read the central directory ourselves so filename controls, wildcard patterns,
// links, encryption and oversized entries can be rejected before invoking unzip.
// unzip only writes to stdout; archive-supplied paths are never extracted.
export async function scanZip(data: Buffer, temp: string, scanner: Scanner): Promise<void> {
  const binary = await unzipBinary();
  await writeFile(join(temp, "input.zip"), data, { flag: "wx", mode: 0o600 });
  let end = data.length - 22;
  const minimum = Math.max(0, end - 65535);
  for (; end >= minimum; end--) {
    if (data.readUInt32LE(end) === 0x06054b50 &&
        end + 22 + data.readUInt16LE(end + 20) === data.length) break;
  }
  if (end < minimum) throw new InputError("Invalid ZIP directory.");

  const count = data.readUInt16LE(end + 10);
  const length = data.readUInt32LE(end + 12);
  let offset = data.readUInt32LE(end + 16);
  if (data.readUInt16LE(end + 4) || data.readUInt16LE(end + 6) ||
      data.readUInt16LE(end + 8) !== count || count === 65535 ||
      offset + length !== end) {
    throw new InputError("Unsupported multi-disk, ZIP64 or malformed ZIP archive.");
  }

  const seen = new Set<string>();
  const deadline = Date.now() + 30000;
  for (let i = 0; i < count && !scanner.stopped; i++) {
    if (!scanner.entry()) break;
    if (Date.now() > deadline) {
      scanner.stop("ZIP inspection time limit reached.");
      break;
    }
    if (offset + 46 > end || data.readUInt32LE(offset) !== 0x02014b50) {
      throw new InputError("Invalid ZIP entry.");
    }
    const flags = data.readUInt16LE(offset + 8);
    const method = data.readUInt16LE(offset + 10);
    const size = data.readUInt32LE(offset + 24);
    const nameLength = data.readUInt16LE(offset + 28);
    const extraLength = data.readUInt16LE(offset + 30);
    const commentLength = data.readUInt16LE(offset + 32);
    const mode = data.readUInt32LE(offset + 38) >>> 16;
    const local = data.readUInt32LE(offset + 42);
    const raw = data.subarray(offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + extraLength + commentLength;
    if (offset > end || local + 30 > end || data.readUInt32LE(local) !== 0x04034b50) {
      throw new InputError("Invalid ZIP member offset.");
    }
    const localNameSize = data.readUInt16LE(local + 26);
    if (!raw.equals(data.subarray(local + 30, local + 30 + localNameSize))) {
      throw new InputError("Inconsistent ZIP member names.");
    }

    const original = raw.toString("latin1");
    const directory = original.endsWith("/");
    const name = directory ? original.slice(0, -1) : original;
    if (!validName(name) || !/^[\x20-\x7e]+$/.test(name) ||
        /[*?[\]]/.test(name) || name.startsWith("-")) {
      scanner.gap("Unsafe or unsupported ZIP member name skipped.");
      continue;
    }
    if (scanner.excluded(name, directory)) continue;
    if (seen.has(name)) {
      scanner.gap("Duplicate ZIP member skipped.");
      continue;
    }
    seen.add(name);
    const kind = mode & 0xf000;
    if (kind !== 0 && kind !== 0x8000 && !(directory && kind === 0x4000)) {
      scanner.gap("ZIP links or special entries were skipped.");
      continue;
    }
    if (directory) {
      if (size !== 0) scanner.gap("Unexpected ZIP directory content.");
      continue;
    }
    if ((flags & 1) || (method !== 0 && method !== 8)) {
      scanner.gap("Encrypted or unsupported ZIP member skipped.");
      continue;
    }
    if (!scanner.reserve(name, size)) continue;
    try {
      scanner.read(name, await unzipMember(binary, temp, name, size));
    } catch {
      scanner.gap("ZIP member unreadable or decompression limit reached.");
    }
  }
  if (!scanner.stopped && offset !== end) throw new InputError("Inconsistent ZIP directory.");
}
