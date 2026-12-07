// Upload service: receives the files the page picked, in base64 chunks, and
// writes them into the project folder. The page never touches the disk, and a
// zip is unpacked here rather than in the browser, so the bytes travel once and
// compressed.
import http from "node:http";
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync, type Dirent } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { unzipSync } from "fflate";

const PORT = Number(process.env.OPENCHAMBER_SERVICE_PORT || 0);
const TOKEN = process.env.OPENCHAMBER_SERVICE_TOKEN || "";
const DATA_DIR =
  process.env.OPENCHAMBER_SERVICE_DATA_DIR ||
  path.join(os.tmpdir(), "openchamber-upload");
const PARTS_DIR = path.join(DATA_DIR, "parts");

const MAX_FILES = 5000;
const BODY_MAX = 200_000;
// Bounds for an archive: enough for a real project, small enough that the
// unpacked bytes fit in memory without taking the service down.
const ZIP_MAX_ENTRIES = 20_000;
const ZIP_MAX_BYTES = 1_500_000_000;
// Named in the message a refused archive gets, so the number the user reads is
// the number the check used.
const ZIP_MAX_BYTES_LABEL = `${(ZIP_MAX_BYTES / 1_000_000_000).toFixed(1)} GB`;
const JUNK = new Set([".DS_Store", "Thumbs.db", "desktop.ini", ".localized"]);

type FilePlan = {
  rel: string;
  part: string;
  size: number;
  received: number;
  handle: FileHandle;
};
type Job = {
  directory: string;
  destDir: string;
  dir: string;
  files: FilePlan[];
  pendingWrites: number;
  idleWaiters: (() => void)[];
};

const jobs = new Map<string, Job>();

const answer = (status: number, body: unknown) => ({ status, body });
const fail = (status: number, error: string) => answer(status, { error });

const cleanSegment = (raw: string): string =>
  raw
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[<>:"|?*\\/]/g, "_")
    .trim()
    .slice(0, 120);

// Anything the browser sends as a relative path becomes a list of harmless
// segments: no `..`, no absolute roots, no separators inside a segment.
const safeSegments = (input: unknown): string[] => {
  if (typeof input !== "string") return [];
  return input
    .split(/[\\/]+/)
    .map((part) => part.trim())
    .filter((part) => part !== "" && part !== "." && part !== "..")
    .map(cleanSegment)
    .filter((part) => part !== "")
    .slice(0, 32);
};

const isInside = (root: string, target: string): boolean => {
  const relative = path.relative(root, target);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
};

const HOME = os.homedir();

// Resolve existing ancestors as well as the lexical path: a symlink inside the
// project must not redirect an upload or a folder listing outside it.
const resolveInsideProject = async (
  root: string,
  target: string,
): Promise<string | null> => {
  const realRoot = await fs.realpath(root).catch(() => null);
  if (!realRoot) return null;
  let candidate = path.resolve(target);
  const suffix: string[] = [];
  while (true) {
    const realCandidate = await fs.realpath(candidate).catch(() => null);
    if (realCandidate) {
      const resolved = path.join(realCandidate, ...suffix);
      return isInside(realRoot, resolved) ? resolved : null;
    }
    const parent = path.dirname(candidate);
    if (parent === candidate) return null;
    suffix.unshift(path.basename(candidate));
    candidate = parent;
  }
};

// Short, readable form: project-relative.
const displayPath = (root: string, target: string): string => {
  const slash = (value: string): string => value.split(path.sep).join("/");
  const canonicalRoot = realpathSync(root);
  if (isInside(canonicalRoot, target)) {
    const relative = slash(path.relative(canonicalRoot, target));
    return relative === "" ? "." : relative;
  }
  return slash(target);
};

// Upload destinations are confined to the open project. The host service
// process itself is not sandboxed, so never offer or accept broader paths here.
const resolveDest = (
  root: string,
  input: unknown,
): { dir: string } | { error: string } => {
  const raw = typeof input === "string" ? input.trim() : "";
  if (raw === "") return { dir: root };
  const dir = raw.startsWith("~/")
    ? path.resolve(HOME, raw.slice(2))
    : path.resolve(root, raw);
  if (dir === path.parse(dir).root || !isInside(root, dir)) {
    return { error: "Choose a folder inside the open project." };
  }
  return { dir };
};

const browseDest = (
  root: string,
  input: unknown,
): { dir: string } | { error: string } => {
  const destination = resolveDest(root, input);
  return destination;
};

const uniqueName = (
  dir: string,
  name: string,
  reserved: Set<string> = new Set(),
): string => {
  const ext = path.extname(name);
  const base =
    ext && ext !== name ? name.slice(0, name.length - ext.length) : name;
  let candidate = name;
  let counter = 2;
  while (existsSync(path.join(dir, candidate)) || reserved.has(candidate)) {
    candidate = `${base}-${counter}${ext}`;
    counter += 1;
  }
  return candidate;
};

const isZip = (name: string): boolean => /\.zip$/i.test(name);
const zipStem = (name: string): string => name.replace(/\.zip$/i, "");

type Written = { path: string; size: number; absolute: string };
type ExtractedArchive = {
  path: string;
  size: number;
  count: number;
  contents: { path: string; size: number }[];
  truncated: boolean;
};

const junkEntry = (segments: string[]): boolean => {
  if (segments[0] === "__MACOSX") return true;
  return segments.some(
    (segment) => JUNK.has(segment) || segment.startsWith("._"),
  );
};

// A zip is unpacked next to where the zip itself would have gone. A single
// top-level folder is kept, matching `unzip`; a flat archive is put in a folder
// named after the zip so two archives never merge. `written` is null when the
// bytes are not a usable archive, so the caller can store the zip as it came;
// `note` is set only when a limit refused it, so the page can say which limit
// and how big the archive was.
const unpackZip = async (
  plan: FilePlan,
  parent: string,
  root: string,
): Promise<{ written: Written[] | null; note: string | null }> => {
  // Inspect central-directory metadata before unzipSync allocates the entries.
  // Reject ZIP64/multi-disk/ambiguous archives rather than trusting values that
  // cannot be bounded with this lightweight preflight.
  const zipLimits = async (): Promise<{
    entries: number;
    bytes: number;
  } | null> => {
    const handle = await fs.open(plan.part, "r");
    try {
      const { size } = await handle.stat();
      const tailLength = Math.min(size, 65_557);
      const tail = Buffer.alloc(tailLength);
      await handle.read(tail, 0, tailLength, size - tailLength);
      let eocd = -1;
      for (let i = tail.length - 22; i >= 0; i -= 1) {
        if (tail.readUInt32LE(i) === 0x06054b50) {
          eocd = i;
          break;
        }
      }
      if (eocd < 0 || eocd + 22 > tail.length) return null;
      const disk = tail.readUInt16LE(eocd + 4);
      const directoryDisk = tail.readUInt16LE(eocd + 6);
      const diskEntries = tail.readUInt16LE(eocd + 8);
      const count = tail.readUInt16LE(eocd + 10);
      const directorySize = tail.readUInt32LE(eocd + 12);
      const directoryOffset = tail.readUInt32LE(eocd + 16);
      if (
        disk !== 0 ||
        directoryDisk !== 0 ||
        diskEntries !== count ||
        count === 0xffff ||
        directorySize === 0xffffffff ||
        directoryOffset === 0xffffffff ||
        directoryOffset + directorySize > size
      )
        return null;
      if (count > ZIP_MAX_ENTRIES) return { entries: count, bytes: 0 };

      let total = 0;
      // Typical project archives have a small central directory. Read it once
      // rather than issuing one filesystem read per file. Keep the allocation
      // bounded; unusually large directories use the small-header fallback.
      if (directorySize <= 64 * 1024 * 1024) {
        const directory = Buffer.alloc(directorySize);
        const { bytesRead } = await handle.read(
          directory,
          0,
          directory.length,
          directoryOffset,
        );
        if (bytesRead !== directorySize) return null;
        let cursor = 0;
        for (let index = 0; index < count; index += 1) {
          if (
            cursor + 46 > directory.length ||
            directory.readUInt32LE(cursor) !== 0x02014b50
          )
            return null;
          const compressedSize = directory.readUInt32LE(cursor + 20);
          const uncompressedSize = directory.readUInt32LE(cursor + 24);
          const nameLength = directory.readUInt16LE(cursor + 28);
          const extraLength = directory.readUInt16LE(cursor + 30);
          const commentLength = directory.readUInt16LE(cursor + 32);
          if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff)
            return null;
          total += uncompressedSize;
          if (total > ZIP_MAX_BYTES) return { entries: count, bytes: total };
          cursor += 46 + nameLength + extraLength + commentLength;
          if (cursor > directory.length) return null;
        }
      } else {
        let cursor = directoryOffset;
        const header = Buffer.alloc(46);
        for (let index = 0; index < count; index += 1) {
          await handle.read(header, 0, header.length, cursor);
          if (header.readUInt32LE(0) !== 0x02014b50) return null;
          const compressedSize = header.readUInt32LE(20);
          const uncompressedSize = header.readUInt32LE(24);
          const nameLength = header.readUInt16LE(28);
          const extraLength = header.readUInt16LE(30);
          const commentLength = header.readUInt16LE(32);
          if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff)
            return null;
          total += uncompressedSize;
          if (total > ZIP_MAX_BYTES) return { entries: count, bytes: total };
          cursor += 46 + nameLength + extraLength + commentLength;
          if (cursor > directoryOffset + directorySize) return null;
        }
      }
      return { entries: count, bytes: total };
    } catch {
      return null;
    } finally {
      await handle.close();
    }
  };

  const limits = await zipLimits();
  if (!limits) return { written: null, note: null };
  if (limits && limits.entries > ZIP_MAX_ENTRIES) {
    return {
      written: null,
      note: `${plan.rel} holds ${limits.entries.toLocaleString("en-US")} entries, past the ${ZIP_MAX_ENTRIES.toLocaleString("en-US")}-entry limit for unpacking, so it was saved as a .zip.`,
    };
  }
  if (limits && limits.bytes > ZIP_MAX_BYTES) {
    return {
      written: null,
      note: `${plan.rel} unpacks to ${(limits.bytes / 1_000_000_000).toFixed(1)} GB, past the ${ZIP_MAX_BYTES_LABEL} limit for unpacking, so it was saved as a .zip.`,
    };
  }
  let entries: [string, Uint8Array][];
  try {
    const bytes = new Uint8Array(await fs.readFile(plan.part));
    entries = Object.entries(unzipSync(bytes)).filter(
      ([name]) => !name.endsWith("/"),
    );
  } catch {
    return { written: null, note: null };
  }
  if (entries.length === 0) return { written: null, note: null };
  if (entries.length > ZIP_MAX_ENTRIES) {
    return {
      written: null,
      note: `${plan.rel} holds ${entries.length.toLocaleString("en-US")} entries, past the ${ZIP_MAX_ENTRIES.toLocaleString("en-US")}-entry limit for unpacking, so it was saved as a .zip.`,
    };
  }

  const cleaned = entries
    .map(([name, data]) => ({ segments: safeSegments(name), data }))
    .filter((item) => item.segments.length > 0)
    .filter((item) => !junkEntry(item.segments));
  if (cleaned.length === 0) return { written: null, note: null };

  const total = cleaned.reduce((sum, item) => sum + item.data.length, 0);
  if (total > ZIP_MAX_BYTES) {
    return {
      written: null,
      note: `${plan.rel} unpacks to ${(total / 1_000_000_000).toFixed(1)} GB, past the ${ZIP_MAX_BYTES_LABEL} limit for unpacking, so it was saved as a .zip.`,
    };
  }

  const roots = new Set(cleaned.map((item) => item.segments[0]));
  const singleRoot = roots.size === 1 ? [...roots][0] : null;
  const keepRoot =
    Boolean(singleRoot) && cleaned.every((item) => item.segments.length > 1);
  const base = keepRoot
    ? []
    : [`${zipStem(path.basename(plan.rel)) || "archive"}`];

  const directories = new Map<string, string>();
  for (const item of cleaned) {
    const segments = [...base, ...item.segments];
    segments.pop();
    const requestedDir = path.join(parent, ...segments);
    if (directories.has(requestedDir) || !isInside(parent, requestedDir))
      continue;
    const checkedDir = await resolveInsideProject(root, requestedDir);
    if (!checkedDir) continue;
    await fs.mkdir(checkedDir, { recursive: true });
    const dir = await resolveInsideProject(root, checkedDir);
    if (!dir) continue;
    directories.set(requestedDir, dir);
  }

  const reservedByDirectory = new Map<string, Set<string>>();
  const targets: { target: string; data: Uint8Array }[] = [];
  for (const item of cleaned) {
    const segments = [...base, ...item.segments];
    const name = segments.pop() ?? "file";
    const requestedDir = path.join(parent, ...segments);
    const dir = directories.get(requestedDir);
    if (!dir) continue;
    let reserved = reservedByDirectory.get(dir);
    if (!reserved) {
      reserved = new Set<string>();
      reservedByDirectory.set(dir, reserved);
    }
    const unique = uniqueName(dir, name, reserved);
    reserved.add(unique);
    targets.push({ target: path.join(dir, unique), data: item.data });
  }

  // Directory creation and symlink checks stay ordered; independent file
  // writes then run with bounded concurrency instead of one syscall chain per
  // entry. Preserve result order for stable callers and tests.
  const written = new Array<Written>(targets.length);
  let cursor = 0;
  const writeWorker = async (): Promise<void> => {
    while (true) {
      const index = cursor++;
      const entry = targets[index];
      if (!entry) return;
      await fs.writeFile(entry.target, entry.data);
      written[index] = {
        path: displayPath(root, entry.target),
        size: entry.data.length,
        absolute: entry.target,
      };
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(8, targets.length) }, writeWorker),
  );
  return { written: written.length > 0 ? written : null, note: null };
};

const start = async (body: Record<string, unknown>) => {
  const directory = typeof body.directory === "string" ? body.directory : "";
  if (!directory) return fail(400, "No project folder is open.");

  const root = path.resolve(directory);
  const stat = await fs.stat(root).catch(() => null);
  if (!stat || !stat.isDirectory())
    return fail(400, "That project folder is not available any more.");

  const incoming = Array.isArray(body.files)
    ? (body.files as Record<string, unknown>[])
    : [];
  if (incoming.length === 0) return fail(400, "Nothing to upload.");
  if (incoming.length > MAX_FILES)
    return fail(
      400,
      `That is ${incoming.length} files. The limit for one upload is ${MAX_FILES}.`,
    );

  const dest = resolveDest(root, body.dest);
  if ("error" in dest) return fail(400, dest.error);
  const safeDest = await resolveInsideProject(root, dest.dir);
  if (!safeDest) return fail(400, "Choose a folder inside the open project.");
  const destDir = safeDest;

  const id = randomUUID();
  const jobDir = path.join(PARTS_DIR, id);
  await fs.mkdir(destDir, { recursive: true });
  await fs.mkdir(jobDir, { recursive: true });

  const files: FilePlan[] = [];
  try {
    for (let index = 0; index < incoming.length; index += 1) {
      const entry = incoming[index] ?? {};
      const rel = safeSegments(entry.path).join("/") || `file-${index + 1}`;
      const size = Number(entry.size);
      const part = path.join(jobDir, `${index}.part`);
      const handle = await fs.open(part, "w+");
      files.push({
        rel,
        part,
        size: Number.isFinite(size) ? Math.max(0, size) : 0,
        received: 0,
        handle,
      });
    }
  } catch (error) {
    await Promise.all(
      files.map((file) => file.handle.close().catch(() => undefined)),
    );
    await fs.rm(jobDir, { recursive: true, force: true });
    throw error;
  }

  jobs.set(id, {
    directory: root,
    destDir,
    dir: jobDir,
    files,
    pendingWrites: 0,
    idleWaiters: [],
  });
  return answer(200, {
    uploadId: id,
    dest: displayPath(root, destDir),
    absolute: destDir,
    count: files.length,
  });
};

const chunk = async (body: Record<string, unknown>) => {
  const job = jobs.get(typeof body.uploadId === "string" ? body.uploadId : "");
  if (!job) return fail(404, "That upload is no longer open. Start it again.");

  const index = Number(body.index);
  const plan = job.files[index];
  if (!plan) return fail(400, "That file is not part of this upload.");
  if (typeof body.data !== "string" || body.data === "")
    return fail(400, "Empty chunk.");

  // Chunks carry their offset and land there, so the page can keep several in
  // flight: each request through the host costs a fixed few hundred
  // milliseconds, and one-at-a-time put a 10 MB upload at minutes.
  const offset = Number(body.offset);
  if (!Number.isFinite(offset) || offset < 0)
    return fail(400, "That chunk has no place in the file.");
  const buffer = Buffer.from(body.data, "base64");
  if (plan.size > 0 && offset + buffer.byteLength > plan.size) {
    return fail(400, "That chunk runs past the end of the file.");
  }
  job.pendingWrites += 1;
  try {
    await plan.handle.write(buffer, 0, buffer.byteLength, offset);
  } finally {
    job.pendingWrites -= 1;
    if (job.pendingWrites === 0) {
      for (const resolve of job.idleWaiters.splice(0)) resolve();
    }
  }
  plan.received += buffer.byteLength;
  return answer(200, { received: plan.received });
};

const finish = async (body: Record<string, unknown>) => {
  const id = typeof body.uploadId === "string" ? body.uploadId : "";
  const job = jobs.get(id);
  if (!job) return fail(404, "That upload is no longer open. Start it again.");
  jobs.delete(id);
  if (job.pendingWrites > 0) {
    await new Promise<void>((resolve) => job.idleWaiters.push(resolve));
  }
  await Promise.all(job.files.map((file) => file.handle.close()));

  const destDir = job.destDir;
  const extractZips = body.extractZips !== false;
  const written: Written[] = [];
  const notes: string[] = [];
  const archives: ExtractedArchive[] = [];

  try {
    await fs.mkdir(destDir, { recursive: true });
    for (const plan of job.files) {
      const segments = plan.rel.split("/").filter(Boolean);
      const name = segments.pop() ?? "file";
      const requestedParent = path.join(destDir, ...segments);
      if (!isInside(destDir, requestedParent)) continue;
      const checkedParent = await resolveInsideProject(
        job.directory,
        requestedParent,
      );
      if (!checkedParent) continue;
      await fs.mkdir(checkedParent, { recursive: true });
      const parent = await resolveInsideProject(job.directory, checkedParent);
      if (!parent) continue;

      if (extractZips && isZip(name)) {
        const unpacked = await unpackZip(plan, parent, job.directory);
        if (unpacked.written) {
          written.push(...unpacked.written);
          archives.push({
            path: plan.rel,
            size: plan.size,
            count: unpacked.written.length,
            contents: unpacked.written
              .slice(0, 20)
              .map(({ path, size }) => ({ path, size })),
            truncated: unpacked.written.length > 20,
          });
          await fs.unlink(plan.part).catch(() => undefined);
          continue;
        }
        if (unpacked.note) notes.push(unpacked.note);
      }

      const target = path.join(parent, uniqueName(parent, name));
      try {
        await fs.rename(plan.part, target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "EXDEV") throw error;
        await fs.copyFile(plan.part, target);
        await fs.unlink(plan.part);
      }
      const info = await fs.stat(target);
      written.push({
        path: displayPath(job.directory, target),
        size: info.size,
        absolute: target,
      });
    }
  } finally {
    await fs.rm(job.dir, { recursive: true, force: true });
  }

  return answer(200, {
    dest: displayPath(job.directory, destDir),
    files: written,
    notes,
    archives,
  });
};

const resolve = async (body: Record<string, unknown>) => {
  const directory = typeof body.directory === "string" ? body.directory : "";
  if (!directory) return fail(400, "No project folder is open.");
  const root = path.resolve(directory);
  const dest = resolveDest(root, body.dest);
  if ("error" in dest) return fail(400, dest.error);
  const safeDest = await resolveInsideProject(root, dest.dir);
  if (!safeDest) return fail(400, "Choose a folder inside the open project.");
  return answer(200, {
    absolute: safeDest,
    display: displayPath(root, safeDest),
  });
};

const BROWSE_MAX_ENTRIES = 200;

type Listing = { name: string; size: number };

const browse = async (body: Record<string, unknown>) => {
  const directory = typeof body.directory === "string" ? body.directory : "";
  if (!directory) return fail(400, "No project folder is open.");
  const root = path.resolve(directory);
  const dest = browseDest(root, body.dest);
  if ("error" in dest) return fail(400, dest.error);
  const safeDir = await resolveInsideProject(root, dest.dir);
  if (!safeDir) return fail(400, "Choose a folder inside the open project.");

  let entries: Dirent[] = [];
  try {
    entries = await fs.readdir(safeDir, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // A folder that is not there yet is the normal state of a destination the
    // upload will create; anything else (a file, a permission wall) is worth
    // saying out loud instead of pretending it is empty.
    if (code !== "ENOENT") {
      return fail(
        400,
        code === "ENOTDIR"
          ? "That is a file, not a folder."
          : "That folder cannot be read.",
      );
    }
  }
  const folders: string[] = [];
  const files: Listing[] = [];
  for (const entry of entries) {
    if (entry.isDirectory()) folders.push(entry.name);
    else if (entry.isFile()) {
      const info = await fs
        .stat(path.join(safeDir, entry.name))
        .catch(() => null);
      files.push({ name: entry.name, size: info?.size ?? 0 });
    }
  }
  folders.sort((a, b) => a.localeCompare(b));
  files.sort((a, b) => a.name.localeCompare(b.name));

  return answer(200, {
    absolute: safeDir,
    display: displayPath(root, safeDir),
    parent: safeDir !== realpathSync(root) ? path.dirname(safeDir) : null,
    selectable: true,
    reason: null,
    project: await fs.realpath(root).catch(() => root),
    folders: folders.slice(0, BROWSE_MAX_ENTRIES),
    files: files.slice(0, BROWSE_MAX_ENTRIES),
    // Totals travel with the slices so the picker can name the cap it hit
    // instead of only saying that something did not fit.
    folderTotal: folders.length,
    fileTotal: files.length,
    truncated:
      folders.length > BROWSE_MAX_ENTRIES || files.length > BROWSE_MAX_ENTRIES,
  });
};

// A destination the upload would create on its own, made on request instead, so
// the picker can step into a folder that is about to hold the files.
const mkdir = async (body: Record<string, unknown>) => {
  const directory = typeof body.directory === "string" ? body.directory : "";
  if (!directory) return fail(400, "No project folder is open.");
  const root = path.resolve(directory);
  const parent = browseDest(root, body.dest);
  if ("error" in parent) return fail(400, parent.error);
  const safeParent = await resolveInsideProject(root, parent.dir);
  if (!safeParent) return fail(400, "Choose a folder inside the open project.");

  const typed = typeof body.name === "string" ? body.name.trim() : "";
  if (typed === "") return fail(400, "Type a folder name.");
  if (typed.includes("/") || typed.includes("\\"))
    return fail(400, "A folder name cannot contain a slash.");
  const name = cleanSegment(typed);
  if (name === "" || name === "." || name === "..")
    return fail(400, "That is not a usable folder name.");

  const dir = path.join(safeParent, name);
  if (!isInside(safeParent, dir) || dir === safeParent)
    return fail(400, "That is not a usable folder name.");

  try {
    await fs.mkdir(dir);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST")
      return fail(409, `A folder called ${name} is already here.`);
    if (code === "EACCES" || code === "EPERM")
      return fail(
        403,
        `Cannot create a folder in ${displayPath(root, parent.dir)}.`,
      );
    throw error;
  }
  return answer(200, { absolute: dir, display: displayPath(root, dir), name });
};

const cancel = async (body: Record<string, unknown>) => {
  const id = typeof body.uploadId === "string" ? body.uploadId : "";
  const job = jobs.get(id);
  if (job) {
    jobs.delete(id);
    if (job.pendingWrites > 0) {
      await new Promise<void>((resolve) => job.idleWaiters.push(resolve));
    }
    await Promise.all(
      job.files.map((file) => file.handle.close().catch(() => undefined)),
    );
    await fs.rm(job.dir, { recursive: true, force: true });
  }
  return answer(200, { cancelled: true });
};

const handle = async (
  method: string,
  pathname: string,
  body: Record<string, unknown>,
) => {
  if (pathname === "/health") return answer(200, { ready: true });
  if (method !== "POST") return fail(404, "Unknown route.");
  if (pathname === "/start") return start(body);
  if (pathname === "/resolve") return resolve(body);
  if (pathname === "/browse") return browse(body);
  if (pathname === "/mkdir") return mkdir(body);
  if (pathname === "/chunk") return chunk(body);
  if (pathname === "/finish") return finish(body);
  if (pathname === "/cancel") return cancel(body);
  return fail(404, "Unknown route.");
};

const server = http.createServer((req, res) => {
  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
    res.writeHead(401).end();
    return;
  }
  const pathname = new URL(req.url ?? "/", "http://x").pathname;
  let body = "";
  let overflow = false;
  req.on("data", (piece) => {
    if (overflow) return;
    body += piece;
    if (body.length > BODY_MAX) overflow = true;
  });
  req.on("end", () => {
    if (overflow) {
      res
        .writeHead(413, { "Content-Type": "application/json" })
        .end(JSON.stringify({ error: "Request too large." }));
      return;
    }
    let parsed: Record<string, unknown> = {};
    if (body) {
      try {
        const value = JSON.parse(body);
        parsed = value && typeof value === "object" ? value : {};
      } catch {
        res
          .writeHead(400, { "Content-Type": "application/json" })
          .end(JSON.stringify({ error: "Malformed request." }));
        return;
      }
    }
    handle(req.method ?? "GET", pathname, parsed).then(
      (result) => {
        res
          .writeHead(result.status, { "Content-Type": "application/json" })
          .end(JSON.stringify(result.body));
      },
      (error: unknown) => {
        const message =
          error instanceof Error ? error.message : "The upload failed.";
        res
          .writeHead(500, { "Content-Type": "application/json" })
          .end(JSON.stringify({ error: message }));
      },
    );
  });
});

// Leftovers from a crashed run would otherwise pile up in the data folder.
await fs.rm(PARTS_DIR, { recursive: true, force: true });
await fs.mkdir(PARTS_DIR, { recursive: true });

server.listen(PORT, "127.0.0.1");
