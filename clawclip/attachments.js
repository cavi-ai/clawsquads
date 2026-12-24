"use strict";
var ClawClipAttachments = (function () {
  var MAX_FILE = 10 * 1024 * 1024;
  var MAX_FILES = 10;
  var CONCURRENCY = 3;

  async function readFile(response) {
    if (!response.body) return;
    var reader = response.body.getReader();
    var complete = false;
    try {
      if (!response.ok || Number(response.headers.get("content-length")) > MAX_FILE) return;
      var bytes = new Uint8Array(0);
      var size = 0;
      while (true) {
        var chunk = await reader.read();
        if (chunk.done) { complete = true; break; }
        var next = size + chunk.value.byteLength;
        if (next > MAX_FILE) return;
        if (next > bytes.length) {
          var grown = new Uint8Array(Math.min(MAX_FILE, Math.max(65536, bytes.length * 2, next)));
          grown.set(bytes);
          bytes = grown;
        }
        bytes.set(chunk.value, size);
        size = next;
      }
      // Full blocks must be multiples of three so only the final block carries base64 padding.
      var out = [];
      for (var i = 0; i < size; i += 24576) {
        out.push(btoa(String.fromCharCode.apply(null, bytes.subarray(i, Math.min(size, i + 24576)))));
      }
      return out.join("");
    } finally {
      if (!complete) await reader.cancel();
      reader.releaseLock();
    }
  }

  async function attachFiles(chosen) {
    var media = chosen.map(function (item) { return { url: item.url, kind: item.kind, name: item.name || undefined }; });
    var files = [];
    async function download(entry, index) {
      try {
        var res = await fetch(entry.url, { credentials: "omit", signal: AbortSignal.timeout(20000) });
        var data = await readFile(res);
        if (data === undefined) return;
        entry.name = entry.name || "media-" + (index + 1);
        return { name: entry.name, mime: res.headers.get("content-type") || "application/octet-stream", base64: data };
      } catch { /* Unavailable media stays a link. */ }
    }
    for (var i = 0; i < media.length && files.length < MAX_FILES;) {
      var batch = media.slice(i, i + Math.min(CONCURRENCY, MAX_FILES - files.length));
      var results = await Promise.all(batch.map(function (entry, offset) { return download(entry, i + offset); }));
      files.push.apply(files, results.filter(Boolean));
      i += batch.length;
    }
    return { files: files, media: media };
  }
  return { attachFiles: attachFiles, readFile: readFile };
})();
