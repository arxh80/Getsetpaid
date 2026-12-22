// The production scanner without an antivirus engine (founder Q286): the
// server has no room for ClamAV, so instead of matching signatures this
// refuses the places active content lives in the file types the allowlist
// admits. Images, text and CSV are inert once stored privately and served as
// a download from Storage's own origin; PDFs and Office files are where a
// document can carry code, so those are opened and inspected.
//
//   PDF   any JavaScript, launch, embedded-file, rich-media, XFA, form-submit
//         or additional-action name, in the file's own dictionaries or in an
//         object stream, with #xx name escapes decoded first. An object
//         stream in a filter this cannot read is refused: it could hide them.
//   OOXML an embedded OLE object (where an executable package rides) or an
//         external template, OLE link, frame or sub-document relationship
//         (the remote-template trick). Macros are already refused upstream by
//         the allowlist.
//   any   the EICAR test file, so the quarantine path stays provable.
//
// It runs AFTER sniffAndAllow, so the bytes are already one allowed type. It
// does not catch a malicious image or PDF that exploits a viewer bug with no
// active content: that is what an engine adds, and why ClamAV comes back if
// the host grows (docs/clamav.md).

import { inflateSync } from "node:zlib";
import { readCentralDirectory, readEntry } from "./file-allowlist";
import type { MalwareScanner, ScanResult } from "./malware-scan";

const EICAR_MARKER = "EICAR-STANDARD-" + "ANTIVIRUS-TEST-FILE";

const PDF_ACTIVE =
  /\/(JavaScript|JS|Launch|EmbeddedFiles?|RichMedia|XFA|AA|SubmitForm|ImportData|GoToE)(?![A-Za-z0-9])/;
// Comments and strings are matched so that nothing written inside them reads
// as structure; every other run of characters is one token.
const PDF_TOKEN = /%[^\r\n]*|\(|<<|>>|stream\r?\n|\/?[^\s\x00()<>[\]{}\/%]+|\S/g;
const PDF_OBJECT_HEADER = /\d(?:\s|\x00|%[^\r\n]*[\r\n])+\d+(?:\s|\x00|%[^\r\n]*[\r\n])+obj(?![A-Za-z0-9])/;
const OBJSTM_MAX_BYTES = 16 * 1024 * 1024;

const OOXML_PART_MAX_BYTES = 1024 * 1024;
// A whole start tag, so a ">" inside a quoted value does not end it early.
const XML_TAG = /<(?:[^<>"']|"[^"]*"|'[^']*')*>/g;

const decodeNameEscapes = (text: string) =>
  text.replace(/#([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));

function ascii85(text: string): Buffer {
  const src = text.replace(/\s+/g, "").replace(/^<~/, "").replace(/~>[\s\S]*$/, "").replace(/z/g, "!!!!!");
  const out: number[] = [];
  for (let i = 0; i < src.length; i += 5) {
    const group = src.slice(i, i + 5);
    let n = 0;
    for (const c of group.padEnd(5, "u")) n = n * 85 + (c.charCodeAt(0) - 33);
    const four = [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
    out.push(...four.slice(0, group.length - 1));
  }
  return Buffer.from(out);
}

/** Undo a filter chain this reads (Flate, ASCII85, ASCIIHex); null for any other, or a bad stream. */
function decodeStream(body: Buffer, filters: string[]): Buffer | null {
  let out = body;
  try {
    for (const f of filters) {
      if (f === "FlateDecode") out = inflateSync(out, { maxOutputLength: OBJSTM_MAX_BYTES });
      else if (f === "ASCII85Decode") out = ascii85(out.toString("latin1"));
      else if (f === "ASCIIHexDecode") {
        out = Buffer.from(out.toString("latin1").replace(/>[\s\S]*$/, "").replace(/[^0-9A-Fa-f]/g, ""), "hex");
      } else return null;
    }
  } catch {
    return null;
  }
  return out;
}

/** Index just past the literal string that opens at `open`; parentheses nest and backslash escapes. */
function skipString(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return i + 1;
  }
  return text.length;
}

/**
 * The stream keywords of the file, each with the tokens of its dictionary: a
 * `stream` that follows `>>`, outside any comment or string.
 */
function* pdfStreams(text: string): Generator<{ keyword: number; start: number; end: number; dict: string }> {
  const token = new RegExp(PDF_TOKEN);
  let dict: string[] = [];
  let previous = "";
  for (let m = token.exec(text); m; m = token.exec(text)) {
    const t = m[0];
    if (t[0] === "%") continue;
    if (t === "(") token.lastIndex = skipString(text, m.index);
    else if (t === "obj") dict = [];
    else if (t.startsWith("stream") && t.length > 6 && previous === ">>") {
      const start = token.lastIndex;
      const end = text.indexOf("endstream", start);
      yield { keyword: m.index, start, end, dict: decodeNameEscapes(dict.join(" ")) };
      if (end < 0) return;
      token.lastIndex = end + "endstream".length;
      dict = [];
    } else dict.push(t);
    previous = t;
  }
}

/** The filter names of an object stream; null if they cannot be read from its own dictionary. */
function objectStreamFilters(dict: string): string[] | null {
  // Predictor-coded or indirectly described data would be searched still encoded.
  if (/\/Predictor (?!1(?!\d))|\/(?:DecodeParms|DP) (?:\[ )?\d/.test(dict)) return null;
  const key = dict.match(/\/(?:Filter|F)(?![A-Za-z0-9])(?: (\[[^\]]*\]|\/[A-Za-z0-9]+))?/);
  if (!key) return [];
  if (!key[1] || /\d /.test(key[1].replace(/\/[A-Za-z0-9]+/g, ""))) return null;
  return [...key[1].matchAll(/\/([A-Za-z0-9]+)/g)].map((f) => f[1]);
}

/**
 * Actions are PDF dictionaries, so they live in the file's plain text or
 * inside an object stream (/ObjStm), never in a page, font or image stream,
 * whose bytes would match an action name by chance. So those are the only
 * two places searched, plus any stream body that holds object headers, since a
 * reader can address an object wherever it sits in the file.
 */
function inspectPdf(buf: Buffer): ScanResult {
  const text = buf.toString("latin1");
  let outside = "";
  let from = 0;
  for (const { keyword, start, end, dict } of pdfStreams(text)) {
    if (end < 0) return "error";
    const body = text.slice(start, end);
    outside += text.slice(from, keyword) + (PDF_OBJECT_HEADER.test(body) ? body : "");
    from = end + "endstream".length;
    // /First with /N marks an object stream even where /Type is left out.
    if (!/\/ObjStm(?![A-Za-z0-9])/.test(dict) && !(/\/First /.test(dict) && /\/N /.test(dict))) continue;
    const filters = objectStreamFilters(dict);
    const decoded = filters && decodeStream(buf.subarray(start, end), filters);
    if (!decoded) return "error";
    if (PDF_ACTIVE.test(decodeNameEscapes(decoded.toString("latin1")))) return "infected";
  }
  outside += text.slice(from);
  return PDF_ACTIVE.test(decodeNameEscapes(outside)) ? "infected" : "clean";
}

const xmlText = (b: Buffer): string =>
  b[0] === 0xff && b[1] === 0xfe
    ? b.toString("utf16le")
    : b[0] === 0xfe && b[1] === 0xff
      ? Buffer.from(b.subarray(0, b.length & ~1)).swap16().toString("utf16le")
      : b.toString("utf8");

const decodeCharRefs = (text: string) =>
  text.replace(/&#(x?)([0-9A-Fa-f]+);/g, (ref, x: string, digits: string) => {
    const code = parseInt(digits, x ? 16 : 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : ref;
  });

const XML_ATTRIBUTE = /\s([^\s=<>"'\/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** A tag's attributes, in either quote style, with character references decoded. */
function attributes(tag: string): Map<string, string> {
  return new Map([...tag.matchAll(XML_ATTRIBUTE)].map((m) => [m[1], decodeCharRefs(m[2] ?? m[3])]));
}

/** An embedded OLE object, or an external template, frame or sub-document. */
function hasRiskyRelationship(xml: string): boolean {
  return (xml.match(XML_TAG) ?? []).some((tag) => {
    const attrs = attributes(tag);
    const kind = attrs.get("Type")?.split("/").pop();
    if (kind === "oleObject") return true;
    return (
      (kind === "attachedTemplate" || kind === "frame" || kind === "subDocument") &&
      attrs.get("TargetMode") === "External"
    );
  });
}

function inspectOoxml(bytes: Uint8Array): ScanResult {
  const entries = readCentralDirectory(bytes);
  if (!entries) return "error";
  for (const e of entries) {
    const name = e.name.toLowerCase();
    if (/(^|\/)embeddings\/.*\.bin$/.test(name) || /oleobject\d*\.bin$/.test(name)) return "infected";
    if (name.endsWith(".rels")) {
      const xml = readEntry(bytes, e, OOXML_PART_MAX_BYTES);
      if (!xml) return "error";
      if (hasRiskyRelationship(xmlText(xml))) return "infected";
    }
  }
  return "clean";
}

export class StructuralScanner implements MalwareScanner {
  async scan({ bytes }: { bytes: Uint8Array }): Promise<ScanResult> {
    const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (buf.toString("latin1").includes(EICAR_MARKER)) return "infected";
    if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return inspectPdf(buf);
    if (buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50) return inspectOoxml(bytes);
    return "clean";
  }
}
