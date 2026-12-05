import PDFDocument from "pdfkit";
import { createPdfTypography } from "./pdf-typography.js";

const MARGIN = 52;
const COLUMN_PAD = 8;
const ROW_PAD = 7;
const INK = "#171C24";
const SECONDARY = "#4B5563";
const NAVY = "#172B46";
const RULE = "#CFD5DC";
const PANEL = "#F2F4F6";

const type = (size, leading, weight = "regular", color = INK) => ({ size, leading, weight, color });
const labelStyle = type(9, 13, "semibold", SECONDARY);
const noteStyle = type(9, 13, "regular", SECONDARY);
const headings = [type(19, 26, "bold", NAVY), type(14, 20, "semibold"), type(11, 16, "semibold")];
const hasText = value => Boolean(value?.trim());

export function pdfCitationUrl(value) {
  try {
    const url = new URL(value);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password && url.href.length <= 2000) return url;
  } catch {}
  return null;
}

export function artifactPdfReport(spec) {
  const title = spec.title;
  const hasAzerbaijani = /[əƏğĞşŞıİçÇöÖüÜ]|\b(?:hesabat|mənbələr|xülasə|araşdırma)\b/i.test(`${spec.header} ${title}`);
  return {
    title, header: spec.header, footer: spec.footer, fontSize: spec.fontSize,
    blocks: [
      ...spec.units.flatMap(section => [
        ...(section.pageBreak ? [{ kind: "break" }] : []),
        ...(hasText(section.heading) ? [{ kind: "heading", value: section.heading, level: section.level }] : []),
        ...section.paragraphs.map(value => ({ kind: "text", value })),
        ...section.lists.map(list => ({ kind: "list", ...list })),
        ...section.tables.map(table => ({ kind: "table", ...table, visualize: true })),
      ]),
      ...(spec.citations.some(cite => pdfCitationUrl(cite.url)) ? [
        { kind: "heading", value: hasAzerbaijani ? "Mənbələr" : "Sources", level: 2 },
        ...spec.citations.map(cite => ({ kind: "source", ...cite })),
      ] : []),
    ],
  };
}

const numericCell = /^([+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+))(?:\s*(%|₼|€|\$|AZN|EUR|USD))?$/u;

function comparisonData(table) {
  if (!table.visualize || table.headers.length !== 2 || table.rows.length < 3 || table.rows.length > 8 || !table.headers.every(hasText)) return null;
  if (/^(?:#|id|code|index|rank|year|il|kod|sıra|identifikator)$/iu.test(table.headers[1].trim())) return null;
  const entries = [];
  for (const [label, display] of table.rows) {
    if (!hasText(label) || label.length > 30 || display.length > 18 || /\n/.test(label)) return null;
    const match = display.trim().match(numericCell);
    // A three-digit comma group could be either a decimal or thousands separator.
    if (!match || /,\d{3}$/.test(match[1])) return null;
    const value = Number(match[1].replace(",", "."));
    if (!Number.isFinite(value)) return null;
    entries.push({ label, display, value, unit: match[2] || "" });
  }
  if (new Set(entries.map(entry => entry.unit)).size > 1 || new Set(entries.map(entry => entry.label)).size !== entries.length ||
      new Set(entries.map(entry => entry.value)).size < 2) return null;
  return entries;
}

function createLayout(doc, report) {
  const typography = createPdfTypography(doc);
  const width = doc.page.width - 2 * MARGIN;
  const right = MARGIN + width;
  const body = type(report.fontSize, Math.ceil(report.fontSize * 1.48));
  const lead = type(Math.max(body.size + 1, 12), Math.max(body.leading + 2, 19), "regular", SECONDARY);
  const detailLabel = type(10, body.leading, "semibold", SECONDARY);
  const detailWidth = 115;
  const cellStyle = type(Math.min(10, body.size - 0.5), 14);
  const tableLabel = type(cellStyle.size, 14, "semibold", NAVY);
  const header = hasText(report.header) && report.header.trim() !== "Helmer" ? typography.wrap(report.header, width - 124, labelStyle) : [];
  const footer = typography.wrap(hasText(report.footer) ? report.footer : "Helmer", width - 95, noteStyle);
  const pageTop = Math.max(80, 52 + header.length * labelStyle.leading);
  const pageBottom = doc.page.height - Math.max(56, 37 + footer.length * noteStyle.leading);
  const pageHeight = pageBottom - pageTop;
  const root = doc.struct("Document");
  doc.addStructure(root);
  let y = pageTop;

  function structure(parent, tag, options) {
    const child = doc.struct(tag, options);
    parent.add(child);
    return child;
  }

  function marked(tag, callback) {
    doc.markContent("Artifact", { type: tag });
    callback();
    doc.endMarkedContent();
  }

  function rule(top, color = RULE, weight = 0.55, left = MARGIN, end = right) {
    doc.lineWidth(weight).strokeColor(color).moveTo(left, top).lineTo(end, top).stroke();
  }

  function nextPage() {
    if (y === pageTop) return;
    doc.addPage();
    y = pageTop;
  }

  function keep(height) {
    if (y + height > pageBottom) nextPage();
  }

  function drawLines(lines, x, start, available, style, options) {
    for (const [index, line] of lines.entries()) typography.paint(line, x, start + index * style.leading, available, style, options);
  }

  function textBlock(value, { style = body, gap = 8, indent = 0, tag = "P", parent = root, marker, startOnLeft = false, link } = {}) {
    if (!hasText(value)) return;
    const available = width - indent;
    const lines = typography.wrap(value, available, style);
    let node;
    const rtlList = marker && lines[0]?.rightToLeft;
    const x = rtlList ? MARGIN : MARGIN + indent;
    if (marker) keep(Math.min(lines.length, 2) * style.leading);
    for (let line = 0; line < lines.length;) {
      const remaining = lines.length - line;
      const slots = Math.floor((pageBottom - y) / style.leading);
      if (slots <= 0 || (remaining > 1 && slots === 1)) {
        nextPage();
        continue;
      }
      let count = Math.min(remaining, slots);
      if (remaining - count === 1 && count > 2) count--;
      if (marker && line === 0) {
        const mark = typography.wrap(marker, indent || 18, labelStyle)[0];
        const markerX = rtlList ? right - indent + 4 : MARGIN;
        const label = structure(parent, "Lbl");
        label.add(() => typography.paint(mark, markerX, y, indent - 4, labelStyle));
        label.end();
      }
      node ??= structure(parent, tag);
      node.add(() => drawLines(lines.slice(line, line + count), x, y, available, style, { align: startOnLeft ? "left" : undefined, link }));
      y += count * style.leading;
      line += count;
    }
    node.end();
    y = Math.min(pageBottom, y + gap);
  }

  function paragraphKeep(value, style = body, indent = 0) {
    const lines = typography.wrap(value, width - indent, style);
    return Math.min(2, lines.length) * style.leading;
  }

  function tableLayout(table) {
    const count = table.headers.length;
    const compact = count >= 8;
    const pad = compact ? 4 : COLUMN_PAD;
    const rowStyle = compact ? type(9, 13) : cellStyle;
    const headerStyle = compact ? type(8, 11, "semibold", NAVY) : tableLabel;
    const numeric = table.headers.map((_, index) => table.rows.length > 0 &&
      table.rows.every(row => !hasText(row[index]) || numericCell.test(row[index].trim())) &&
      table.rows.some(row => hasText(row[index])));
    const weights = table.headers.map((header, index) => {
      const samples = [header, ...table.rows.map(row => row[index])];
      const lengths = samples.map(value => value.length).sort((a, b) => a - b);
      const typical = Math.max(Math.min(45, header.length), Math.min(100, lengths[Math.floor(lengths.length * 0.75)]));
      const longest = lengths.at(-1);
      const length = longest >= 300 ? Math.max(typical, Math.min(650, longest)) : typical;
      return numeric[index] ? Math.min(4, Math.sqrt(length || 1)) : Math.max(3, Math.sqrt(length || 1));
    });
    const weightTotal = weights.reduce((total, weight) => total + weight, 0);
    const minWidth = compact ? Math.min(34, width / count) : Math.min(57, width / count * 0.78);
    let x = MARGIN;
    const columns = weights.map((weight, index) => {
      const size = minWidth + (width - minWidth * count) * weight / weightTotal;
      const column = { x, size, align: numeric[index] ? "right" : undefined };
      x += size;
      return column;
    });
    const prepare = (row, style) => row.map((value, index) => typography.wrap(value, columns[index].size - 2 * pad, style));
    const maxLines = cells => Math.max(...cells.map(lines => lines.length));
    const headerCells = prepare(table.headers, headerStyle);
    const headerLines = maxLines(headerCells);
    const headerHeight = 2 * ROW_PAD + headerLines * headerStyle.leading;
    const height = lines => 2 * ROW_PAD + lines * rowStyle.leading;
    const rows = table.rows.map(row => prepare(row, rowStyle));
    return { columns, headerCells, headerLines, headerHeight, rows, maxLines, height, pad, rowStyle, headerStyle };
  }

  function tableStart(layout) {
    const { headerHeight, rows, height, maxLines, rowStyle } = layout;
    const freshRows = Math.floor((pageHeight - headerHeight - 2 * ROW_PAD) / rowStyle.leading);
    const firstLines = rows.length ? maxLines(rows[0]) : 0;
    const firstPart = firstLines > freshRows - 5 ? Math.min(firstLines, 2) : firstLines;
    return { freshRows, firstLines, firstPart, start: headerHeight + (rows.length ? height(firstPart) : 0) };
  }

  function drawTable(layout) {
    const { columns, headerCells, headerLines, headerHeight, rows, maxLines, height, pad, rowStyle, headerStyle } = layout;
    const { freshRows: rowCapacity, firstLines, firstPart, start } = tableStart(layout);
    if (headerHeight > pageHeight || (rows.length && rowCapacity < 1)) throw new Error("PDF table header exceeds the page");
    const tableNode = structure(root, "Table");

    function rowNodes(cells, tag) {
      const rowNode = structure(tableNode, "TR");
      return cells.map(() => structure(rowNode, tag, tag === "TH" ? { scope: "Column" } : undefined));
    }

    function fragment(cells, nodes, offset, count, isHeader) {
      const h = isHeader ? headerHeight : height(count);
      const style = isHeader ? headerStyle : rowStyle;
      marked("Layout", () => {
        if (isHeader) doc.rect(MARGIN, y, width, h).fill(PANEL);
        rule(y + h, isHeader ? RULE : "#E2E6EA");
      });
      for (const [index, lines] of cells.entries()) {
        const column = columns[index];
        const paint = () => drawLines(lines.slice(offset, offset + count), column.x + pad, y + ROW_PAD,
          column.size - 2 * pad, style, { align: column.align });
        if (nodes) nodes[index].add(paint);
        else marked("Layout", paint);
        if (offset && index === 0 && lines.length === 1 && lines[0].width) {
          marked("Layout", () => typography.paint(lines[0], column.x + pad, y + ROW_PAD,
            column.size - 2 * pad, { ...style, color: SECONDARY }, { align: column.align }));
        }
      }
      y += h;
    }

    keep(start);
    fragment(headerCells, rowNodes(headerCells, "TH"), 0, headerLines, true);
    for (const [index, cells] of rows.entries()) {
      const nodes = rowNodes(cells, "TD");
      const total = maxLines(cells);
      for (let offset = 0; offset < total;) {
        const remaining = total - offset;
        let room = Math.floor((pageBottom - y - 2 * ROW_PAD) / rowStyle.leading);
        const minimum = index === 0 && offset === 0 && firstPart < firstLines
          ? firstPart : Math.min(remaining, rowCapacity);
        if (room < minimum) {
          nextPage();
          fragment(headerCells, null, 0, headerLines, true);
          room = rowCapacity;
        }
        let count = Math.min(remaining, room);
        if (remaining - count === 1 && count > 2) count--;
        fragment(cells, nodes, offset, count, false);
        offset += count;
      }
      nodes.forEach(node => node.end());
    }
    tableNode.end();
    y = Math.min(pageBottom, y + 13);
  }

  function drawComparison(table, entries) {
    const chartHeading = typography.wrap(table.headers[1], width, labelStyle);
    const rowHeight = 22;
    const chartHeight = chartHeading.length * labelStyle.leading + 15 + entries.length * rowHeight + 9;
    // For longer report pages, prioritize the primary data and avoid an isolated duplicate chart.
    if (y + chartHeight > pageBottom) return;
    const labels = entries.map(entry => typography.wrap(entry.label, 140, noteStyle));
    if (labels.some(lines => lines.length > 1)) return;
    const values = entries.map(entry => typography.wrap(entry.display, 82, labelStyle)[0]);
    const plotLeft = MARGIN + Math.max(...labels.map(([line]) => line.width)) + 18;
    const plotRight = right - Math.max(...values.map(line => line.width)) - 18;
    const range = Math.max(...entries.map(entry => Math.abs(entry.value)));
    const lower = Math.min(0, ...entries.map(entry => entry.value / range));
    const upper = Math.max(0, ...entries.map(entry => entry.value / range));
    const position = value => plotLeft + (value / range - lower) / (upper - lower) * (plotRight - plotLeft);
    const zero = position(0);
    // The chart repeats the exact values of the tagged table immediately above.
    marked("Layout", () => {
      rule(y, RULE, 0.55);
      drawLines(chartHeading, MARGIN, y + 8, width, labelStyle);
      const plotTop = y + chartHeading.length * labelStyle.leading + 15;
      doc.lineWidth(0.6).strokeColor(RULE).moveTo(zero, plotTop).lineTo(zero, plotTop + entries.length * rowHeight).stroke();
      entries.forEach(({ value }, index) => {
        const top = plotTop + index * rowHeight;
        const end = position(value);
        typography.paint(labels[index][0], MARGIN, top + 6, plotLeft - MARGIN - 12, noteStyle);
        if (value !== 0) doc.rect(Math.min(zero, end), top + 8, Math.abs(end - zero), 9).fill(value < 0 ? "#657387" : NAVY);
        typography.paint(values[index], plotRight + 12, top + 6, right - plotRight - 12, labelStyle, { align: "right" });
      });
    });
    y += chartHeight;
  }

  function drawList(block) {
    const list = structure(root, "L");
    for (const [index, value] of block.items.entries()) {
      if (!hasText(value)) continue;
      const item = structure(list, "LI");
      textBlock(value, { gap: 4, indent: 23, tag: "LBody", parent: item, marker: block.ordered ? `${index + 1}.` : "•" });
      item.end();
    }
    list.end();
    y = Math.min(pageBottom, y + 5);
  }

  function sourceColumns(block) {
    const nameWidth = width * 0.41;
    const urlWidth = width - nameWidth - 14;
    const names = typography.wrap(block.title, nameWidth, tableLabel);
    const urls = typography.wrap(block.url, urlWidth, noteStyle);
    return names.length === 1 && urls.length === 1 ? { names, urls, nameWidth, urlWidth } : null;
  }

  function drawSource(block) {
    const url = pdfCitationUrl(block.url);
    if (!url) return;
    const link = url.protocol === "https:" ? url.href : undefined;
    const columns = sourceColumns(block);
    if (columns) {
      keep(tableLabel.leading);
      const node = structure(root, "P");
      node.add(() => {
        drawLines(columns.names, MARGIN, y, columns.nameWidth, tableLabel);
        drawLines(columns.urls, right - columns.urlWidth, y, columns.urlWidth, noteStyle, { link, align: "left" });
      });
      node.end();
      y = Math.min(pageBottom, y + tableLabel.leading + 7);
      return;
    }
    keep(paragraphKeep(block.title, tableLabel) + noteStyle.leading);
    textBlock(block.title, { style: tableLabel, gap: 1 });
    textBlock(block.url, { style: noteStyle, gap: 8, startOnLeft: true, link });
  }

  function drawDetail(block) {
    const labels = typography.wrap(block.label, detailWidth - 13, detailLabel);
    const values = typography.wrap(block.value, width - detailWidth, body);
    const lines = Math.max(labels.length, values.length);
    if (lines > 5) {
      textBlock(block.label, { style: detailLabel, gap: 1 });
      textBlock(block.value);
      return;
    }
    keep(lines * body.leading);
    const item = structure(root, "P");
    item.add(() => {
      drawLines(labels, MARGIN, y, detailWidth - 13, detailLabel);
      drawLines(values, MARGIN + detailWidth, y, width - detailWidth, body);
    });
    item.end();
    y = Math.min(pageBottom, y + lines * body.leading + 6);
  }

  function minimumContent(block) {
    if (!block || block.kind === "break") return 0;
    if (block.kind === "table") return tableStart(block.layout).start;
    if (block.kind === "list") return paragraphKeep(block.items.find(hasText) || "", body, 23);
    if (block.kind === "source") return sourceColumns(block) ? tableLabel.leading : paragraphKeep(block.title, tableLabel) + noteStyle.leading;
    if (block.kind === "detail") return paragraphKeep(block.value, body, detailWidth);
    if (block.kind === "stage") return stageKeepHeight(block);
    if (block.kind === "heading") return paragraphKeep(block.value, headings[block.level - 1]) + 7;
    return paragraphKeep(block.value, block.kind === "lead" ? lead : body);
  }

  function drawHeading(block, following) {
    const style = headings[block.level - 1];
    const height = typography.wrap(block.value, width, style).length * style.leading;
    const major = block.level === 1;
    keep(height + (major ? 27 : 9) + following);
    if (y > pageTop) {
      y += major ? 11 : 4;
      if (major) {
        marked("Layout", () => rule(y, RULE, 0.7));
        y += 8;
      }
    }
    textBlock(block.value, { style, gap: major ? 8 : 5, tag: `H${block.level + 1}` });
  }

  function stageKeepHeight(block) {
    const top = labelStyle.leading + 7 + typography.wrap(block.value, width - 25, headings[1]).length * headings[1].leading;
    const actions = block.actions.reduce((height, action) =>
      height + typography.wrap(action, width - 23, body).length * body.leading + 4, 5);
    const outcome = block.outcome ? Math.max(typography.wrap(block.outcome, width - detailWidth, body).length,
      typography.wrap(block.outcomeLabel, detailWidth - 13, detailLabel).length) * body.leading + 6 : 0;
    const height = top + actions + outcome + 6;
    return height <= pageHeight * 0.37 ? height : top + paragraphKeep(block.actions[0] || "", body, 23);
  }

  function drawStage(block) {
    const indent = 25;
    keep(stageKeepHeight(block));
    const dotX = MARGIN + 5;
    marked("Layout", () => {
      doc.circle(dotX, y + 7, 3).fill(NAVY);
      doc.lineWidth(0.6).strokeColor(RULE).moveTo(dotX, y + 13).lineTo(dotX, y + 32).stroke();
    });
    textBlock(block.label, { style: labelStyle, gap: 1, indent });
    textBlock(block.value, { style: headings[1], gap: 6, indent, tag: "H3" });
    drawList({ items: block.actions, ordered: true });
    if (block.outcome) drawDetail({ label: block.outcomeLabel, value: block.outcome });
    y = Math.min(pageBottom, y + 6);
  }

  function paintChrome() {
    const { start, count } = doc.bufferedPageRange();
    const brandStyle = type(15, 19, "bold");
    const wordmark = typography.wrap("Helmer", 112, brandStyle);
    for (let page = start; page < start + count; page++) {
      doc.switchToPage(page);
      marked("Pagination", () => {
        drawLines(wordmark, MARGIN, 30, 112, brandStyle);
        drawLines(header, MARGIN + 124, 33, width - 124, labelStyle, { align: "right" });
        rule(pageTop - 21, page === 0 ? NAVY : RULE, page === 0 ? 1.05 : 0.55);
        const footerTop = pageBottom + 21;
        rule(footerTop - 8);
        drawLines(footer, MARGIN, footerTop, width - 95, noteStyle);
        const number = typography.wrap(`${page + 1} / ${count}`, 87, labelStyle);
        drawLines(number, right - 87, footerTop, 87, labelStyle, { align: "right" });
      });
    }
  }

  function draw() {
    const display = type(37, 43, "bold");
    const compactTitle = type(32, 38, "bold");
    const titleStyle = report.title.length > 150 ||
      (typography.wrap(report.title, width, display).length > 1 && typography.wrap(report.title, width, compactTitle).length === 1)
      ? compactTitle : display;
    y += 29;
    textBlock(report.title, { style: titleStyle, gap: 15, tag: "H1" });
    const blocks = report.blocks.filter(block => !["text", "lead", "heading"].includes(block.kind) || hasText(block.value))
      .map(block => block.kind === "table" ? { ...block, layout: tableLayout(block) } : block);
    for (const [index, block] of blocks.entries()) {
      let following = 0;
      if (block.kind === "heading") {
        for (const next of blocks.slice(index + 1)) {
          following += minimumContent(next);
          if (next.kind !== "heading") break;
        }
      }
      switch (block.kind) {
        case "break": nextPage(); break;
        case "heading": drawHeading(block, following); break;
        case "stage": drawStage(block); break;
        case "detail": drawDetail(block); break;
        case "text": textBlock(block.value); break;
        case "lead": textBlock(block.value, { style: lead, gap: 16 }); break;
        case "list": drawList(block); break;
        case "source": drawSource(block); break;
        case "table": {
          drawTable(block.layout);
          const entries = comparisonData(block);
          if (entries) drawComparison(block, entries);
          break;
        }
      }
    }
    root.end();
    paintChrome();
    typography.finish();
  }

  return { draw };
}

export async function renderPdfReport(report) {
  const doc = new PDFDocument({
    size: "A4", margins: { top: 0, bottom: 0, left: 0, right: 0 },
    bufferPages: true, tagged: true, displayTitle: true, lang: report.language,
    pdfVersion: "1.7", info: { Title: report.title, Author: "Helmer", Creator: "Helmer" },
    fontLayoutCache: false,
  });
  const chunks = [];
  const result = new Promise((resolve, reject) => {
    doc.on("data", chunk => chunks.push(chunk));
    doc.once("end", () => resolve(Buffer.concat(chunks)));
    doc.once("error", reject);
  });
  try {
    createLayout(doc, report).draw();
    doc.end();
  } catch (error) {
    doc.destroy(error);
  }
  return result;
}

export function renderPDF(spec) {
  return renderPdfReport(artifactPdfReport(spec));
}
