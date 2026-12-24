// A unified line diff for small text files such as a squad manifest.

export type DiffLine = { kind: " " | "+" | "-"; text: string };

function splitLines(text: string): string[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** Every line of both texts in order, marked kept, removed or added. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = splitLines(before);
  const b = splitLines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const rows = endA - start;
  const cols = endB - start;
  const width = cols + 1;
  const lcs = new Uint32Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      lcs[i * width + j] =
        a[start + i] === b[start + j] ? lcs[(i + 1) * width + j + 1]! + 1 : Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!);
    }
  }
  const out: DiffLine[] = a.slice(0, start).map((text): DiffLine => ({ kind: " ", text }));
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (a[start + i] === b[start + j]) {
      out.push({ kind: " ", text: a[start + i]! });
      i += 1;
      j += 1;
    } else if (lcs[(i + 1) * width + j]! >= lcs[i * width + j + 1]!) {
      out.push({ kind: "-", text: a[start + i]! });
      i += 1;
    } else {
      out.push({ kind: "+", text: b[start + j]! });
      j += 1;
    }
  }
  for (; i < rows; i += 1) out.push({ kind: "-", text: a[start + i]! });
  for (; j < cols; j += 1) out.push({ kind: "+", text: b[start + j]! });
  for (const text of a.slice(endA)) out.push({ kind: " ", text });
  return out;
}

/** Unified-diff lines for the change from `before` to `after`; empty when the texts hold the same lines. */
export function unifiedDiff(before: string, after: string, opts: { from: string; to: string; context?: number }): string[] {
  const lines = diffLines(before, after);
  const context = opts.context ?? 3;
  const shown = lines.map(() => false);
  lines.forEach((line, index) => {
    if (line.kind === " ") return;
    for (let near = Math.max(0, index - context); near <= Math.min(lines.length - 1, index + context); near += 1) shown[near] = true;
  });
  if (!shown.includes(true)) return [];
  const out = [`--- ${opts.from}`, `+++ ${opts.to}`];
  let oldLine = 1;
  let newLine = 1;
  let index = 0;
  while (index < lines.length) {
    if (!shown[index]) {
      oldLine += 1;
      newLine += 1;
      index += 1;
      continue;
    }
    let end = index;
    while (end < lines.length && shown[end]) end += 1;
    const hunk = lines.slice(index, end);
    const removed = hunk.filter((line) => line.kind !== "+").length;
    const added = hunk.filter((line) => line.kind !== "-").length;
    out.push(`@@ -${oldLine},${removed} +${newLine},${added} @@`);
    for (const line of hunk) out.push(`${line.kind}${line.text}`);
    oldLine += removed;
    newLine += added;
    index = end;
  }
  return out;
}
