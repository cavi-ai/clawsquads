
/** Deterministic PRNG (mulberry32): the same seed always yields the same sequence of rnd() values. */
export function matrixSeededRandom(seed) {
  var a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    var t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** A stable 32-bit seed for a string (a body id), so a body keeps the same glyph cluster. */
export function matrixHash(text) {
  var h = 2166136261;
  var s = String(text);
  for (var i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
/** One glyph: ten digits and the 56 half-width katakana (U+FF66..U+FF9D). */
function matrixGlyphAt(rnd) {
  var i = Math.floor(rnd() * 66);
  return i < 10 ? String.fromCharCode(48 + i) : String.fromCharCode(0xff66 + i - 10);
}
/** Rain columns for a canvas: one per 16 px of width (at most 160), each starting up to a screen above
 * the top, stepping one 16 px row every 1 to 3 ticks, and carrying the glyph at its head. */
export function matrixRainColumns(width, height, rnd) {
  var slots = Math.min(160, Math.max(0, Math.floor(width / 16)));
  var rows = Math.max(1, Math.ceil(height / 16));
  var cols = [];
  for (var i = 0; i < slots; i++) cols.push({ x: i * 16, row: -1 - Math.floor(rnd() * rows), every: 1 + Math.floor(rnd() * 3), tick: 0, ch: matrixGlyphAt(rnd) });
  return cols;
}
/** One tick of the rain. A column whose turn it is steps one row down with a new glyph; a column past
 * the last row restarts above the top. Returns what to paint: the glyph a head just left (head false),
 * then the new head (head true), each at its column's x and its row's y. */
export function matrixRainStep(cols, rows, rnd) {
  var draws = [];
  for (var i = 0; i < cols.length; i++) {
    var col = cols[i];
    col.tick += 1;
    if (col.tick < col.every) continue;
    col.tick = 0;
    if (col.row >= 0 && col.row < rows) draws.push({ x: col.x, y: col.row * 16, ch: col.ch, head: false });
    col.row += 1;
    if (col.row >= rows) {
      col.row = -1 - Math.floor(rnd() * rows * 0.5);
      col.every = 1 + Math.floor(rnd() * 3);
      continue;
    }
    col.ch = matrixGlyphAt(rnd);
    if (col.row >= 0) draws.push({ x: col.x, y: col.row * 16, ch: col.ch, head: true });
  }
  return draws;
}
/** Up to two capital letters for a label: the first letter of its first two words, or the first two
 * letters of its only word; "?" for a label with no letter or digit. */
export function matrixInitials(label) {
  var words = String(label || "").replace(/[^A-Za-z0-9]+/g, " ").trim().split(" ");
  if (!words[0]) return "?";
  return (words.length > 1 ? words[0].charAt(0) + words[1].charAt(0) : words[0].slice(0, 2)).toUpperCase();
}
/** The glyphs that draw one body: 3 + 3*sqrt(size) of them (3..40), each at a unit-disc offset
 * (ox, oy) the caller scales by the body's pixel radius. */
export function matrixCluster(size, rnd) {
  var n = Math.max(3, Math.min(40, Math.round(3 + 3 * Math.sqrt(Math.max(1, size || 1)))));
  var out = [];
  for (var i = 0; i < n; i++) {
    var angle = rnd() * Math.PI * 2;
    var rad = Math.sqrt(rnd());
    out.push({ ch: matrixGlyphAt(rnd), ox: Math.cos(angle) * rad, oy: Math.sin(angle) * rad });
  }
  return out;
}
/** The text as it shows elapsedMs into a 500 ms decrypt: characters left of the resolve point are
 * final, the rest (whitespace kept) are random glyphs; at 500 ms the text is returned as is. */
export function matrixDecryptFrame(text, elapsedMs, rnd) {
  var s = String(text);
  if (elapsedMs >= 500) return s;
  var resolved = Math.floor((Math.max(0, elapsedMs) / 500) * s.length);
  var out = s.slice(0, resolved);
  for (var i = resolved; i < s.length; i++) out += /\s/.test(s.charAt(i)) ? s.charAt(i) : matrixGlyphAt(rnd);
  return out;
}
/** The still glyph field for reduced motion: about 5% of the 16 px grid cells, at most 400. */
export function matrixStaticField(width, height, rnd) {
  var cols = Math.max(0, Math.floor(width / 16));
  var rows = Math.max(0, Math.floor(height / 16));
  var n = Math.min(400, Math.floor(cols * rows * 0.05));
  var out = [];
  for (var i = 0; i < n; i++) out.push({ x: Math.floor(rnd() * cols) * 16, y: (Math.floor(rnd() * rows) + 1) * 16, ch: matrixGlyphAt(rnd) });
  return out;
}
