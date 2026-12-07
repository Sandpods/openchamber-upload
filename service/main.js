// service/main.ts
import http from "node:http";
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// node_modules/fflate/esm/index.mjs
import { createRequire } from "module";
var require2 = createRequire("/");
var _a;
var Worker;
var isMarkedAsUntransferable;
try {
  _a = require2("worker_threads"), Worker = _a.Worker, isMarkedAsUntransferable = _a.isMarkedAsUntransferable;
} catch (e) {}
var u8 = Uint8Array;
var u16 = Uint16Array;
var i32 = Int32Array;
var fleb = new u8([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0, 0, 0, 0]);
var fdeb = new u8([0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13, 0, 0]);
var clim = new u8([16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]);
var freb = function(eb, start) {
  var b = new u16(31);
  for (var i = 0;i < 31; ++i) {
    b[i] = start += 1 << eb[i - 1];
  }
  var r = new i32(b[30]);
  for (var i = 1;i < 30; ++i) {
    for (var j = b[i];j < b[i + 1]; ++j) {
      r[j] = j - b[i] << 5 | i;
    }
  }
  return { b, r };
};
var _a = freb(fleb, 2);
var fl = _a.b;
var revfl = _a.r;
fl[28] = 258, revfl[258] = 28;
var _b = freb(fdeb, 0);
var fd = _b.b;
var revfd = _b.r;
var rev = new u16(32768);
for (i = 0;i < 32768; ++i) {
  x = (i & 43690) >> 1 | (i & 21845) << 1;
  x = (x & 52428) >> 2 | (x & 13107) << 2;
  x = (x & 61680) >> 4 | (x & 3855) << 4;
  rev[i] = ((x & 65280) >> 8 | (x & 255) << 8) >> 1;
}
var x;
var i;
var hMap = function(cd, mb, r) {
  var s = cd.length;
  var i = 0;
  var l = new u16(mb);
  for (;i < s; ++i) {
    if (cd[i])
      ++l[cd[i] - 1];
  }
  var le = new u16(mb);
  for (i = 1;i < mb; ++i) {
    le[i] = le[i - 1] + l[i - 1] << 1;
  }
  var co;
  if (r) {
    co = new u16(1 << mb);
    var rvb = 15 - mb;
    for (i = 0;i < s; ++i) {
      if (cd[i]) {
        var sv = i << 4 | cd[i];
        var r_1 = mb - cd[i];
        var v = le[cd[i] - 1]++ << r_1;
        for (var m = v | (1 << r_1) - 1;v <= m; ++v) {
          co[rev[v] >> rvb] = sv;
        }
      }
    }
  } else {
    co = new u16(s);
    for (i = 0;i < s; ++i) {
      if (cd[i]) {
        co[i] = rev[le[cd[i] - 1]++] >> 15 - cd[i];
      }
    }
  }
  return co;
};
var flt = new u8(288);
for (i = 0;i < 144; ++i)
  flt[i] = 8;
var i;
for (i = 144;i < 256; ++i)
  flt[i] = 9;
var i;
for (i = 256;i < 280; ++i)
  flt[i] = 7;
var i;
for (i = 280;i < 288; ++i)
  flt[i] = 8;
var i;
var fdt = new u8(32);
for (i = 0;i < 32; ++i)
  fdt[i] = 5;
var i;
var flrm = /* @__PURE__ */ hMap(flt, 9, 1);
var fdrm = /* @__PURE__ */ hMap(fdt, 5, 1);
var max = function(a) {
  var m = a[0];
  for (var i = 1;i < a.length; ++i) {
    if (a[i] > m)
      m = a[i];
  }
  return m;
};
var bits = function(d, p, m) {
  var o = p / 8 | 0;
  return (d[o] | d[o + 1] << 8) >> (p & 7) & m;
};
var bits16 = function(d, p) {
  var o = p / 8 | 0;
  return (d[o] | d[o + 1] << 8 | d[o + 2] << 16) >> (p & 7);
};
var shft = function(p) {
  return (p + 7) / 8 | 0;
};
var slc = function(v, s, e) {
  if (s == null || s < 0)
    s = 0;
  if (e == null || e > v.length)
    e = v.length;
  return new u8(v.subarray(s, e));
};
var ec = [
  "unexpected EOF",
  "invalid block type",
  "invalid length/literal",
  "invalid distance",
  "stream finished",
  "no stream handler",
  ,
  "no callback",
  "invalid UTF-8 data",
  "extra field too long",
  "date not in range 1980-2099",
  "filename too long",
  "stream finishing",
  "invalid zip data"
];
var err = function(ind, msg, nt) {
  var e = new Error(msg || ec[ind]);
  e.code = ind;
  if (Error.captureStackTrace)
    Error.captureStackTrace(e, err);
  if (!nt)
    throw e;
  return e;
};
var inflt = function(dat, st, buf, dict) {
  var sl = dat.length, dl = dict ? dict.length : 0;
  if (!sl || st.f && !st.l)
    return buf || new u8(0);
  var noBuf = !buf;
  var resize = noBuf || st.i != 2;
  var noSt = st.i;
  if (noBuf)
    buf = new u8(sl * 3);
  var cbuf = function(l) {
    var bl = buf.length;
    if (l > bl) {
      var nbuf = new u8(Math.max(bl * 2, l));
      nbuf.set(buf);
      buf = nbuf;
    }
  };
  var final = st.f || 0, pos = st.p || 0, bt = st.b || 0, { l: lm, d: dm, m: lbt, n: dbt } = st;
  var tbts = sl * 8;
  do {
    if (!lm) {
      final = bits(dat, pos, 1);
      var type = bits(dat, pos + 1, 3);
      pos += 3;
      if (!type) {
        var s = shft(pos) + 4, l = dat[s - 4] | dat[s - 3] << 8, t = s + l;
        if (t > sl) {
          if (noSt)
            err(0);
          break;
        }
        if (resize)
          cbuf(bt + l);
        buf.set(dat.subarray(s, t), bt);
        st.b = bt += l, st.p = pos = t * 8, st.f = final;
        continue;
      } else if (type == 1)
        lm = flrm, dm = fdrm, lbt = 9, dbt = 5;
      else if (type == 2) {
        var hLit = bits(dat, pos, 31) + 257, hcLen = bits(dat, pos + 10, 15) + 4;
        var tl = hLit + bits(dat, pos + 5, 31) + 1;
        pos += 14;
        var ldt = new u8(tl);
        var clt = new u8(19);
        for (var i = 0;i < hcLen; ++i) {
          clt[clim[i]] = bits(dat, pos + i * 3, 7);
        }
        pos += hcLen * 3;
        var clb = max(clt), clbmsk = (1 << clb) - 1;
        var clm = hMap(clt, clb, 1);
        for (var i = 0;i < tl; ) {
          var r = clm[bits(dat, pos, clbmsk)];
          pos += r & 15;
          var s = r >> 4;
          if (s < 16) {
            ldt[i++] = s;
          } else {
            var c = 0, n = 0;
            if (s == 16)
              n = 3 + bits(dat, pos, 3), pos += 2, c = ldt[i - 1];
            else if (s == 17)
              n = 3 + bits(dat, pos, 7), pos += 3;
            else if (s == 18)
              n = 11 + bits(dat, pos, 127), pos += 7;
            while (n--)
              ldt[i++] = c;
          }
        }
        var lt = ldt.subarray(0, hLit), dt = ldt.subarray(hLit);
        lbt = max(lt);
        dbt = max(dt);
        lm = hMap(lt, lbt, 1);
        dm = hMap(dt, dbt, 1);
      } else
        err(1);
      if (pos > tbts) {
        if (noSt)
          err(0);
        break;
      }
    }
    if (resize)
      cbuf(bt + 131072);
    var lms = (1 << lbt) - 1, dms = (1 << dbt) - 1;
    var lpos = pos;
    for (;; lpos = pos) {
      var c = lm[bits16(dat, pos) & lms], sym = c >> 4;
      pos += c & 15;
      if (pos > tbts) {
        if (noSt)
          err(0);
        break;
      }
      if (!c)
        err(2);
      if (sym < 256)
        buf[bt++] = sym;
      else if (sym == 256) {
        lpos = pos, lm = null;
        break;
      } else {
        var add = sym - 254;
        if (sym > 264) {
          var i = sym - 257, b = fleb[i];
          add = bits(dat, pos, (1 << b) - 1) + fl[i];
          pos += b;
        }
        var d = dm[bits16(dat, pos) & dms], dsym = d >> 4;
        if (!d)
          err(3);
        pos += d & 15;
        var dt = fd[dsym];
        if (dsym > 3) {
          var b = fdeb[dsym];
          dt += bits16(dat, pos) & (1 << b) - 1, pos += b;
        }
        if (pos > tbts) {
          if (noSt)
            err(0);
          break;
        }
        if (resize)
          cbuf(bt + 131072);
        var end = bt + add;
        if (bt < dt) {
          var shift = dl - dt, dend = Math.min(dt, end);
          if (shift + bt < 0)
            err(3);
          for (;bt < dend; ++bt)
            buf[bt] = dict[shift + bt];
        }
        for (;bt < end; ++bt)
          buf[bt] = buf[bt - dt];
      }
    }
    st.l = lm, st.p = lpos, st.b = bt, st.f = final;
    if (lm)
      final = 1, st.m = lbt, st.d = dm, st.n = dbt;
  } while (!final);
  return bt != buf.length && noBuf ? slc(buf, 0, bt) : buf.subarray(0, bt);
};
var et = /* @__PURE__ */ new u8(0);
var b2 = function(d, b) {
  return d[b] | d[b + 1] << 8;
};
var b4 = function(d, b) {
  return (d[b] | d[b + 1] << 8 | d[b + 2] << 16 | d[b + 3] << 24) >>> 0;
};
var b8 = function(d, b) {
  return b4(d, b) + b4(d, b + 4) * 4294967296;
};
function inflateSync(data, opts) {
  return inflt(data, { i: 2 }, opts && opts.out, opts && opts.dictionary);
}
var td = typeof TextDecoder != "undefined" && /* @__PURE__ */ new TextDecoder;
var tds = 0;
try {
  td.decode(et, { stream: true });
  tds = 1;
} catch (e) {}
var dutf8 = function(d) {
  for (var r = "", i = 0;; ) {
    var c = d[i++];
    var eb = (c > 127) + (c > 223) + (c > 239);
    if (i + eb > d.length)
      return { s: r, r: slc(d, i - 1) };
    if (!eb)
      r += String.fromCharCode(c);
    else if (eb == 3) {
      c = ((c & 15) << 18 | (d[i++] & 63) << 12 | (d[i++] & 63) << 6 | d[i++] & 63) - 65536, r += String.fromCharCode(55296 | c >> 10, 56320 | c & 1023);
    } else if (eb & 1)
      r += String.fromCharCode((c & 31) << 6 | d[i++] & 63);
    else
      r += String.fromCharCode((c & 15) << 12 | (d[i++] & 63) << 6 | d[i++] & 63);
  }
};
function strFromU8(dat, latin1) {
  if (latin1) {
    var r = "";
    for (var i = 0;i < dat.length; i += 16384)
      r += String.fromCharCode.apply(null, dat.subarray(i, i + 16384));
    return r;
  } else if (td) {
    return td.decode(dat);
  } else {
    var _a = dutf8(dat), { s, r } = _a;
    if (r.length)
      err(8);
    return s;
  }
}
var slzh = function(d, b) {
  return b + 30 + b2(d, b + 26) + b2(d, b + 28);
};
var zh = function(d, b, z) {
  var fnl = b2(d, b + 28), efl = b2(d, b + 30), fn = strFromU8(d.subarray(b + 46, b + 46 + fnl), !(b2(d, b + 8) & 2048)), es = b + 46 + fnl;
  var _a = z64hs(d, es, efl, z, b4(d, b + 20), b4(d, b + 24), b4(d, b + 42)), sc = _a[0], su = _a[1], off = _a[2];
  return [b2(d, b + 10), sc, su, fn, es + efl + b2(d, b + 32), off];
};
var z64hs = function(d, b, l, z, sc, su, off) {
  var nsc = sc == 4294967295, nsu = su == 4294967295, noff = off == 4294967295, e = b + l;
  var nf = nsc + nsu + noff;
  if (z && nf) {
    for (;b + 4 < e; b += 4 + b2(d, b + 2)) {
      if (b2(d, b) == 1) {
        return [
          nsc ? b8(d, b + 4 + 8 * nsu) : sc,
          nsu ? b8(d, b + 4) : su,
          noff ? b8(d, b + 4 + 8 * (nsu + nsc)) : off,
          1
        ];
      }
    }
    if (z < 2)
      err(13);
  }
  return [sc, su, off, 0];
};
function unzipSync(data, opts) {
  var files = {};
  var e = data.length - 22;
  for (;b4(data, e) != 101010256; --e) {
    if (!e || data.length - e > 65558)
      err(13);
  }
  var c = b2(data, e + 8);
  if (!c)
    return {};
  var o = b4(data, e + 16);
  var z = b4(data, e - 20) == 117853008;
  if (z) {
    var ze = b4(data, e - 12);
    z = b4(data, ze) == 101075792;
    if (z) {
      c = b4(data, ze + 32);
      o = b4(data, ze + 48);
    }
  }
  var fltr = opts && opts.filter;
  for (var i = 0;i < c; ++i) {
    var _a = zh(data, o, z), c_2 = _a[0], sc = _a[1], su = _a[2], fn = _a[3], no = _a[4], off = _a[5], b = slzh(data, off);
    o = no;
    if (!fltr || fltr({
      name: fn,
      size: sc,
      originalSize: su,
      compression: c_2
    })) {
      if (!c_2)
        files[fn] = slc(data, b, b + sc);
      else if (c_2 == 8)
        files[fn] = inflateSync(data.subarray(b, b + sc), { out: new u8(su) });
      else
        err(14, "unknown compression type " + c_2);
    }
  }
  return files;
}

// service/main.ts
var PORT = Number(process.env.OPENCHAMBER_SERVICE_PORT || 0);
var TOKEN = process.env.OPENCHAMBER_SERVICE_TOKEN || "";
var DATA_DIR = process.env.OPENCHAMBER_SERVICE_DATA_DIR || path.join(os.tmpdir(), "openchamber-upload");
var PARTS_DIR = path.join(DATA_DIR, "parts");
var MAX_FILES = 5000;
var BODY_MAX = 200000;
var ZIP_MAX_ENTRIES = 20000;
var ZIP_MAX_BYTES = 1500000000;
var ZIP_MAX_BYTES_LABEL = `${(ZIP_MAX_BYTES / 1e9).toFixed(1)} GB`;
var JUNK = new Set([".DS_Store", "Thumbs.db", "desktop.ini", ".localized"]);
var jobs = new Map;
var answer = (status, body) => ({ status, body });
var fail = (status, error) => answer(status, { error });
var cleanSegment = (raw) => raw.replace(/[\u0000-\u001f\u007f]/g, "").replace(/[<>:"|?*\\/]/g, "_").trim().slice(0, 120);
var safeSegments = (input) => {
  if (typeof input !== "string")
    return [];
  return input.split(/[\\/]+/).map((part) => part.trim()).filter((part) => part !== "" && part !== "." && part !== "..").map(cleanSegment).filter((part) => part !== "").slice(0, 32);
};
var isInside = (root, target) => {
  const relative = path.relative(root, target);
  return relative === "" || !relative.startsWith("..") && !path.isAbsolute(relative);
};
var HOME = os.homedir();
var resolveInsideProject = async (root, target) => {
  const realRoot = await fs.realpath(root).catch(() => null);
  if (!realRoot)
    return null;
  let candidate = path.resolve(target);
  const suffix = [];
  while (true) {
    const realCandidate = await fs.realpath(candidate).catch(() => null);
    if (realCandidate) {
      const resolved = path.join(realCandidate, ...suffix);
      return isInside(realRoot, resolved) ? resolved : null;
    }
    const parent = path.dirname(candidate);
    if (parent === candidate)
      return null;
    suffix.unshift(path.basename(candidate));
    candidate = parent;
  }
};
var displayPath = (root, target) => {
  const slash = (value) => value.split(path.sep).join("/");
  const canonicalRoot = realpathSync(root);
  if (isInside(canonicalRoot, target)) {
    const relative = slash(path.relative(canonicalRoot, target));
    return relative === "" ? "." : relative;
  }
  return slash(target);
};
var resolveDest = (root, input) => {
  const raw = typeof input === "string" ? input.trim() : "";
  if (raw === "")
    return { dir: root };
  const dir = raw.startsWith("~/") ? path.resolve(HOME, raw.slice(2)) : path.resolve(root, raw);
  if (dir === path.parse(dir).root || !isInside(root, dir)) {
    return { error: "Choose a folder inside the open project." };
  }
  return { dir };
};
var browseDest = (root, input) => {
  const destination = resolveDest(root, input);
  return destination;
};
var uniqueName = (dir, name, reserved = new Set) => {
  const ext = path.extname(name);
  const base = ext && ext !== name ? name.slice(0, name.length - ext.length) : name;
  let candidate = name;
  let counter = 2;
  while (existsSync(path.join(dir, candidate)) || reserved.has(candidate)) {
    candidate = `${base}-${counter}${ext}`;
    counter += 1;
  }
  return candidate;
};
var isZip = (name) => /\.zip$/i.test(name);
var zipStem = (name) => name.replace(/\.zip$/i, "");
var junkEntry = (segments) => {
  if (segments[0] === "__MACOSX")
    return true;
  return segments.some((segment) => JUNK.has(segment) || segment.startsWith("._"));
};
var unpackZip = async (plan, parent, root) => {
  const zipLimits = async () => {
    const handle = await fs.open(plan.part, "r");
    try {
      const { size } = await handle.stat();
      const tailLength = Math.min(size, 65557);
      const tail = Buffer.alloc(tailLength);
      await handle.read(tail, 0, tailLength, size - tailLength);
      let eocd = -1;
      for (let i = tail.length - 22;i >= 0; i -= 1) {
        if (tail.readUInt32LE(i) === 101010256) {
          eocd = i;
          break;
        }
      }
      if (eocd < 0 || eocd + 22 > tail.length)
        return null;
      const disk = tail.readUInt16LE(eocd + 4);
      const directoryDisk = tail.readUInt16LE(eocd + 6);
      const diskEntries = tail.readUInt16LE(eocd + 8);
      const count = tail.readUInt16LE(eocd + 10);
      const directorySize = tail.readUInt32LE(eocd + 12);
      const directoryOffset = tail.readUInt32LE(eocd + 16);
      if (disk !== 0 || directoryDisk !== 0 || diskEntries !== count || count === 65535 || directorySize === 4294967295 || directoryOffset === 4294967295 || directoryOffset + directorySize > size)
        return null;
      if (count > ZIP_MAX_ENTRIES)
        return { entries: count, bytes: 0 };
      let total = 0;
      if (directorySize <= 64 * 1024 * 1024) {
        const directory = Buffer.alloc(directorySize);
        const { bytesRead } = await handle.read(directory, 0, directory.length, directoryOffset);
        if (bytesRead !== directorySize)
          return null;
        let cursor = 0;
        for (let index = 0;index < count; index += 1) {
          if (cursor + 46 > directory.length || directory.readUInt32LE(cursor) !== 33639248)
            return null;
          const compressedSize = directory.readUInt32LE(cursor + 20);
          const uncompressedSize = directory.readUInt32LE(cursor + 24);
          const nameLength = directory.readUInt16LE(cursor + 28);
          const extraLength = directory.readUInt16LE(cursor + 30);
          const commentLength = directory.readUInt16LE(cursor + 32);
          if (compressedSize === 4294967295 || uncompressedSize === 4294967295)
            return null;
          total += uncompressedSize;
          if (total > ZIP_MAX_BYTES)
            return { entries: count, bytes: total };
          cursor += 46 + nameLength + extraLength + commentLength;
          if (cursor > directory.length)
            return null;
        }
      } else {
        let cursor = directoryOffset;
        const header = Buffer.alloc(46);
        for (let index = 0;index < count; index += 1) {
          await handle.read(header, 0, header.length, cursor);
          if (header.readUInt32LE(0) !== 33639248)
            return null;
          const compressedSize = header.readUInt32LE(20);
          const uncompressedSize = header.readUInt32LE(24);
          const nameLength = header.readUInt16LE(28);
          const extraLength = header.readUInt16LE(30);
          const commentLength = header.readUInt16LE(32);
          if (compressedSize === 4294967295 || uncompressedSize === 4294967295)
            return null;
          total += uncompressedSize;
          if (total > ZIP_MAX_BYTES)
            return { entries: count, bytes: total };
          cursor += 46 + nameLength + extraLength + commentLength;
          if (cursor > directoryOffset + directorySize)
            return null;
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
  if (!limits)
    return { written: null, note: null };
  if (limits && limits.entries > ZIP_MAX_ENTRIES) {
    return {
      written: null,
      note: `${plan.rel} holds ${limits.entries.toLocaleString("en-US")} entries, past the ${ZIP_MAX_ENTRIES.toLocaleString("en-US")}-entry limit for unpacking, so it was saved as a .zip.`
    };
  }
  if (limits && limits.bytes > ZIP_MAX_BYTES) {
    return {
      written: null,
      note: `${plan.rel} unpacks to ${(limits.bytes / 1e9).toFixed(1)} GB, past the ${ZIP_MAX_BYTES_LABEL} limit for unpacking, so it was saved as a .zip.`
    };
  }
  let entries;
  try {
    const bytes = new Uint8Array(await fs.readFile(plan.part));
    entries = Object.entries(unzipSync(bytes)).filter(([name]) => !name.endsWith("/"));
  } catch {
    return { written: null, note: null };
  }
  if (entries.length === 0)
    return { written: null, note: null };
  if (entries.length > ZIP_MAX_ENTRIES) {
    return {
      written: null,
      note: `${plan.rel} holds ${entries.length.toLocaleString("en-US")} entries, past the ${ZIP_MAX_ENTRIES.toLocaleString("en-US")}-entry limit for unpacking, so it was saved as a .zip.`
    };
  }
  const cleaned = entries.map(([name, data]) => ({ segments: safeSegments(name), data })).filter((item) => item.segments.length > 0).filter((item) => !junkEntry(item.segments));
  if (cleaned.length === 0)
    return { written: null, note: null };
  const total = cleaned.reduce((sum, item) => sum + item.data.length, 0);
  if (total > ZIP_MAX_BYTES) {
    return {
      written: null,
      note: `${plan.rel} unpacks to ${(total / 1e9).toFixed(1)} GB, past the ${ZIP_MAX_BYTES_LABEL} limit for unpacking, so it was saved as a .zip.`
    };
  }
  const roots = new Set(cleaned.map((item) => item.segments[0]));
  const singleRoot = roots.size === 1 ? [...roots][0] : null;
  const keepRoot = Boolean(singleRoot) && cleaned.every((item) => item.segments.length > 1);
  const base = keepRoot ? [] : [`${zipStem(path.basename(plan.rel)) || "archive"}`];
  const directories = new Map;
  for (const item of cleaned) {
    const segments = [...base, ...item.segments];
    segments.pop();
    const requestedDir = path.join(parent, ...segments);
    if (directories.has(requestedDir) || !isInside(parent, requestedDir))
      continue;
    const checkedDir = await resolveInsideProject(root, requestedDir);
    if (!checkedDir)
      continue;
    await fs.mkdir(checkedDir, { recursive: true });
    const dir = await resolveInsideProject(root, checkedDir);
    if (!dir)
      continue;
    directories.set(requestedDir, dir);
  }
  const reservedByDirectory = new Map;
  const targets = [];
  for (const item of cleaned) {
    const segments = [...base, ...item.segments];
    const name = segments.pop() ?? "file";
    const requestedDir = path.join(parent, ...segments);
    const dir = directories.get(requestedDir);
    if (!dir)
      continue;
    let reserved = reservedByDirectory.get(dir);
    if (!reserved) {
      reserved = new Set;
      reservedByDirectory.set(dir, reserved);
    }
    const unique = uniqueName(dir, name, reserved);
    reserved.add(unique);
    targets.push({ target: path.join(dir, unique), data: item.data });
  }
  const written = new Array(targets.length);
  let cursor = 0;
  const writeWorker = async () => {
    while (true) {
      const index = cursor++;
      const entry = targets[index];
      if (!entry)
        return;
      await fs.writeFile(entry.target, entry.data);
      written[index] = {
        path: displayPath(root, entry.target),
        size: entry.data.length,
        absolute: entry.target
      };
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, targets.length) }, writeWorker));
  return { written: written.length > 0 ? written : null, note: null };
};
var start = async (body) => {
  const directory = typeof body.directory === "string" ? body.directory : "";
  if (!directory)
    return fail(400, "No project folder is open.");
  const root = path.resolve(directory);
  const stat = await fs.stat(root).catch(() => null);
  if (!stat || !stat.isDirectory())
    return fail(400, "That project folder is not available any more.");
  const incoming = Array.isArray(body.files) ? body.files : [];
  if (incoming.length === 0)
    return fail(400, "Nothing to upload.");
  if (incoming.length > MAX_FILES)
    return fail(400, `That is ${incoming.length} files. The limit for one upload is ${MAX_FILES}.`);
  const dest = resolveDest(root, body.dest);
  if ("error" in dest)
    return fail(400, dest.error);
  const safeDest = await resolveInsideProject(root, dest.dir);
  if (!safeDest)
    return fail(400, "Choose a folder inside the open project.");
  const destDir = safeDest;
  const id = randomUUID();
  const jobDir = path.join(PARTS_DIR, id);
  await fs.mkdir(destDir, { recursive: true });
  await fs.mkdir(jobDir, { recursive: true });
  const files = [];
  try {
    for (let index = 0;index < incoming.length; index += 1) {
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
        handle
      });
    }
  } catch (error) {
    await Promise.all(files.map((file) => file.handle.close().catch(() => {
      return;
    })));
    await fs.rm(jobDir, { recursive: true, force: true });
    throw error;
  }
  jobs.set(id, {
    directory: root,
    destDir,
    dir: jobDir,
    files,
    pendingWrites: 0,
    idleWaiters: []
  });
  return answer(200, {
    uploadId: id,
    dest: displayPath(root, destDir),
    absolute: destDir,
    count: files.length
  });
};
var chunk = async (body) => {
  const job = jobs.get(typeof body.uploadId === "string" ? body.uploadId : "");
  if (!job)
    return fail(404, "That upload is no longer open. Start it again.");
  const index = Number(body.index);
  const plan = job.files[index];
  if (!plan)
    return fail(400, "That file is not part of this upload.");
  if (typeof body.data !== "string" || body.data === "")
    return fail(400, "Empty chunk.");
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
      for (const resolve of job.idleWaiters.splice(0))
        resolve();
    }
  }
  plan.received += buffer.byteLength;
  return answer(200, { received: plan.received });
};
var finish = async (body) => {
  const id = typeof body.uploadId === "string" ? body.uploadId : "";
  const job = jobs.get(id);
  if (!job)
    return fail(404, "That upload is no longer open. Start it again.");
  jobs.delete(id);
  if (job.pendingWrites > 0) {
    await new Promise((resolve) => job.idleWaiters.push(resolve));
  }
  await Promise.all(job.files.map((file) => file.handle.close()));
  const destDir = job.destDir;
  const extractZips = body.extractZips !== false;
  const written = [];
  const notes = [];
  const archives = [];
  try {
    await fs.mkdir(destDir, { recursive: true });
    for (const plan of job.files) {
      const segments = plan.rel.split("/").filter(Boolean);
      const name = segments.pop() ?? "file";
      const requestedParent = path.join(destDir, ...segments);
      if (!isInside(destDir, requestedParent))
        continue;
      const checkedParent = await resolveInsideProject(job.directory, requestedParent);
      if (!checkedParent)
        continue;
      await fs.mkdir(checkedParent, { recursive: true });
      const parent = await resolveInsideProject(job.directory, checkedParent);
      if (!parent)
        continue;
      if (extractZips && isZip(name)) {
        const unpacked = await unpackZip(plan, parent, job.directory);
        if (unpacked.written) {
          written.push(...unpacked.written);
          archives.push({
            path: plan.rel,
            size: plan.size,
            count: unpacked.written.length,
            contents: unpacked.written.slice(0, 20).map(({ path: path2, size }) => ({ path: path2, size })),
            truncated: unpacked.written.length > 20
          });
          await fs.unlink(plan.part).catch(() => {
            return;
          });
          continue;
        }
        if (unpacked.note)
          notes.push(unpacked.note);
      }
      const target = path.join(parent, uniqueName(parent, name));
      try {
        await fs.rename(plan.part, target);
      } catch (error) {
        if (error?.code !== "EXDEV")
          throw error;
        await fs.copyFile(plan.part, target);
        await fs.unlink(plan.part);
      }
      const info = await fs.stat(target);
      written.push({
        path: displayPath(job.directory, target),
        size: info.size,
        absolute: target
      });
    }
  } finally {
    await fs.rm(job.dir, { recursive: true, force: true });
  }
  return answer(200, {
    dest: displayPath(job.directory, destDir),
    files: written,
    notes,
    archives
  });
};
var resolve = async (body) => {
  const directory = typeof body.directory === "string" ? body.directory : "";
  if (!directory)
    return fail(400, "No project folder is open.");
  const root = path.resolve(directory);
  const dest = resolveDest(root, body.dest);
  if ("error" in dest)
    return fail(400, dest.error);
  const safeDest = await resolveInsideProject(root, dest.dir);
  if (!safeDest)
    return fail(400, "Choose a folder inside the open project.");
  return answer(200, {
    absolute: safeDest,
    display: displayPath(root, safeDest)
  });
};
var BROWSE_MAX_ENTRIES = 200;
var browse = async (body) => {
  const directory = typeof body.directory === "string" ? body.directory : "";
  if (!directory)
    return fail(400, "No project folder is open.");
  const root = path.resolve(directory);
  const dest = browseDest(root, body.dest);
  if ("error" in dest)
    return fail(400, dest.error);
  const safeDir = await resolveInsideProject(root, dest.dir);
  if (!safeDir)
    return fail(400, "Choose a folder inside the open project.");
  let entries = [];
  try {
    entries = await fs.readdir(safeDir, { withFileTypes: true });
  } catch (error) {
    const code = error.code;
    if (code !== "ENOENT") {
      return fail(400, code === "ENOTDIR" ? "That is a file, not a folder." : "That folder cannot be read.");
    }
  }
  const folders = [];
  const files = [];
  for (const entry of entries) {
    if (entry.isDirectory())
      folders.push(entry.name);
    else if (entry.isFile()) {
      const info = await fs.stat(path.join(safeDir, entry.name)).catch(() => null);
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
    folderTotal: folders.length,
    fileTotal: files.length,
    truncated: folders.length > BROWSE_MAX_ENTRIES || files.length > BROWSE_MAX_ENTRIES
  });
};
var mkdir = async (body) => {
  const directory = typeof body.directory === "string" ? body.directory : "";
  if (!directory)
    return fail(400, "No project folder is open.");
  const root = path.resolve(directory);
  const parent = browseDest(root, body.dest);
  if ("error" in parent)
    return fail(400, parent.error);
  const safeParent = await resolveInsideProject(root, parent.dir);
  if (!safeParent)
    return fail(400, "Choose a folder inside the open project.");
  const typed = typeof body.name === "string" ? body.name.trim() : "";
  if (typed === "")
    return fail(400, "Type a folder name.");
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
    const code = error.code;
    if (code === "EEXIST")
      return fail(409, `A folder called ${name} is already here.`);
    if (code === "EACCES" || code === "EPERM")
      return fail(403, `Cannot create a folder in ${displayPath(root, parent.dir)}.`);
    throw error;
  }
  return answer(200, { absolute: dir, display: displayPath(root, dir), name });
};
var cancel = async (body) => {
  const id = typeof body.uploadId === "string" ? body.uploadId : "";
  const job = jobs.get(id);
  if (job) {
    jobs.delete(id);
    if (job.pendingWrites > 0) {
      await new Promise((resolve) => job.idleWaiters.push(resolve));
    }
    await Promise.all(job.files.map((file) => file.handle.close().catch(() => {
      return;
    })));
    await fs.rm(job.dir, { recursive: true, force: true });
  }
  return answer(200, { cancelled: true });
};
var handle = async (method, pathname, body) => {
  if (pathname === "/health")
    return answer(200, { ready: true });
  if (method !== "POST")
    return fail(404, "Unknown route.");
  if (pathname === "/start")
    return start(body);
  if (pathname === "/resolve")
    return resolve(body);
  if (pathname === "/browse")
    return browse(body);
  if (pathname === "/mkdir")
    return mkdir(body);
  if (pathname === "/chunk")
    return chunk(body);
  if (pathname === "/finish")
    return finish(body);
  if (pathname === "/cancel")
    return cancel(body);
  return fail(404, "Unknown route.");
};
var server = http.createServer((req, res) => {
  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
    res.writeHead(401).end();
    return;
  }
  const pathname = new URL(req.url ?? "/", "http://x").pathname;
  let body = "";
  let overflow = false;
  req.on("data", (piece) => {
    if (overflow)
      return;
    body += piece;
    if (body.length > BODY_MAX)
      overflow = true;
  });
  req.on("end", () => {
    if (overflow) {
      res.writeHead(413, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "Request too large." }));
      return;
    }
    let parsed = {};
    if (body) {
      try {
        const value = JSON.parse(body);
        parsed = value && typeof value === "object" ? value : {};
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "Malformed request." }));
        return;
      }
    }
    handle(req.method ?? "GET", pathname, parsed).then((result) => {
      res.writeHead(result.status, { "Content-Type": "application/json" }).end(JSON.stringify(result.body));
    }, (error) => {
      const message = error instanceof Error ? error.message : "The upload failed.";
      res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: message }));
    });
  });
});
await fs.rm(PARTS_DIR, { recursive: true, force: true });
await fs.mkdir(PARTS_DIR, { recursive: true });
server.listen(PORT, "127.0.0.1");
