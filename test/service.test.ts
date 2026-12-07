// Integration test for the service, since it is the piece that touches the
// disk: it writes files and unpacks zips. The page-side test stubs the service,
// so this one runs the real thing on a port of its own.
import { afterAll, beforeAll, expect, test } from "bun:test";
import http from "node:http";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { strToU8, zipSync } from "fflate";

const ROOT = path.resolve(import.meta.dir, "..");
const port = 4600 + Math.floor(Math.random() * 400);
const token = "service-test-token";

let project = "";
let dataDir = "";
let service: ReturnType<typeof Bun.spawn> | null = null;

// node:http, not fetch: the page test registers a DOM, and its fetch enforces
// CORS and preflights, which the loopback-only service has no business allowing.
const request = (
  route: string,
  body?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> =>
  new Promise((resolve, reject) => {
    const payload = body === undefined ? "" : JSON.stringify(body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: route,
        method: body === undefined ? "GET" : "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          ...(payload ? { "Content-Length": Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (piece) => {
          text += piece;
        });
        res.on("end", () => {
          let parsed: Record<string, unknown> = {};
          try {
            parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
          } catch {
            parsed = {};
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      },
    );
    req.on("error", reject);
    req.end(payload);
  });

const post = request;

type Finish = {
  dest: string;
  files: { path: string; size: number; absolute: string }[];
  notes?: string[];
  archives?: {
    path: string;
    size: number;
    count: number;
    contents: { path: string; size: number }[];
    truncated: boolean;
  }[];
};

const send = async (
  name: string,
  bytes: Uint8Array,
  dest = "",
  extractZips = true,
): Promise<Finish> => {
  const start = await post("/start", {
    directory: project,
    dest,
    files: [{ path: name, size: bytes.length }],
  });
  expect(start.status).toBe(200);
  const uploadId = String(start.body.uploadId);
  const chunk = await post("/chunk", {
    uploadId,
    index: 0,
    offset: 0,
    data: Buffer.from(bytes).toString("base64"),
  });
  expect(chunk.status).toBe(200);
  const finish = await post("/finish", { uploadId, extractZips });
  expect(finish.status).toBe(200);
  return finish.body as Finish;
};

const disk = (relative: string): Promise<string> =>
  readFile(path.join(project, relative), "utf8");

beforeAll(async () => {
  project = await mkdtemp(path.join(os.tmpdir(), "oc-upload-service-"));
  dataDir = await mkdtemp(path.join(os.tmpdir(), "oc-upload-data-"));
  service = Bun.spawn(["bun", path.join(ROOT, "service/main.ts")], {
    env: {
      ...process.env,
      OPENCHAMBER_SERVICE_PORT: String(port),
      OPENCHAMBER_SERVICE_TOKEN: token,
      OPENCHAMBER_SERVICE_DATA_DIR: dataDir,
    },
    stdout: "ignore",
    stderr: "inherit",
  });
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const health = await request("/health");
      if (health.status === 200) return;
    } catch {
      // Not listening yet.
    }
    await Bun.sleep(50);
  }
  throw new Error("The service did not start.");
});

afterAll(async () => {
  service?.kill();
  await rm(project, { recursive: true, force: true });
  await rm(dataDir, { recursive: true, force: true });
});

test("lists destination folders without including files", async () => {
  await mkdir(path.join(project, "uploads", "nested"), { recursive: true });
  await mkdir(path.join(project, "uploads", "Alpha"), { recursive: true });
  const result = await post("/browse", { directory: project, dest: "uploads" });
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({
    display: "uploads",
    folders: ["Alpha", "nested"],
    parent: await realpath(project),
    truncated: false,
  });
});

test("shows the files beside the folders so a folder can be recognised", async () => {
  await mkdir(path.join(project, "listing"), { recursive: true });
  await Bun.write(path.join(project, "listing", "package.json"), '{"a":1}');
  await Bun.write(path.join(project, "listing", "src.txt"), "hello");
  const result = await post("/browse", { directory: project, dest: "listing" });
  expect(result.status).toBe(200);
  expect(result.body.files).toEqual([
    { name: "package.json", size: 7 },
    { name: "src.txt", size: 5 },
  ]);
  expect(result.body.selectable).toBe(true);
  expect(result.body.reason).toBeNull();
});

test("refuses destinations outside the open project", async () => {
  const home = await post("/browse", {
    directory: project,
    dest: os.homedir(),
  });
  expect(home.status).toBe(400);
  expect(String(home.body.error)).toContain("inside the open project");
  expect(
    (await post("/resolve", { directory: project, dest: "/" })).status,
  ).toBe(400);
  expect(
    (
      await post("/mkdir", {
        directory: project,
        dest: os.homedir(),
        name: "unsafe",
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await post("/start", {
        directory: project,
        dest: os.homedir(),
        files: [{ path: "unsafe.txt", size: 1 }],
      })
    ).status,
  ).toBe(400);
});

test("does not follow a project symlink outside the project for upload or browsing", async () => {
  const outside = await mkdtemp(path.join(os.tmpdir(), "oc-upload-outside-"));
  try {
    await Bun.write(path.join(outside, "private.txt"), "private");
    await symlink(outside, path.join(project, "escape"));
    expect(
      (await post("/browse", { directory: project, dest: "escape" })).status,
    ).toBe(400);
    expect(
      (
        await post("/start", {
          directory: project,
          dest: "escape",
          files: [{ path: "unsafe.txt", size: 1 }],
        })
      ).status,
    ).toBe(400);
  } finally {
    await rm(outside, { recursive: true, force: true });
  }
});
test("says a file is a file instead of pretending the folder is empty", async () => {
  await Bun.write(path.join(project, "not-a-folder"), "x");
  const result = await post("/browse", {
    directory: project,
    dest: "not-a-folder",
  });
  expect(result.status).toBe(400);
  expect(String(result.body.error)).toContain("not a folder");
});

test("does not follow a nested symlink in an uploaded relative path", async () => {
  const outside = await mkdtemp(path.join(os.tmpdir(), "oc-upload-outside-"));
  try {
    await symlink(outside, path.join(project, "nested-escape"));
    const start = await post("/start", {
      directory: project,
      dest: "",
      files: [{ path: "nested-escape/unsafe.txt", size: 4 }],
    });
    expect(start.status).toBe(200);
    const uploadId = String(start.body.uploadId);
    expect(
      (
        await post("/chunk", {
          uploadId,
          index: 0,
          offset: 0,
          data: Buffer.from("data").toString("base64"),
        })
      ).status,
    ).toBe(200);
    expect((await post("/finish", { uploadId })).body.files).toEqual([]);
    expect(
      await stat(path.join(outside, "unsafe.txt")).catch(() => null),
    ).toBeNull();
  } finally {
    await rm(outside, { recursive: true, force: true });
  }
});

test("creates a folder in the picker and refuses a bad name", async () => {
  const created = await post("/mkdir", {
    directory: project,
    dest: "uploads",
    name: "Beta",
  });
  expect(created.status).toBe(200);
  expect(created.body).toMatchObject({ display: "uploads/Beta", name: "Beta" });
  expect(
    (await stat(path.join(project, "uploads", "Beta"))).isDirectory(),
  ).toBe(true);

  const again = await post("/mkdir", {
    directory: project,
    dest: "uploads",
    name: "Beta",
  });
  expect(again.status).toBe(409);
  expect(String(again.body.error)).toContain("already here");

  expect(
    (await post("/mkdir", { directory: project, dest: "uploads", name: "a/b" }))
      .status,
  ).toBe(400);
  expect(
    (await post("/mkdir", { directory: project, dest: "uploads", name: "   " }))
      .status,
  ).toBe(400);
  expect(
    (await post("/mkdir", { directory: project, dest: "uploads", name: ".." }))
      .status,
  ).toBe(400);
});

test("cancelling drops the job so it cannot be finished", async () => {
  const start = await post("/start", {
    directory: project,
    dest: "uploads",
    files: [{ path: "gone.bin", size: 4 }],
  });
  expect(start.status).toBe(200);
  const uploadId = String(start.body.uploadId);
  expect((await post("/cancel", { uploadId })).status).toBe(200);
  expect((await post("/finish", { uploadId })).status).toBe(404);
  expect(
    await stat(path.join(project, "uploads", "gone.bin")).catch(() => null),
  ).toBeNull();
});

test("resolves the project root as the default destination", async () => {
  const result = await post("/resolve", { directory: project, dest: "" });
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({
    absolute: await realpath(project),
    display: ".",
  });
});

test("browse accepts a folder that does not exist yet", async () => {
  const result = await post("/browse", {
    directory: project,
    dest: "fresh/deeper",
  });
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({
    display: "fresh/deeper",
    folders: [],
    parent: path.join(await realpath(project), "fresh"),
  });
});

test("unpacks a zip next to where the zip would go and keeps its single folder", async () => {
  const zip = zipSync({
    "src/a.ts": strToU8("a"),
    "src/b.ts": strToU8("b"),
    "src/deep/c.md": strToU8("c"),
    "src/.DS_Store": strToU8("junk"),
    "__MACOSX/._a": strToU8("junk"),
  });

  const done = await send("proj/package.zip", zip);
  expect(done.files.map((file) => file.path).sort()).toEqual([
    "proj/src/a.ts",
    "proj/src/b.ts",
    "proj/src/deep/c.md",
  ]);
  expect(done.archives).toEqual([
    {
      path: "proj/package.zip",
      size: zip.length,
      count: 3,
      contents: [
        { path: "proj/src/a.ts", size: 1 },
        { path: "proj/src/b.ts", size: 1 },
        { path: "proj/src/deep/c.md", size: 1 },
      ],
      truncated: false,
    },
  ]);
  expect(await disk("proj/src/a.ts")).toBe("a");
  expect(await disk("proj/src/deep/c.md")).toBe("c");

  const zipOnDisk = await stat(path.join(project, "proj/package.zip")).catch(
    () => null,
  );
  expect(zipOnDisk).toBeNull();
});

test("unpacks a ZIP with many small entries and writes every file", async () => {
  const archive = zipSync(
    Object.fromEntries(
      Array.from({ length: 2_000 }, (_, index) => [
        `src/file-${index}.txt`,
        strToU8(`content-${index}`),
      ]),
    ),
  );
  const started = await post("/start", {
    directory: project,
    dest: "",
    files: [{ path: "many-files.zip", size: archive.length }],
  });
  expect(started.status).toBe(200);
  const uploadId = String(started.body.uploadId);
  const chunkSize = 45_000;
  for (let offset = 0; offset < archive.length; offset += chunkSize) {
    const chunk = archive.subarray(offset, offset + chunkSize);
    const result = await post("/chunk", {
      uploadId,
      index: 0,
      offset,
      data: Buffer.from(chunk).toString("base64"),
    });
    expect(result.status).toBe(200);
  }
  const done = await post("/finish", { uploadId });
  expect(done.status).toBe(200);
  const files = done.body.files as { path: string }[];
  expect(files).toHaveLength(2_000);
  expect(done.body.archives).toMatchObject([
    { path: "many-files.zip", count: 2_000, truncated: true },
  ]);
  const archiveInfo = (
    done.body.archives as { contents: { path: string; size: number }[] }[]
  )[0];
  expect(archiveInfo?.contents).toHaveLength(20);
  expect(archiveInfo?.contents).toContainEqual({
    path: "src/file-0.txt",
    size: 9,
  });
  expect(await disk("src/file-1999.txt")).toBe("content-1999");
});

test("wraps a flat zip in a folder named after the zip", async () => {
  const zip = zipSync({ "readme.md": strToU8("r"), "app.js": strToU8("x") });
  const done = await send("bundle.zip", zip);
  expect(done.files.map((file) => file.path).sort()).toEqual([
    "bundle/app.js",
    "bundle/readme.md",
  ]);
  expect(await disk("bundle/readme.md")).toBe("r");
});

test("keeps ZIP bytes intact when extraction is disabled", async () => {
  const archive = zipSync({ "readme.md": strToU8("keep me zipped") });
  const done = await send("archive.zip", archive, "", false);
  expect(done.files.map((file) => file.path)).toEqual(["archive.zip"]);
  expect(await readFile(path.join(project, "archive.zip"))).toEqual(
    Buffer.from(archive),
  );
  expect(
    await stat(path.join(project, "readme.md")).catch(() => null),
  ).toBeNull();
});

test("never overwrites what is already there", async () => {
  const zip = zipSync({ "src/a.ts": strToU8("again") });
  const done = await send("proj/package.zip", zip);
  expect(done.files.map((file) => file.path)).toEqual(["proj/src/a-2.ts"]);
  expect(await disk("proj/src/a.ts")).toBe("a");
  expect(await disk("proj/src/a-2.ts")).toBe("again");
});

test("stores a zip that cannot be unpacked instead of failing", async () => {
  const done = await send("broken.zip", strToU8("not a zip"));
  expect(done.files.map((file) => file.path)).toEqual(["broken.zip"]);
  expect(await disk("broken.zip")).toBe("not a zip");
});

test("checks ZIP expanded size metadata before decompression", async () => {
  const zip = Buffer.from(zipSync({ "payload.bin": strToU8("small") }));
  const centralDirectory = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  expect(centralDirectory).toBeGreaterThanOrEqual(0);
  // Central-directory uncompressed-size field; leave the compressed payload
  // tiny, as in a decompression-bomb archive.
  zip.writeUInt32LE(1_500_000_001, centralDirectory + 24);
  const done = await send("oversized.zip", zip);
  expect(done.files.map((file) => file.path)).toEqual(["oversized.zip"]);
  expect(done.notes?.join(" ")).toContain("1.5 GB limit");
  expect(await readFile(path.join(project, "oversized.zip"))).toEqual(zip);
});

// The page keeps several chunks in flight, so they arrive out of order and each
// one says where it belongs rather than relying on the last append.
test("chunks land at their offsets, in whatever order they arrive", async () => {
  const start = await post("/start", {
    directory: project,
    dest: "",
    files: [{ path: "parallel.bin", size: 9 }],
  });
  expect(start.status).toBe(200);
  const uploadId = String(start.body.uploadId);
  const pieces: [string, number][] = [
    ["ghi", 6],
    ["abc", 0],
    ["def", 3],
  ];
  const answers = await Promise.all(
    pieces.map(([piece, offset]) =>
      post("/chunk", {
        uploadId,
        index: 0,
        offset,
        data: Buffer.from(piece).toString("base64"),
      }),
    ),
  );
  expect(answers.every((answer) => answer.status === 200)).toBe(true);
  const finish = await post("/finish", { uploadId });
  expect(finish.status).toBe(200);
  expect(await disk("parallel.bin")).toBe("abcdefghi");
});

test("refuses a chunk that runs past the declared size", async () => {
  const start = await post("/start", {
    directory: project,
    dest: "",
    files: [{ path: "short.bin", size: 4 }],
  });
  const uploadId = String(start.body.uploadId);
  const past = await post("/chunk", {
    uploadId,
    index: 0,
    offset: 2,
    data: Buffer.from("abcdef").toString("base64"),
  });
  expect(past.status).toBe(400);
  const noOffset = await post("/chunk", {
    uploadId,
    index: 0,
    data: Buffer.from("ab").toString("base64"),
  });
  expect(noOffset.status).toBe(400);
  await post("/cancel", { uploadId });
});
