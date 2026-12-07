// Shared uploader: a drop zone, file and folder pickers, a tree of what is
// about to be uploaded, and the chunked transfer to the service. Zips travel as
// they are; the service unpacks them.
import {
  mountBanner,
  mountButton,
  mountProgress,
  mountTextField,
} from "@openchamber/sdk/ui";

const RAW_CHUNK = 45_000; // base64 grows it to 60 000, under the 64 000 body limit
// Each request through the host costs a fixed few hundred milliseconds, so a
// file travels as several chunks at once: 45 KB one at a time ran at about
// 100 KB/s. Past this the host spends longer per message once more of them
// carry a 60 000 character body: a 40 MB file took 42-65 s with 8 in flight
// against 84 s with 16, so the queue, not the disk, is what a bigger number
// would fight.
const PARALLEL_CHUNKS = 8;
const MAX_FILES = 5000;
const RENDER_MAX = 400;
// Older builds stored an absolute default under `dest`/`dest-v2`; a new key
// keeps those stale values out of the session-relative default.
const DEST_KEY = "dest-v3";
const RECENT_KEY = "recent-v1";
const EXTRACT_ZIPS_KEY = "extract-zips-v1";
const RECENT_MAX = 100;
const SKIP = new Set([".DS_Store", "Thumbs.db", "desktop.ini", ".localized"]);
const OPEN_ALL = 30;

export type UploadedFile = { path: string; size: number; absolute?: string };
// `notes` carries a limit the service hit and had to work around, in the words
// the page should show. Absent on the happy path.
export type ExtractedArchive = {
  path: string;
  size: number;
  count: number;
  contents: { path: string; size: number }[];
  truncated: boolean;
};
export type UploadResult = {
  dest: string;
  absolute?: string;
  files: UploadedFile[];
  notes?: string[];
  archives?: ExtractedArchive[];
};
type RecentUpload = {
  path: string;
  size: number;
  uploadedAt: number;
  extractedCount?: number;
  contents?: { path: string; size: number }[];
  truncated?: boolean;
};

type Picked = { file: File; rel: string; include: boolean };
type DirNode = {
  name: string;
  path: string;
  kind: "dir";
  size: number;
  count: number;
  children: Node[];
};
type FileNode = {
  name: string;
  path: string;
  kind: "file";
  size: number;
  entry: Picked;
};
type Node = DirNode | FileNode;

type BrowseResult = {
  absolute: string;
  display: string;
  parent: string | null;
  selectable: boolean;
  reason: string | null;
  project: string;
  folders: string[];
  files: { name: string; size: number }[];
  // Totals before the slice, so the picker can say `200 of 431` rather than
  // that something did not fit.
  folderTotal?: number;
  fileTotal?: number;
  truncated: boolean;
};

type Resolved = {
  absolute: string;
  display: string;
};

export const humanSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
};

const humanRate = (bytesPerSecond: number): string =>
  `${humanSize(bytesPerSecond)}/s`;

const timeLeft = (seconds: number): string => {
  const rounded = Math.max(1, Math.ceil(seconds));
  if (rounded < 60) return `${rounded}s left`;
  const minutes = Math.floor(rounded / 60);
  const remainder = rounded % 60;
  return remainder ? `${minutes}m ${remainder}s left` : `${minutes}m left`;
};

const makeIcon = (pathData: string, className: string): SVGSVGElement => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("ui-icon", className);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", pathData);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.7");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
};

const baseName = (rel: string): string => rel.split("/").pop() ?? rel;
const skipped = (rel: string): boolean => {
  const name = baseName(rel);
  return SKIP.has(name) || name.startsWith("._");
};

// Relative paths work in the current project and another project.
const portable = (value: string): boolean =>
  !value.startsWith("~/") && !value.startsWith("/");

const readEntriesAll = (
  reader: FileSystemDirectoryReader,
): Promise<FileSystemEntry[]> =>
  new Promise((resolve, reject) => {
    const found: FileSystemEntry[] = [];
    const step = (): void => {
      reader.readEntries((batch) => {
        if (batch.length === 0) {
          resolve(found);
          return;
        }
        found.push(...batch);
        step();
      }, reject);
    };
    step();
  });

const walkEntry = async (
  entry: FileSystemEntry,
  prefix: string,
  out: Picked[],
): Promise<void> => {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => {
      (entry as FileSystemFileEntry).file(resolve, reject);
    });
    out.push({ file, rel: `${prefix}${file.name}`, include: true });
    return;
  }
  if (!entry.isDirectory) return;
  const children = await readEntriesAll(
    (entry as FileSystemDirectoryEntry).createReader(),
  );
  const next = `${prefix}${entry.name}/`;
  for (const child of children) await walkEntry(child, next, out);
};

const fromDataTransfer = async (
  entries: FileSystemEntry[],
  files: File[],
): Promise<Picked[]> => {
  const out: Picked[] = [];
  if (entries.length > 0) {
    try {
      for (const entry of entries) await walkEntry(entry, "", out);
      if (out.length > 0) return out;
    } catch {
      // A walk can stop halfway: Chrome refuses some large drops from the entry
      // API, and a phone's picker hands over no entries at all. The flat file
      // list is still there and still uploadable, so land that rather than lose
      // the drop to one unreadable entry.
    }
    out.length = 0;
  }
  return files.map((file) => ({ file, rel: file.name, include: true }));
};

// Bytes travel in the chunk body as base64, so they are read as an ArrayBuffer
// and encoded here. `FileReader.readAsDataURL` is not a way to get them: Chrome
// and mobile Safari refuse it past a few megabytes ("the resulting Data URL has
// exceeded the URL length limitations for Data URLs"), and a File slice taken
// from a drop is refused the same way, which is what made dragging a folder in
// on a phone fail with an EncodingError.
const BASE64_BLOCK = 8192; // btoa takes a string, so the spread stays under the argument limit

export const toBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += BASE64_BLOCK) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, offset + BASE64_BLOCK),
    );
  }
  return btoa(binary);
};

// `Blob.arrayBuffer` is Safari 14+ / every current Firefox and Chrome; the
// FileReader path stays for a WebView that predates it.
const readArrayBuffer = (blob: Blob): Promise<ArrayBuffer> => {
  if (typeof blob.arrayBuffer === "function") return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () =>
      reject(reader.error ?? new Error("Could not read that file."));
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.readAsArrayBuffer(blob);
  });
};

export const readBase64 = async (blob: Blob): Promise<string> =>
  toBase64(new Uint8Array(await readArrayBuffer(blob)));

const buildTree = (entries: Picked[]): DirNode => {
  const root: DirNode = {
    name: "",
    path: "",
    kind: "dir",
    size: 0,
    count: 0,
    children: [],
  };
  const dirs = new Map<string, DirNode>([["", root]]);

  for (const entry of entries) {
    const segments = entry.rel.split("/").filter(Boolean);
    const name = segments.pop() ?? entry.rel;
    let dirPath = "";
    for (const segment of segments) {
      const next = dirPath ? `${dirPath}/${segment}` : segment;
      let dir = dirs.get(next);
      if (!dir) {
        dir = {
          name: segment,
          path: next,
          kind: "dir",
          size: 0,
          count: 0,
          children: [],
        };
        dirs.set(next, dir);
        (dirs.get(dirPath) ?? root).children.push(dir);
      }
      dirPath = next;
    }
    (dirs.get(dirPath) ?? root).children.push({
      name,
      path: entry.rel,
      kind: "file",
      size: entry.file.size,
      entry,
    });
  }

  const finalize = (dir: DirNode): void => {
    dir.children.sort((a, b) =>
      a.kind === b.kind
        ? a.name.localeCompare(b.name)
        : a.kind === "dir"
          ? -1
          : 1,
    );
    for (const child of dir.children) {
      if (child.kind === "dir") finalize(child);
      dir.size += child.size;
      dir.count += child.kind === "dir" ? child.count : 1;
    }
  };
  finalize(root);
  return root;
};

const walkFiles = (node: Node, visit: (file: FileNode) => void): void => {
  if (node.kind === "file") {
    visit(node);
    return;
  }
  for (const child of node.children) walkFiles(child, visit);
};

const includeState = (node: Node): "all" | "none" | "some" => {
  let total = 0;
  let included = 0;
  walkFiles(node, (file) => {
    total += 1;
    if (file.entry.include) included += 1;
  });
  if (included === 0) return "none";
  return included === total ? "all" : "some";
};

const setIncluded = (node: Node, include: boolean): void => {
  walkFiles(node, (file) => {
    file.entry.include = include;
  });
};

export type UploaderProps = {
  host: import("@openchamber/sdk").HostClient;
  root: HTMLElement;
  directory: string;
  onUploaded: (result: UploadResult) => void | Promise<void>;
};

export const mountUploader = (props: UploaderProps): void => {
  const { host, root, directory, onUploaded } = props;
  let picked: Picked[] = [];
  let destination = "";
  let extractZips = true;
  let extractPreferenceChanged = false;
  let busy = false;
  let cancelled = false;
  let uploadId: string | null = null;
  const expanded = new Set<string>();
  let recentUploads: RecentUpload[] = [];

  const noticeRoot = document.createElement("div");
  const zone = document.createElement("div");
  zone.className = "zone";
  const zoneTitle = document.createElement("span");
  zoneTitle.className = "zone-title";
  zoneTitle.textContent = "Drop files or folders";
  const zoneIcon = makeIcon(
    "M12 16V4m0 0L7 9m5-5 5 5M5 15v4h14v-4",
    "zone-icon",
  );
  const zoneHint = document.createElement("span");
  zoneHint.className = "zone-hint";
  zoneHint.textContent = "Choose whether to extract ZIPs below";
  // The caps, where they are decided from: a file has no size limit, and a
  // batch holds MAX_FILES. Both numbers are the constants the upload runs on,
  // so the line cannot drift from the check that enforces it.
  const zoneLimits = document.createElement("span");
  zoneLimits.className = "zone-hint zone-limits";
  zoneLimits.textContent = `Up to ${MAX_FILES.toLocaleString("en-US")} files · no size limit per file`;
  zone.append(zoneIcon, zoneTitle, zoneHint, zoneLimits);

  const zipOption = document.createElement("label");
  zipOption.className = "zip-option";
  const zipToggle = document.createElement("input");
  zipToggle.type = "checkbox";
  zipToggle.role = "switch";
  zipToggle.checked = extractZips;
  zipToggle.setAttribute("aria-label", "Extract ZIP archives after upload");
  const zipCopy = document.createElement("span");
  zipCopy.className = "zip-option-copy";
  const zipTitle = document.createElement("span");
  zipTitle.className = "zip-option-title";
  zipTitle.textContent = "Extract ZIP archives";
  const zipDescription = document.createElement("span");
  zipDescription.className = "zip-option-description";
  zipDescription.textContent =
    "Turn off to upload ZIP files without unpacking them.";
  zipCopy.append(zipTitle, zipDescription);
  zipOption.append(zipToggle, zipCopy);
  zipToggle.addEventListener("change", () => {
    extractZips = zipToggle.checked;
    extractPreferenceChanged = true;
    void host.storage
      .set(EXTRACT_ZIPS_KEY, extractZips)
      .then(() =>
        toast(
          "info",
          extractZips
            ? "ZIP extraction enabled."
            : "ZIP files will be uploaded without extraction.",
        ),
      )
      .catch(() =>
        toast("error", "Could not save the ZIP extraction preference."),
      );
  });
  void host.storage
    .get(EXTRACT_ZIPS_KEY)
    .then((value) => {
      if (extractPreferenceChanged || typeof value !== "boolean") return;
      extractZips = value;
      zipToggle.checked = value;
    })
    .catch(() => undefined);

  const actions = document.createElement("div");
  actions.className = "actions";
  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.multiple = true;
  fileInput.style.display = "none";
  const folderInput = document.createElement("input");
  folderInput.type = "file";
  folderInput.multiple = true;
  folderInput.setAttribute("webkitdirectory", "");
  folderInput.setAttribute("directory", "");
  folderInput.style.display = "none";

  let banner: ReturnType<typeof mountBanner> | null = null;
  const clearNotice = (): void => {
    if (banner) {
      banner.dispose();
      banner = null;
    }
    noticeRoot.replaceChildren();
  };
  const showNotice = (
    tone: "info" | "success" | "warning" | "error",
    title: string,
    body: string | null,
  ): void => {
    clearNotice();
    banner = mountBanner(
      noticeRoot,
      body ? { tone, title, body } : { tone, title },
    );
  };
  const toast = (
    kind: "info" | "success" | "error",
    message: string,
  ): Promise<void> => host.toast({ kind, message, persistent: false });

  const selected = (): Picked[] => picked.filter((entry) => entry.include);
  const expandFor = (): void => {
    expanded.clear();
    const rootNode = buildTree(picked);
    const visit = (dir: DirNode, depth: number): void => {
      for (const child of dir.children) {
        if (child.kind !== "dir") continue;
        if (picked.length <= OPEN_ALL || depth === 0) expanded.add(child.path);
        visit(child, depth + 1);
      }
    };
    visit(rootNode, 0);
  };

  const addPicked = (incoming: Picked[]): void => {
    const known = new Set(picked.map((entry) => entry.rel));
    let added = 0;
    for (const entry of incoming) {
      if (skipped(entry.rel) || known.has(entry.rel)) continue;
      known.add(entry.rel);
      picked.push(entry);
      added += 1;
    }
    if (added > 0) expandFor();
    clearNotice();
    paint();
  };

  const openFiles = mountButton(actions, {
    label: "Choose files",
    onClick: () => {
      if (busy) return;
      fileInput.click();
    },
  });
  const openFolder = mountButton(actions, {
    label: "Choose folder",
    variant: "outline",
    onClick: () => {
      if (busy) return;
      folderInput.click();
    },
  });

  zone.tabIndex = 0;
  zone.setAttribute("role", "button");
  zone.setAttribute("aria-label", "Choose files to upload");
  zone.addEventListener("click", () => {
    if (!busy) fileInput.click();
  });
  zone.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    if (!busy) fileInput.click();
  });

  fileInput.addEventListener("change", () => {
    const files = Array.from(fileInput.files ?? []).map((file) => ({
      file,
      rel: file.name,
      include: true,
    }));
    fileInput.value = "";
    addPicked(files);
  });
  folderInput.addEventListener("change", () => {
    const files = Array.from(folderInput.files ?? []).map((file) => ({
      file,
      rel: file.webkitRelativePath || file.name,
      include: true,
    }));
    folderInput.value = "";
    addPicked(files);
  });

  let dragDepth = 0;
  root.addEventListener("dragenter", (event) => {
    event.preventDefault();
    dragDepth += 1;
    zone.classList.add("dragging");
  });
  root.addEventListener("dragover", (event) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  });
  root.addEventListener("dragleave", (event) => {
    event.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) zone.classList.remove("dragging");
  });
  root.addEventListener("drop", (event) => {
    event.preventDefault();
    dragDepth = 0;
    zone.classList.remove("dragging");
    const transfer = event.dataTransfer;
    if (busy || !transfer) return;
    // A DataTransfer goes inert the moment this handler returns, so whatever the
    // drop carries is taken now and the reading happens after. Entries keep the
    // folder shape; the plain file list is the fallback when the walk refuses,
    // which is the case that used to lose the whole drop.
    const files = Array.from(transfer.files ?? []);
    const entries = (transfer.items ? Array.from(transfer.items) : [])
      .map((item) =>
        typeof item.webkitGetAsEntry === "function"
          ? item.webkitGetAsEntry()
          : null,
      )
      .filter((entry): entry is FileSystemEntry => Boolean(entry));
    void (async () => {
      try {
        const incoming = await fromDataTransfer(entries, files);
        if (incoming.length === 0) {
          showNotice(
            "info",
            "No files found in that drop.",
            "Choose files or drop a folder that contains files.",
          );
          return;
        }
        addPicked(incoming);
      } catch (error) {
        showNotice(
          "error",
          "Could not read what you dropped.",
          error instanceof Error ? error.message : String(error),
        );
      }
    })();
  });

  document.addEventListener("dragover", (event) => event.preventDefault());
  document.addEventListener("drop", (event) => event.preventDefault());

  const destRow = document.createElement("div");
  destRow.className = "dest-row";
  const destWrap = document.createElement("div");
  destWrap.className = "dest-field";
  const browseWrap = document.createElement("div");
  browseWrap.className = "browse-toggle";

  let destError: string | null = null;
  let resolveTimer: number | null = null;
  let resolveToken = 0;

  const destField = mountTextField(destWrap, {
    value: destination,
    label: "Save to",
    placeholder: "Project root (default)",
    mono: true,
    helper: `Project root · ${directory}`,
    onChange: (value) => {
      destination = value;
      destField.update({ value });
      scheduleResolved();
    },
  });

  destRow.append(destWrap, browseWrap);

  // The picker. Built once and repainted in place: rebuilding it on every step
  // would throw away the caret in the new-folder field and any scroll position.
  const browseList = document.createElement("div");
  browseList.className = "browse";
  browseList.hidden = true;
  browseList.setAttribute("aria-label", "Destination folders");

  const browseHead = document.createElement("div");
  browseHead.className = "browse-head";
  const browsePath = document.createElement("span");
  browsePath.className = "browse-path";
  const browseUp = document.createElement("button");
  browseUp.type = "button";
  browseUp.className = "browse-up";
  browseUp.setAttribute("aria-label", "Go to parent folder");
  browseUp.title = "Go up one folder";
  browseUp.append(
    makeIcon("m15 18-6-6 6-6", "browse-control-icon"),
    document.createTextNode("Parent"),
  );
  browseHead.append(browseUp, browsePath);

  const browseShortcuts = document.createElement("div");
  browseShortcuts.className = "browse-shortcuts";
  const jumpProject = document.createElement("button");
  jumpProject.type = "button";
  jumpProject.className = "browse-chip";
  jumpProject.append(
    makeIcon(
      "M3 10.5 12 3l9 7.5M5.5 9v11h13V9M9 20v-6h6v6",
      "browse-control-icon",
    ),
    document.createTextNode("Project root"),
  );
  jumpProject.title = "Go to the project folder";
  jumpProject.setAttribute("aria-label", "Go to project root");
  const newFolderToggle = document.createElement("button");
  newFolderToggle.type = "button";
  newFolderToggle.className = "browse-chip";
  newFolderToggle.append(
    makeIcon("M12 5v14m-7-7h14", "browse-control-icon"),
    document.createTextNode("New folder"),
  );
  browseShortcuts.append(jumpProject, newFolderToggle);

  const newFolderForm = document.createElement("form");
  newFolderForm.className = "browse-newfolder";
  newFolderForm.hidden = true;
  const newFolderInput = document.createElement("input");
  newFolderInput.type = "text";
  newFolderInput.className = "browse-input";
  newFolderInput.placeholder = "Folder name";
  newFolderInput.setAttribute("aria-label", "Name for the new folder");
  const newFolderCreate = document.createElement("button");
  newFolderCreate.type = "submit";
  newFolderCreate.className = "browse-create";
  const newFolderCreateLabel = document.createTextNode("Create folder");
  newFolderCreate.append(
    makeIcon("M12 5v14m-7-7h14", "browse-control-icon"),
    newFolderCreateLabel,
  );
  newFolderForm.append(newFolderInput, newFolderCreate);

  const browseListBox = document.createElement("ul");
  browseListBox.className = "browse-list";
  const browseStatus = document.createElement("p");
  browseStatus.className = "browse-status";
  browseStatus.hidden = true;
  browseStatus.setAttribute("role", "status");

  const browseFoot = document.createElement("div");
  browseFoot.className = "browse-foot";
  const browseUse = document.createElement("button");
  browseUse.type = "button";
  browseUse.className = "browse-use";
  browseUse.append(
    makeIcon(
      "M3.5 6.5h6l2 2h9v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z",
      "browse-control-icon",
    ),
    document.createTextNode("Use this folder"),
  );
  browseFoot.append(browseUse);

  browseList.append(
    browseHead,
    browseShortcuts,
    newFolderForm,
    browseListBox,
    browseStatus,
    browseFoot,
  );

  let browseOpen = false;
  let browseBusy = false;
  // What the field held when the picker opened. Browse is a toggle only while
  // the text is still that: type a different path and Browse should go there,
  // not shut the panel the user just opened.
  let browseOpenedWith: string | null = null;
  let browse: BrowseResult | null = null;
  let browseError: string | null = null;
  let newFolderOpen = false;
  let newFolderError: string | null = null;
  let creatingFolder = false;

  const renderBrowse = (): void => {
    browseList.hidden = !browseOpen;
    if (!browseOpen) return;

    const result = browse;
    browsePath.textContent = result
      ? result.display === "."
        ? "Project root"
        : result.display
      : destination.trim() || "Project root";
    browsePath.title = result ? result.absolute : browsePath.textContent;
    browseUp.disabled = browseBusy || !result?.parent;
    jumpProject.hidden = !result || result.project === result.absolute;
    newFolderToggle.disabled = browseBusy || creatingFolder || !result;
    newFolderForm.hidden = !newFolderOpen;
    newFolderInput.disabled = creatingFolder;
    newFolderCreate.disabled = creatingFolder;
    newFolderCreateLabel.textContent = creatingFolder
      ? "Creating…"
      : "Create folder";
    browseUse.disabled = browseBusy || !result?.selectable;
    browseUse.title = result?.reason ?? "Save to this folder";

    browseListBox.replaceChildren();
    if (result) {
      for (const folder of result.folders) {
        const item = document.createElement("li");
        const open = document.createElement("button");
        open.type = "button";
        open.className = "browse-folder";
        open.append(
          makeIcon(
            "M3.5 6.5h6l2 2h9v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z",
            "browse-folder-icon",
          ),
          document.createTextNode(folder),
        );
        open.title = `Open ${folder}`;
        open.addEventListener(
          "click",
          () => void browseFolders(`${result.absolute}/${folder}`),
        );
        item.append(open);
        browseListBox.append(item);
      }
      if (result.folders.length === 0) {
        const empty = document.createElement("li");
        empty.className = "browse-note";
        empty.textContent =
          "No folders here. You can still choose this folder as the upload destination.";
        browseListBox.append(empty);
      }
      if (result.truncated) {
        const more = document.createElement("li");
        more.className = "browse-note";
        const folderTotal = result.folderTotal ?? result.folders.length;
        more.textContent = `Showing ${result.folders.length} of ${folderTotal} folders. You can type the path to reach the rest.`;
        browseListBox.append(more);
      }
    }

    const status =
      newFolderError ??
      browseError ??
      (browseBusy ? "Reading folders…" : null) ??
      result?.reason ??
      null;
    browseStatus.textContent = status ?? "";
    browseStatus.hidden = status === null;
    browseStatus.classList.toggle(
      "browse-error",
      Boolean(newFolderError ?? browseError),
    );
  };

  const browseFolders = async (dest: string): Promise<void> => {
    if (browseBusy) return;
    browseBusy = true;
    browseOpen = true;
    browseError = null;
    newFolderError = null;
    browseButton.update({ disabled: true });
    renderBrowse();
    try {
      browse = await service<BrowseResult>("/browse", { directory, dest });
    } catch (error) {
      // Keep the panel where it was: a rejected path is something to step back
      // out of, and closing the picker left nothing to step back with.
      browseError = error instanceof Error ? error.message : String(error);
    } finally {
      browseBusy = false;
      browseButton.update({ disabled: busy });
      renderBrowse();
    }
  };

  browseUp.addEventListener("click", () => {
    const parent = browse?.parent;
    if (parent) void browseFolders(parent);
  });
  jumpProject.addEventListener("click", () => {
    const project = browse?.project;
    if (project) void browseFolders(project);
  });
  newFolderToggle.addEventListener("click", () => {
    newFolderOpen = !newFolderOpen;
    newFolderError = null;
    renderBrowse();
    if (newFolderOpen) newFolderInput.focus();
  });

  const createFolder = async (): Promise<void> => {
    const name = newFolderInput.value.trim();
    const parent = browse?.absolute;
    if (!parent || creatingFolder) return;
    if (name === "") {
      newFolderError = "Type a folder name.";
      renderBrowse();
      newFolderInput.focus();
      return;
    }
    creatingFolder = true;
    newFolderError = null;
    renderBrowse();
    try {
      const created = await service<{
        absolute: string;
        display: string;
        name: string;
      }>("/mkdir", {
        directory,
        dest: parent,
        name,
      });
      newFolderInput.value = "";
      newFolderOpen = false;
      creatingFolder = false;
      await browseFolders(created.absolute);
    } catch (error) {
      newFolderError = error instanceof Error ? error.message : String(error);
    } finally {
      creatingFolder = false;
      renderBrowse();
    }
  };
  newFolderForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void createFolder();
  });

  browseUse.addEventListener("click", () => {
    if (!browse?.selectable) return;
    destination = browse.display === "." ? "" : browse.display;
    destField.update({ value: destination });
    browseOpen = false;
    newFolderOpen = false;
    browseOpenedWith = null;
    renderBrowse();
    void resolveDestination();
  });

  const browseButton = mountButton(browseWrap, {
    label: "Browse folders",
    variant: "outline",
    onClick: () => {
      if (busy || browseBusy) return;
      const typed = destination.trim();
      if (browseOpen && typed === browseOpenedWith) {
        browseOpen = false;
        newFolderOpen = false;
        browseOpenedWith = null;
        renderBrowse();
        return;
      }
      browseOpenedWith = typed;
      void browseFolders(typed);
    },
  });
  browseWrap
    .querySelector("button")
    ?.prepend(
      makeIcon(
        "M3.5 6.5h6l2 2h9v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z",
        "browse-control-icon",
      ),
    );

  root.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (newFolderOpen) {
      newFolderOpen = false;
      renderBrowse();
      return;
    }
    if (browseOpen) {
      browseOpen = false;
      browseOpenedWith = null;
      renderBrowse();
    }
  });

  const treeRoot = document.createElement("div");
  treeRoot.className = "tree";
  treeRoot.setAttribute("role", "group");
  treeRoot.setAttribute("aria-label", "Files selected for upload");
  const selectionBar = document.createElement("div");
  selectionBar.className = "selection-bar";
  selectionBar.hidden = true;
  const selectionSummary = document.createElement("span");
  selectionSummary.className = "selection-summary";
  selectionSummary.setAttribute("role", "status");
  selectionSummary.setAttribute("aria-live", "polite");
  const selectionActions = document.createElement("div");
  selectionActions.className = "selection-actions";
  const selectAllButton = mountButton(selectionActions, {
    label: "Select all",
    variant: "ghost",
    size: "sm",
    onClick: () => {
      if (busy) return;
      for (const entry of picked) entry.include = true;
      paint();
    },
  });
  const clearSelectionButton = mountButton(selectionActions, {
    label: "Clear",
    variant: "ghost",
    size: "sm",
    onClick: () => {
      if (busy) return;
      picked = [];
      expanded.clear();
      paint();
    },
  });
  selectionBar.append(selectionSummary, selectionActions);
  const progressWrap = document.createElement("div");
  progressWrap.className = "progress";
  let progress: ReturnType<typeof mountProgress> | null = null;

  const submitWrap = document.createElement("div");
  submitWrap.className = "submit";
  const submitActions = document.createElement("div");
  submitActions.className = "submit-actions";
  const cancelWrap = document.createElement("div");
  cancelWrap.className = "cancel-upload";
  cancelWrap.hidden = true;
  const recentSection = document.createElement("section");
  recentSection.className = "recent";
  recentSection.hidden = true;
  recentSection.setAttribute("aria-label", "Recent uploads");
  const recentTitle = document.createElement("h2");
  recentTitle.textContent = "Recent uploads";
  const recentList = document.createElement("ul");
  recentList.className = "recent-list";
  recentSection.append(recentTitle, recentList);

  const renderRecentUploads = (): void => {
    recentSection.hidden = recentUploads.length === 0;
    recentList.replaceChildren();
    for (const upload of recentUploads) {
      const item = document.createElement("li");
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "recent-path";
      copy.textContent = upload.path;
      copy.title = "Copy uploaded file path";
      copy.setAttribute("aria-label", `Copy uploaded file path ${upload.path}`);
      copy.addEventListener("click", () => {
        void host
          .writeClipboard(upload.path)
          .then(() => toast("success", "Path copied."))
          .catch(() => toast("error", "Could not copy the path."));
      });
      const meta = document.createElement("span");
      meta.className = "recent-meta";
      meta.textContent = `${humanSize(upload.size)} · ${new Date(upload.uploadedAt).toLocaleDateString()}`;
      item.append(copy, meta);
      if (upload.extractedCount !== undefined) {
        const summary = document.createElement("span");
        summary.className = "recent-meta";
        summary.textContent = `Extracted · ${upload.extractedCount.toLocaleString("en-US")} ${upload.extractedCount === 1 ? "file" : "files"}`;
        item.append(summary);
        if (upload.contents?.length) {
          const details = document.createElement("details");
          details.className = "recent-contents";
          const summaryLabel = document.createElement("summary");
          summaryLabel.textContent = `Show ${upload.contents.length} ${upload.truncated ? "of " + upload.extractedCount.toLocaleString("en-US") + " " : ""}${upload.contents.length === 1 ? "file" : "files"}`;
          const contents = document.createElement("ul");
          for (const file of upload.contents) {
            const row = document.createElement("li");
            row.textContent = `${file.path} · ${humanSize(file.size)}`;
            contents.append(row);
          }
          details.append(summaryLabel, contents);
          item.append(details);
        }
      }
      recentList.append(item);
    }
  };

  const historyKey = `${RECENT_KEY}:${directory}`;
  const recentReady = (async (): Promise<void> => {
    try {
      const value = await host.storage.get(historyKey);
      if (Array.isArray(value)) {
        recentUploads = value
          .filter(
            (entry) =>
              Boolean(entry) &&
              typeof entry === "object" &&
              !Array.isArray(entry),
          )
          .map((raw) => {
            const entry = raw as unknown as Record<string, unknown>;
            return {
              path: typeof entry.path === "string" ? entry.path : "",
              size:
                typeof entry.size === "number" && Number.isFinite(entry.size)
                  ? entry.size
                  : 0,
              uploadedAt:
                typeof entry.uploadedAt === "number" &&
                Number.isFinite(entry.uploadedAt)
                  ? entry.uploadedAt
                  : 0,
              ...(typeof entry.extractedCount === "number" &&
              Number.isFinite(entry.extractedCount)
                ? { extractedCount: entry.extractedCount }
                : {}),
              ...(Array.isArray(entry.contents)
                ? {
                    contents: entry.contents
                      .filter(
                        (file): file is { path: string; size: number } =>
                          Boolean(file) &&
                          typeof file === "object" &&
                          typeof (file as { path?: unknown }).path ===
                            "string" &&
                          typeof (file as { size?: unknown }).size === "number",
                      )
                      .slice(0, 20),
                  }
                : {}),
              ...(entry.truncated === true ? { truncated: true } : {}),
            };
          })
          .filter((entry) => entry.path !== "")
          .slice(0, RECENT_MAX);
      }
    } catch {
      // History is best-effort; uploads still work when extension storage is unavailable.
    }
    renderRecentUploads();
  })();

  const uploadLabel = (): string => {
    if (busy) return "Uploading…";
    const list = selected();
    if (list.length === 0) return "Upload";
    const total = list.reduce((sum, entry) => sum + entry.file.size, 0);
    return `Upload ${list.length} ${list.length === 1 ? "file" : "files"} · ${humanSize(total)}`;
  };

  const nodeRow = (node: Node, depth: number): HTMLElement => {
    const row = document.createElement("div");
    row.className = "node";
    row.style.paddingLeft = `${depth * 14}px`;

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "node-toggle";
    if (node.kind === "dir") {
      const open = expanded.has(node.path);
      toggle.setAttribute("aria-expanded", String(open));
      toggle.setAttribute(
        "aria-label",
        `${open ? "Collapse" : "Expand"} ${node.name}`,
      );
      toggle.textContent = "▸";
      toggle.disabled = busy;
      toggle.addEventListener("click", (event) => {
        event.stopPropagation();
        if (open) expanded.delete(node.path);
        else expanded.add(node.path);
        paint();
      });
    } else {
      toggle.setAttribute("aria-hidden", "true");
    }

    const check = document.createElement("input");
    check.type = "checkbox";
    check.className = "node-check";
    const state = includeState(node);
    check.checked = state === "all";
    check.indeterminate = state === "some";
    check.disabled = busy;
    check.setAttribute("aria-label", `Include ${node.name}`);
    check.addEventListener("change", () => {
      setIncluded(node, check.checked);
      paint();
    });

    const name = document.createElement("span");
    name.className = "node-name";
    name.dataset.dir = node.kind === "dir" ? "true" : "false";
    name.textContent = node.name;
    name.title = node.path;
    const itemIcon = makeIcon(
      node.kind === "dir"
        ? "M3.5 6.5h6l2 2h9v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"
        : "M6 3.5h8l4 4v13h-12zM14 3.5v4h4",
      "item-icon",
    );

    const meta = document.createElement("span");
    meta.className = "node-meta";
    meta.textContent =
      node.kind === "dir"
        ? `${node.count} · ${humanSize(node.size)}`
        : humanSize(node.size);

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "node-remove";
    remove.textContent = "Remove";
    remove.disabled = busy;
    remove.setAttribute("aria-label", `Remove ${node.name}`);
    remove.title = "Remove";
    remove.addEventListener("click", (event) => {
      event.stopPropagation();
      const prefix = node.kind === "dir" ? `${node.path}/` : null;
      picked = picked.filter(
        (entry) =>
          entry !== (node.kind === "file" ? node.entry : null) &&
          !(prefix && entry.rel.startsWith(prefix)),
      );
      paint();
    });

    row.append(toggle, check, itemIcon, name, meta, remove);
    return row;
  };

  const countVisible = (nodes: Node[]): number => {
    let total = 0;
    for (const node of nodes) {
      total += 1;
      if (node.kind === "dir" && expanded.has(node.path))
        total += countVisible(node.children);
    }
    return total;
  };

  const paintTree = (): void => {
    treeRoot.replaceChildren();
    treeRoot.hidden = picked.length === 0;
    selectionBar.hidden = picked.length === 0;
    const included = selected();
    const totalSize = included.reduce((sum, entry) => sum + entry.file.size, 0);
    selectionSummary.textContent = `${included.length.toLocaleString("en-US")} of ${picked.length.toLocaleString("en-US")} selected · ${humanSize(totalSize)}`;
    selectAllButton.update({
      disabled: busy || included.length === picked.length,
    });
    clearSelectionButton.update({ disabled: busy });
    if (picked.length === 0) return;

    const rootNode = buildTree(picked);
    let rendered = 0;
    let hidden = 0;

    const render = (nodes: Node[], depth: number): void => {
      for (const node of nodes) {
        if (rendered >= RENDER_MAX) {
          hidden += countVisible([node]);
          continue;
        }
        rendered += 1;
        treeRoot.append(nodeRow(node, depth));
        if (node.kind === "dir" && expanded.has(node.path))
          render(node.children, depth + 1);
      }
    };
    render(rootNode.children, 0);

    if (hidden > 0) {
      const more = document.createElement("div");
      more.className = "node-more";
      // The cap is on drawing, not on sending: say so, and say the number, or
      // the row reads as files going missing from the upload.
      more.textContent = `… ${hidden} more not drawn — the tree stops at ${RENDER_MAX} entries; ticked files still upload.`;
      treeRoot.append(more);
    }
  };

  const paint = (): void => {
    paintTree();
    const count = selected().length;
    uploadButton.update({
      label: uploadLabel(),
      variant: busy ? "outline" : "default",
      disabled: busy || count === 0 || destError !== null,
    });
    cancelWrap.hidden = !busy;
    cancelButton.update({ disabled: !busy || cancelled });
    openFiles.update({ disabled: busy });
    openFolder.update({ disabled: busy });
    destField.update({ disabled: busy });
    zone.dataset.disabled = busy ? "true" : "false";
    zone.setAttribute("aria-disabled", String(busy));
    zipToggle.disabled = busy;
    renderBrowse();
  };

  const service = async <T>(path: string, body: unknown): Promise<T> => {
    const response = await host.serviceRequest({
      method: "POST",
      path,
      body: JSON.stringify(body),
    });
    let parsed: Record<string, unknown> = {};
    try {
      parsed = response.body ? JSON.parse(response.body) : {};
    } catch {
      parsed = {};
    }
    if (response.status >= 400 || typeof parsed.error === "string") {
      throw new Error(
        typeof parsed.error === "string"
          ? parsed.error
          : `The service answered ${response.status}.`,
      );
    }
    return parsed as T;
  };

  const resolveDestination = async (): Promise<Resolved | null> => {
    const token = (resolveToken += 1);
    const raw = destination.trim();
    try {
      const result = await service<Resolved>("/resolve", {
        directory,
        dest: raw,
      });
      if (token !== resolveToken) return null;
      destError = null;
      destField.update({
        helper: `${raw ? "Destination" : "Project root"} · ${result.absolute}`,
        error: undefined,
      });
      paint();
      return result;
    } catch (error) {
      if (token !== resolveToken) return null;
      destError = error instanceof Error ? error.message : String(error);
      destField.update({ error: destError });
      paint();
      return null;
    }
  };

  const scheduleResolved = (): void => {
    if (resolveTimer !== null) window.clearTimeout(resolveTimer);
    resolveTimer = window.setTimeout(() => {
      resolveTimer = null;
      void resolveDestination();
    }, 250);
  };

  const cancelRemote = async (): Promise<void> => {
    const id = uploadId;
    uploadId = null;
    if (!id) return;
    try {
      await service("/cancel", { uploadId: id });
    } catch {
      // The job is gone either way; the part files live under the service's
      // data folder and are cleared when it starts.
    }
  };

  const cancelUpload = async (): Promise<void> => {
    if (!busy || cancelled) return;
    cancelled = true;
    progress?.update({ value: 0, label: "Cancelling…" });
    cancelButton.update({ label: "Cancelling…", disabled: true });
    await cancelRemote();
  };

  const run = async (): Promise<void> => {
    const targets = selected();
    if (busy || targets.length === 0) return;
    if (destError) {
      showNotice("error", "That destination does not work.", destError);
      return;
    }
    if (targets.length > MAX_FILES) {
      // The count and the cap, not just "too many": the fix differs depending
      // on whether you are 3 over or 3 000 over.
      showNotice(
        "warning",
        "Too many files.",
        `This batch is ${targets.length.toLocaleString("en-US")} files; one upload takes at most ${MAX_FILES.toLocaleString("en-US")}. Untick a folder, or send it in two goes.`,
      );
      return;
    }

    busy = true;
    cancelled = false;
    uploadId = null;
    clearNotice();
    paint();
    progressWrap.replaceChildren();
    progress = mountProgress(progressWrap, {
      value: 0,
      label: "Starting upload…",
    });

    const total = targets.reduce((sum, entry) => sum + entry.file.size, 0);
    const startedAt = Date.now();
    let sent = 0;
    void host.storage
      .set(`${DEST_KEY}:${directory}`, destination)
      .catch(() => undefined);
    if (portable(destination.trim())) {
      void host.storage.set(DEST_KEY, destination).catch(() => undefined);
    }

    try {
      const session = await service<{ uploadId: string }>("/start", {
        directory,
        dest: destination.trim(),
        files: targets.map((entry) => ({
          path: entry.rel,
          size: entry.file.size,
        })),
      });
      uploadId = session.uploadId;

      const chunks: { index: number; offset: number; entry: Picked }[] = [];
      for (let index = 0; index < targets.length; index += 1) {
        const entry = targets[index];
        if (!entry) continue;
        for (let offset = 0; offset < entry.file.size; offset += RAW_CHUNK) {
          chunks.push({ index, offset, entry });
        }
      }

      let cursor = 0;
      let failure: unknown = null;
      const worker = async (): Promise<void> => {
        while (!cancelled && failure === null) {
          const next = chunks[cursor];
          cursor += 1;
          if (!next) return;
          const end = Math.min(next.offset + RAW_CHUNK, next.entry.file.size);
          const slice = next.entry.file.slice(next.offset, end);
          try {
            const data = await readBase64(slice);
            if (cancelled) return;
            await service("/chunk", {
              uploadId: session.uploadId,
              index: next.index,
              offset: next.offset,
              data,
            });
          } catch (error) {
            // Cancelling clears the job on the service, so the chunks that were
            // already in flight come back refused. That is the cancel working,
            // not the upload breaking.
            if (!cancelled) failure = error;
            return;
          }
          sent += slice.size;
          const percent =
            total > 0 ? Math.min(99, Math.round((sent / total) * 100)) : 50;
          const elapsedSeconds = Math.max(0.1, (Date.now() - startedAt) / 1000);
          const bytesPerSecond = sent / elapsedSeconds;
          const remaining = Math.max(0, total - sent);
          progress?.update({
            value: percent,
            label: `${percent}% · ${humanSize(sent)} of ${humanSize(total)} · ${humanRate(bytesPerSecond)} · ${timeLeft(remaining / Math.max(1, bytesPerSecond))}`,
          });
        }
      };
      await Promise.all(
        Array.from(
          { length: Math.min(PARALLEL_CHUNKS, chunks.length) },
          worker,
        ),
      );
      if (failure !== null && !cancelled) throw failure;

      if (cancelled) {
        await cancelRemote();
        progress?.update({ value: 0, label: "Upload cancelled" });
        showNotice(
          "info",
          "Upload cancelled.",
          "The files are still listed here — press Upload to try again.",
        );
        void toast("info", "Upload cancelled.");
        return;
      }

      if (targets.some((entry) => /\.zip$/i.test(entry.file.name))) {
        progress?.update({ value: 99, label: "Extracting…" });
      }

      const done = await service<UploadResult>("/finish", {
        uploadId: session.uploadId,
        extractZips,
      });
      uploadId = null;
      const files = Array.isArray(done.files) ? done.files : [];
      const archives = Array.isArray(done.archives) ? done.archives : [];
      if (done.absolute) {
        destField.update({
          helper: `Destination · ${done.absolute}`,
          error: undefined,
        });
      }
      const seconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
      const hasZip = targets.some((entry) => /\.zip$/i.test(entry.file.name));
      progress?.update({
        value: 100,
        label: `Uploaded ${files.length} ${files.length === 1 ? "file" : "files"} in ${seconds}s`,
      });
      void toast(
        "success",
        `Uploaded ${files.length} ${files.length === 1 ? "file" : "files"} · ${humanSize(total)} in ${seconds}s${archives.length ? ` · ${archives.length} ${archives.length === 1 ? "ZIP" : "ZIPs"} extracted (${archives.reduce((sum, archive) => sum + archive.count, 0).toLocaleString("en-US")} files)` : hasZip ? (extractZips ? " · ZIPs extracted" : " · ZIPs kept intact") : ""}`,
      );
      picked = [];
      expanded.clear();
      await recentReady;
      recentUploads = [
        ...archives.map((archive) => ({
          path: archive.path,
          size: archive.size,
          uploadedAt: Date.now(),
          extractedCount: archive.count,
          contents: archive.contents.slice(0, 20),
          truncated: archive.truncated,
        })),
        ...files.map((file) => ({
          path: file.absolute ?? file.path,
          size: file.size,
          uploadedAt: Date.now(),
        })),
        ...recentUploads,
      ].slice(0, RECENT_MAX);
      renderRecentUploads();
      void host.storage.set(historyKey, recentUploads).catch(() => undefined);
      paint();
      // An archive the service would not unpack still uploaded; say which limit
      // stopped it and what happened instead, or the result reads as data loss.
      const notes = Array.isArray(done.notes)
        ? done.notes.filter((note): note is string => typeof note === "string")
        : [];
      if (notes.length > 0) {
        showNotice(
          "warning",
          notes.length === 1 ? "Kept as a .zip." : "Kept as zips.",
          notes.join(" "),
        );
        void toast(
          "info",
          "Some ZIP archives were kept intact because they exceeded extraction limits.",
        );
      }
      await onUploaded({ dest: done.dest, files, notes });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      uploadId = null;
      if (cancelled) {
        await cancelRemote();
        progress?.update({ value: 0, label: "Upload cancelled" });
        showNotice(
          "info",
          "Upload cancelled.",
          "The files are still listed here — press Upload to try again.",
        );
        void toast("info", "Upload cancelled.");
        return;
      }
      progress?.update({ value: 0, label: "Upload stopped" });
      showNotice("error", "Upload failed.", reason);
      void toast("error", `Upload failed: ${reason}`);
    } finally {
      busy = false;
      paint();
    }
  };

  const uploadButton = mountButton(submitWrap, {
    label: uploadLabel(),
    onClick: () => {
      if (busy) return;
      void run();
    },
    disabled: true,
  });
  const cancelButton = mountButton(cancelWrap, {
    label: "Cancel upload",
    variant: "outline",
    onClick: () => void cancelUpload(),
  });
  submitActions.append(submitWrap, cancelWrap);

  root.append(
    zone,
    zipOption,
    actions,
    fileInput,
    folderInput,
    destRow,
    browseList,
    selectionBar,
    treeRoot,
    progressWrap,
    noticeRoot,
    submitActions,
    recentSection,
  );

  void (async () => {
    let stored: unknown = null;
    try {
      stored = await host.storage.get(`${DEST_KEY}:${directory}`);
      if (typeof stored !== "string" || stored === "")
        stored = await host.storage.get(DEST_KEY);
    } catch {
      // No saved destination yet.
    }
    if (typeof stored === "string" && stored !== "") {
      destination = stored;
      destField.update({ value: destination });
    }
    await resolveDestination();
    paint();
  })();
};
