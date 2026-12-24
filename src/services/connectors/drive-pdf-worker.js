import { parentPort, workerData } from "node:worker_threads";
import { inflateSync } from "node:zlib";
import { PDFArray, PDFDocument, PDFName, PDFRawStream, PDFRef } from "pdf-lib";

const MAX_PDF_BYTES = 5 * 1024 * 1024;
const MAX_PDF_PAGES = 500;
const MAX_PDF_INFLATED_BYTES = 10 * 1024 * 1024;
const DEFAULT_READ_CHARS = 16_000;
const MAX_READ_CHARS = 2_000_000;

function sanitizeControlChars(value, { preserveNewlines = true } = {}) {
  const str = String(value ?? "");
  if (preserveNewlines) {
    return str.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
  }
  return str.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
}

function clampInt(raw, fallback, min, max) {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(num)));
}

function decodePdfLiteralString(streamText, startIndex) {
  let out = "";
  let depth = 1;
  let i = startIndex + 1;
  while (i < streamText.length && depth > 0) {
    const ch = streamText[i];
    if (ch === "\\") {
      i += 1;
      if (i >= streamText.length) break;
      const esc = streamText[i];
      if (esc === "n") out += "\n";
      else if (esc === "r") out += "\r";
      else if (esc === "t") out += "\t";
      else if (esc === "b") out += "\b";
      else if (esc === "f") out += "\f";
      else if (esc === "(" || esc === ")" || esc === "\\") out += esc;
      else if (esc === "\r") {
        if (streamText[i + 1] === "\n") i += 1;
      } else if (esc === "\n") {
        // Line continuation
      } else if (/[0-7]/.test(esc)) {
        let octal = esc;
        if (i + 1 < streamText.length && /[0-7]/.test(streamText[i + 1])) {
          octal += streamText[i + 1];
          i += 1;
        }
        if (i + 1 < streamText.length && /[0-7]/.test(streamText[i + 1])) {
          octal += streamText[i + 1];
          i += 1;
        }
        out += String.fromCharCode(Number.parseInt(octal, 8) & 0xff);
      } else {
        out += esc;
      }
      i += 1;
      continue;
    }
    if (ch === "(") {
      depth += 1;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === ")") {
      depth -= 1;
      if (depth > 0) out += ch;
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return { text: out, nextIndex: i };
}

function decodePdfHexString(hexContent) {
  const clean = hexContent.replace(/\s+/g, "");
  if (!clean) return "";
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  if (!/^[0-9A-Fa-f]*$/.test(padded)) return "";
  const bytes = Buffer.from(padded, "hex");
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return out;
  }
  return bytes.toString("latin1");
}

function extractTextFromContentStream(streamBytes) {
  const content = Buffer.from(streamBytes).toString("latin1");
  const fragments = [];
  let inTextObject = false;
  let i = 0;

  const isDelimOrSpace = (ch) => !ch || /[\s()<>[\]{}/%]/.test(ch);

  while (i < content.length) {
    const ch = content[i];
    if (ch === "%") {
      while (i < content.length && content[i] !== "\n" && content[i] !== "\r") i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "B" && content[i + 1] === "T" && isDelimOrSpace(content[i + 2])) {
      inTextObject = true;
      i += 2;
      continue;
    }
    if (ch === "E" && content[i + 1] === "T" && isDelimOrSpace(content[i + 2])) {
      if (inTextObject && fragments.length > 0 && fragments[fragments.length - 1] !== "\n") {
        fragments.push("\n");
      }
      inTextObject = false;
      i += 2;
      continue;
    }
    if (!inTextObject) {
      if (ch === "(") {
        const res = decodePdfLiteralString(content, i);
        i = res.nextIndex;
        continue;
      }
      if (ch === "<" && content[i + 1] !== "<") {
        const end = content.indexOf(">", i + 1);
        i = end === -1 ? content.length : end + 1;
        continue;
      }
      i += 1;
      continue;
    }

    if (ch === "[") {
      i += 1;
      const arrParts = [];
      while (i < content.length && content[i] !== "]") {
        const c = content[i];
        if (c === "(") {
          const decoded = decodePdfLiteralString(content, i);
          arrParts.push(decoded.text);
          i = decoded.nextIndex;
        } else if (c === "<" && content[i + 1] !== "<") {
          const end = content.indexOf(">", i + 1);
          if (end === -1) break;
          arrParts.push(decodePdfHexString(content.slice(i + 1, end)));
          i = end + 1;
        } else if (c === "-" || /[0-9.]/.test(c)) {
          let numStr = "";
          while (i < content.length && /[-0-9.]/.test(content[i])) {
            numStr += content[i];
            i += 1;
          }
          const kerning = Number(numStr);
          if (Number.isFinite(kerning) && kerning < -180) {
            arrParts.push(" ");
          }
        } else {
          i += 1;
        }
      }
      if (i < content.length && content[i] === "]") i += 1;
      while (i < content.length && /\s/.test(content[i])) i += 1;
      if (content[i] === "T" && content[i + 1] === "J" && isDelimOrSpace(content[i + 2])) {
        const joined = arrParts.join("");
        if (joined) fragments.push(joined);
        i += 2;
      }
      continue;
    }

    if (ch === "(") {
      const decoded = decodePdfLiteralString(content, i);
      i = decoded.nextIndex;
      while (i < content.length && /\s/.test(content[i])) i += 1;
      if (content[i] === "T" && content[i + 1] === "j" && isDelimOrSpace(content[i + 2])) {
        if (decoded.text) fragments.push(decoded.text);
        i += 2;
      } else if (content[i] === "'" || content[i] === "\"") {
        fragments.push("\n");
        if (decoded.text) fragments.push(decoded.text);
        i += 1;
      }
      continue;
    }

    if (ch === "<" && content[i + 1] !== "<") {
      const end = content.indexOf(">", i + 1);
      if (end === -1) break;
      const decodedText = decodePdfHexString(content.slice(i + 1, end));
      i = end + 1;
      while (i < content.length && /\s/.test(content[i])) i += 1;
      if (content[i] === "T" && content[i + 1] === "j" && isDelimOrSpace(content[i + 2])) {
        if (decodedText) fragments.push(decodedText);
        i += 2;
      } else if (content[i] === "'" || content[i] === "\"") {
        fragments.push("\n");
        if (decodedText) fragments.push(decodedText);
        i += 1;
      }
      continue;
    }

    if ((ch === "T" && (content[i + 1] === "d" || content[i + 1] === "D" || content[i + 1] === "*")) && isDelimOrSpace(content[i + 2])) {
      if (fragments.length > 0 && fragments[fragments.length - 1] !== "\n") {
        fragments.push("\n");
      }
      i += 2;
      continue;
    }

    i += 1;
  }

  return fragments.join(" ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function resolveStreamFilterNames(stream, context) {
  const filterEntry = stream?.dict?.get?.(PDFName.of("Filter"));
  if (!filterEntry) return [];
  const resolved = filterEntry instanceof PDFRef ? context.lookup(filterEntry) : filterEntry;
  if (resolved instanceof PDFName) return [resolved.decodeText()];
  if (resolved instanceof PDFArray) {
    const names = [];
    for (let i = 0; i < resolved.size(); i += 1) {
      const item = resolved.lookup(i);
      if (item instanceof PDFName) names.push(item.decodeText());
      else return null;
    }
    return names;
  }
  return null;
}

function workerError(message, code, status) {
  return Object.assign(new Error(message), { code, status });
}

async function runExtraction() {
  const {
    bytes,
    maxChars = DEFAULT_READ_CHARS,
    maxInflatedBytes = MAX_PDF_INFLATED_BYTES,
    progressive = false,
  } = workerData || {};
  const pdfBytes = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  const inflatedLimit = clampInt(maxInflatedBytes, MAX_PDF_INFLATED_BYTES, 1024, MAX_PDF_INFLATED_BYTES);

  if (pdfBytes.length > MAX_PDF_BYTES) {
    throw workerError("File exceeds maximum allowed size", "FILE_TOO_LARGE", 413);
  }
  if (pdfBytes.length < 5 || pdfBytes.subarray(0, 5).toString("ascii") !== "%PDF-") {
    throw workerError("Unsupported or invalid PDF file", "UNSUPPORTED_FILE_TYPE", 415);
  }

  let doc;
  try {
    doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true, updateMetadata: false });
  } catch {
    throw workerError("Unsupported or invalid PDF file", "UNSUPPORTED_FILE_TYPE", 415);
  }

  if (doc.isEncrypted) {
    throw workerError("Encrypted PDF files are not supported", "UNSUPPORTED_FILE_TYPE", 415);
  }

  const safeMaxChars = clampInt(maxChars, DEFAULT_READ_CHARS, 200, MAX_READ_CHARS);
  const pages = doc.getPages();
  const pageCount = pages.length;
  const pagesToInspect = pages.slice(0, MAX_PDF_PAGES);
  const pageTexts = [];
  let totalInflated = 0;
  const context = doc.context;

  for (const page of pagesToInspect) {
    const contentsEntry = page.node?.get?.(PDFName.of("Contents"));
    if (!contentsEntry) continue;
    const resolvedContents = contentsEntry instanceof PDFRef ? context.lookup(contentsEntry) : contentsEntry;
    const streams = [];
    if (resolvedContents instanceof PDFRawStream) {
      streams.push(resolvedContents);
    } else if (resolvedContents instanceof PDFArray) {
      for (let i = 0; i < resolvedContents.size(); i += 1) {
        const entry = resolvedContents.lookup(i);
        if (entry instanceof PDFRawStream) streams.push(entry);
      }
    }

    const parts = [];
    for (const stream of streams) {
      const filterNames = resolveStreamFilterNames(stream, context);
      if (filterNames === null) continue;
      const rawBytes = Buffer.from(stream.contents || []);
      let decodedBytes = null;

      if (filterNames.length === 0) {
        totalInflated += rawBytes.byteLength;
        if (totalInflated > inflatedLimit) {
          throw workerError("PDF decompression limit exceeded", "FILE_TOO_LARGE", 413);
        }
        decodedBytes = rawBytes;
      } else if (filterNames.every((name) => name === "FlateDecode")) {
        let current = rawBytes;
        for (const _ of filterNames) {
          const remaining = inflatedLimit - totalInflated;
          if (remaining <= 0) {
            throw workerError("PDF decompression limit exceeded", "FILE_TOO_LARGE", 413);
          }
          try {
            current = inflateSync(current, { maxOutputLength: remaining });
          } catch (err) {
            if (err?.code === "ERR_BUFFER_TOO_LARGE") {
              throw workerError("PDF decompression limit exceeded", "FILE_TOO_LARGE", 413);
            }
            current = null;
            break;
          }
          totalInflated += current.byteLength;
        }
        decodedBytes = current;
      } else {
        continue;
      }

      if (!decodedBytes) continue;
      const extracted = extractTextFromContentStream(decodedBytes);
      if (extracted) parts.push(extracted);
    }

    if (parts.length > 0) pageTexts.push(parts.join("\n"));
    if (!progressive && pageTexts.join("\n\n").length > safeMaxChars + 200) break;
  }

  const combined = sanitizeControlChars(pageTexts.join("\n\n"), { preserveNewlines: true }).trim();
  const progressiveTruncated = combined.length > MAX_READ_CHARS || pageCount > MAX_PDF_PAGES;
  const truncated = !progressive && (combined.length > safeMaxChars || pageCount > MAX_PDF_PAGES);
  return {
    text: progressive
      ? (combined.length > MAX_READ_CHARS ? combined.slice(0, MAX_READ_CHARS) : combined)
      : (truncated ? combined.slice(0, safeMaxChars) : combined),
    truncated: progressive ? progressiveTruncated : truncated,
    pageCount,
  };
}

runExtraction().then(
  (result) => parentPort?.postMessage({ result }),
  (err) => {
    parentPort?.postMessage({
      error: {
        message: typeof err?.message === "string" ? err.message : "PDF extraction failed",
        code: typeof err?.code === "string" ? err.code : "UNSUPPORTED_FILE_TYPE",
        status: Number.isInteger(Number(err?.status)) ? Number(err.status) : 415,
      },
    });
  }
);
