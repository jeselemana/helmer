import { parentPort, workerData } from 'node:worker_threads';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
async function extract() {
  const { extension, bytes } = workerData;
  const buffer = Buffer.from(bytes);
  const zip = await JSZip.loadAsync(buffer, { checkCRC32: true });
  const MAX_TOTAL_INFLATED = 10 * 1024 * 1024;
  const allEntries = Object.values(zip.files);
  for (const entry of allEntries) {
    const normalizedName = String(entry.name || "").replace(/\\/g, "/");
    if (entry.name.includes("\\") || normalizedName.startsWith("/") || normalizedName.split("/").includes("..")) {
      throw new Error("Unsafe Office upload");
    }
    if (extension === "xlsx" && /\.xml/i.test(normalizedName) && !/\.(?:xml|xml\.rels)$/i.test(normalizedName)) {
      throw new Error("Unsafe Office upload");
    }
  }
  const entries = allEntries.filter(entry => !entry.dir);
  if (entries.length > 500) throw new Error("Office upload decompression limit exceeded");
  const contents = new Map();
  let inflatedBytes = 0;
  for (const entry of entries) {
    // Bound every entry: ExcelJS also inflates non-XML media and binary parts.
    const chunks = [];
    await new Promise((resolve, reject) => {
      const stream = entry.nodeStream('nodebuffer');
      stream.on('data', chunk => {
        inflatedBytes += chunk.length;
        if (inflatedBytes > MAX_TOTAL_INFLATED) {
          reject(new Error('Office upload decompression limit exceeded'));
          stream.pause();
          return;
        }
        chunks.push(chunk);
      });
      stream.once('error', reject); stream.once('end', resolve);
    });
    if (!/\.(?:xml|rels|vml)$/i.test(entry.name) && !/\.xml/i.test(entry.name)) continue;
    const text = Buffer.concat(chunks).toString('utf8');
    if (/<!DOCTYPE|<!ENTITY/i.test(text) || XMLValidator.validate(text) !== true) throw new Error("Unsafe Office upload");
    contents.set(entry.name, text);
  }
  let textContent = "";
  const append = value => {
    if (textContent.length + value.length > 200000) throw new Error('Office upload text limit exceeded');
    textContent += value;
  };
  if (extension === "docx") {
    const entry = zip.file("word/document.xml"); if (!entry) throw new Error("Invalid Word upload");
    const parsed = new XMLParser({ ignoreAttributes: false }).parse(contents.get(entry.name));
    const read = value => {
      if (Array.isArray(value)) { value.forEach(read); return; }
      if (!value || typeof value !== "object") return;
      for (const [key, child] of Object.entries(value)) {
        if (key === "w:t") append(`${typeof child === "object" ? child["#text"] || "" : child} `);
        else read(child);
        if (key === "w:p" || key === "w:tr") append("\n");
      }
    };
    read(parsed);
  } else {
    const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(buffer);
    for (const sheet of workbook.worksheets) {
      append(`\nSheet: ${sheet.name}\n`);
      sheet.eachRow(row => {
        const values = row.values;
        if (!Array.isArray(values)) throw new Error("Invalid worksheet row");
        append(values.slice(1).map(value => value && typeof value === "object" ? "formula" in value && value.formula ? `=${value.formula} (result: ${value.result ?? "unknown"})` : "text" in value ? value.text : "richText" in value ? value.richText.map(run => run.text).join("") : "" : value ?? "").join("\t") + "\n");
      });
    }
  }
  if (textContent.length > 200000) throw new Error("Office upload text limit exceeded");

  return textContent;
}
extract().then(textContent => parentPort.postMessage({ textContent }), error => parentPort.postMessage({ error: error.message }));
