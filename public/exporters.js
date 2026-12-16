import { getLanguage, t } from "./i18n.js";
import { normalizeLanguage } from "./languages.js";

function escapeDocument(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function csvCell(value) {
  let str = String(value ?? "");
  if (/^[\s\u0000-\u001F]*[=+\-@]|^[\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replaceAll('"', '""')}"`;
}

function xmlCell(value) {
  return escapeDocument(value).replaceAll("\n", "&#10;");
}

export const EXPORT_STRINGS = {
  az: {
    priority: "Prioritet",
    expectedOutcome: "🎯 Gözlənilən nəticə:",
    risk: "Risk",
    docHeadingStrategy: "Strategiya",
    docHeadingActionPlan: "İcra planı",
    docHeadingKpis: "KPI-lar",
    docHeadingNextSteps: "Növbəti addımlar",
    docHeadingSources: "İstifadə olunan mənbələr",
    sheetStrategy: "Strategiya",
    sheetActionPlan: "İcra planı",
    sheetKpisAndRisks: "KPI və risklər",
    csvHeaders: ["Növ", "Faza / ad", "Fəaliyyət / təsvir", "Prioritet / hədəf", "Gözlənilən nəticə"],
    csvActionPlanType: "Fəaliyyət planı",
    excelSummary: "Xülasə",
    excelLevel: "Səviyyə",
    excelSection: "Bölmə",
    excelContent: "Məzmun",
    excelHighlights: "Əsas məqamlar",
    excelPhase: "Mərhələ",
    excelAction: "Fəaliyyət",
    excelType: "Növ",
    excelNameRisk: "Ad / Risk",
    excelTargetMitigation: "Hədəf / Həll yolu",
    excelRationale: "Əsaslandırma",
    excelNextStep: "Növbəti addım",
    sheetNextSteps: "Növbəti addımlar",
  },
  en: {
    priority: "Priority",
    expectedOutcome: "🎯 Expected outcome:",
    risk: "Risk",
    docHeadingStrategy: "Strategy",
    docHeadingActionPlan: "Execution Roadmap",
    docHeadingKpis: "KPIs",
    docHeadingNextSteps: "Immediate Next Steps",
    docHeadingSources: "Sources Used",
    sheetStrategy: "Strategy",
    sheetActionPlan: "Action Plan",
    sheetKpisAndRisks: "KPIs & Risks",
    csvHeaders: ["Type", "Phase / Name", "Action / Description", "Priority / Target", "Expected Outcome"],
    csvActionPlanType: "Action Plan",
    excelSummary: "Summary",
    excelLevel: "Level",
    excelSection: "Section",
    excelContent: "Content",
    excelHighlights: "Highlights",
    excelPhase: "Phase",
    excelAction: "Action",
    excelType: "Type",
    excelNameRisk: "Name / Risk",
    excelTargetMitigation: "Target / Mitigation",
    excelRationale: "Rationale",
    excelNextStep: "Next Step",
    sheetNextSteps: "Next Steps",
  },
  tr: {
    priority: "Öncelik",
    expectedOutcome: "🎯 Beklenen sonuç:",
    risk: "Risk",
    docHeadingStrategy: "Strateji",
    docHeadingActionPlan: "Uygulama planı",
    docHeadingKpis: "Temel performans göstergeleri (KPI)",
    docHeadingNextSteps: "İlk adımlar",
    docHeadingSources: "Kullanılan kaynaklar",
    sheetStrategy: "Strateji",
    sheetActionPlan: "Eylem planı",
    sheetKpisAndRisks: "KPI’lar ve riskler",
    csvHeaders: ["Tür", "Aşama / Ad", "Eylem / Açıklama", "Öncelik / Hedef", "Beklenen sonuç"],
    csvActionPlanType: "Eylem planı",
    excelSummary: "Özet",
    excelLevel: "Düzey",
    excelSection: "Bölüm",
    excelContent: "İçerik",
    excelHighlights: "Öne çıkanlar",
    excelPhase: "Aşama",
    excelAction: "Eylem",
    excelType: "Tür",
    excelNameRisk: "Ad / Risk",
    excelTargetMitigation: "Hedef / Risk azaltma önlemi",
    excelRationale: "Gerekçe",
    excelNextStep: "Sonraki adım",
    sheetNextSteps: "Sonraki adımlar",
  },
  es: {
    priority: "Prioridad",
    expectedOutcome: "🎯 Resultado esperado:",
    risk: "Riesgo",
    docHeadingStrategy: "Estrategia",
    docHeadingActionPlan: "Plan de ejecución",
    docHeadingKpis: "Indicadores clave de rendimiento (KPI)",
    docHeadingNextSteps: "Próximos pasos inmediatos",
    docHeadingSources: "Fuentes consultadas",
    sheetStrategy: "Estrategia",
    sheetActionPlan: "Plan de acción",
    sheetKpisAndRisks: "KPI y riesgos",
    csvHeaders: ["Tipo", "Fase / Nombre", "Acción / Descripción", "Prioridad / Meta", "Resultado esperado"],
    csvActionPlanType: "Plan de acción",
    excelSummary: "Resumen",
    excelLevel: "Nivel",
    excelSection: "Sección",
    excelContent: "Contenido",
    excelHighlights: "Puntos clave",
    excelPhase: "Fase",
    excelAction: "Acción",
    excelType: "Tipo",
    excelNameRisk: "Nombre / Riesgo",
    excelTargetMitigation: "Meta / Medida de mitigación",
    excelRationale: "Justificación",
    excelNextStep: "Siguiente paso",
    sheetNextSteps: "Próximos pasos",
  },
  ru: {
    priority: "Приоритет",
    expectedOutcome: "🎯 Ожидаемый результат:",
    risk: "Риск",
    docHeadingStrategy: "Стратегия",
    docHeadingActionPlan: "План реализации",
    docHeadingKpis: "Ключевые показатели эффективности (KPI)",
    docHeadingNextSteps: "Ближайшие шаги",
    docHeadingSources: "Использованные источники",
    sheetStrategy: "Стратегия",
    sheetActionPlan: "План действий",
    sheetKpisAndRisks: "KPI и риски",
    csvHeaders: ["Тип", "Этап / Название", "Действие / Описание", "Приоритет / Цель", "Ожидаемый результат"],
    csvActionPlanType: "План действий",
    excelSummary: "Краткое изложение",
    excelLevel: "Уровень",
    excelSection: "Раздел",
    excelContent: "Содержание",
    excelHighlights: "Главное",
    excelPhase: "Этап",
    excelAction: "Действие",
    excelType: "Тип",
    excelNameRisk: "Название / Риск",
    excelTargetMitigation: "Цель / Мера снижения риска",
    excelRationale: "Обоснование",
    excelNextStep: "Следующий шаг",
    sheetNextSteps: "Следующие шаги",
  },
};

function normalizeExportLang(lang) {
  const raw = String(lang || getLanguage() || "").trim().toLowerCase();
  return normalizeLanguage(raw);
}

function getExportLocale(lang) {
  const currentLang = normalizeExportLang(lang);
  return EXPORT_STRINGS[currentLang];
}

function priorityLabel(value, lang) {
  const labels = { high: "ui.highPriority", medium: "ui.mediumPriority", low: "ui.planned" };
  return Object.hasOwn(labels, value) ? t(labels[value], {}, normalizeExportLang(lang)) : value;
}

function extractSafeExportSources(strategy, { deduplicate = true } = {}) {
  if (!Array.isArray(strategy?.orchestration?.sources)) return [];
  const safe = [];
  const seen = new Set();
  for (const [index, source] of strategy.orchestration.sources.slice(0, 20).entries()) {
    if (typeof source?.url !== "string") continue;
    try {
      const parsed = new URL(source.url.trim());
      if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.href.length > 2000) continue;
      if (deduplicate && seen.has(parsed.href)) continue;
      seen.add(parsed.href);
      const isRelay = parsed.hostname === "vertexaisearch.cloud.google.com" && parsed.pathname.includes("/grounding-api-redirect/");
      const rawTitle = typeof source.title === "string" && source.title.trim() ? source.title.trim().slice(0, 200) : "";
      const displayDomain = isRelay ? (rawTitle || "Google Search") : parsed.hostname.replace(/^www\./, "");
      const displayTitle = rawTitle || displayDomain;
      safe.push({
        index,
        title: displayTitle,
        domain: displayDomain,
        url: parsed.href,
      });
    } catch {
      // Skip malformed URLs
    }
  }
  return safe;
}

function extractExportEvidence(strategy, sources) {
  if (!Array.isArray(strategy?.orchestration?.evidence)) return [];
  const byIndex = new Map(sources.map(source => [source.index, source]));
  return strategy.orchestration.evidence.flatMap(item => {
    if (typeof item?.text !== "string" || !Array.isArray(item.sourceIndices)) return [];
    const citations = item.sourceIndices.map(index => byIndex.get(index)).filter(Boolean);
    return citations.length ? [{ text: item.text, citations }] : [];
  });
}

function renderExportSources(strategy) {
  const sources = extractSafeExportSources(strategy);
  const evidence = extractExportEvidence(strategy, sources);
  const link = source => `<a href="${escapeDocument(source.url)}" target="_blank" rel="noopener noreferrer">${escapeDocument(source.title)}</a>${
    source.domain !== source.title ? ` (${escapeDocument(source.domain)})` : ""
  }`;
  return evidence.length
    ? evidence.map(item => `<li>${escapeDocument(item.text)} (${item.citations.map(link).join(", ")})</li>`).join("")
    : sources.map(source => `<li>${link(source)}</li>`).join("");
}

export function createStrategyPdfRequest(strategy, lang = null) {
  const sources = extractSafeExportSources(strategy, { deduplicate: false });
  const evidence = extractExportEvidence(strategy, sources);
  const context = strategy.context;
  return {
    language: normalizeExportLang(lang),
    strategy: {
      title: strategy.title,
      summary: strategy.summary,
      ...(context ? { context: {
        business: context.business, objective: context.objective,
        market: context.market, targetAudience: context.targetAudience,
      } } : {}),
      sections: (strategy.sections || []).map(({ title, summary, content, bullets }) => ({ title, summary, content, bullets: bullets || [] })),
      priorities: (strategy.priorities || []).map(({ title, description, priority }) => ({ title, description, priority })),
      actionPlan: (strategy.actionPlan || []).map(({ phase, actions, expectedOutcome }) => ({ phase, actions, expectedOutcome: expectedOutcome ?? "" })),
      kpis: (strategy.kpis || []).map(({ name, reason, target }) => ({ name, reason, target })),
      risks: (strategy.risks || []).map(({ risk, mitigation }) => ({ risk, mitigation })),
      assumptions: strategy.assumptions || [],
      nextSteps: strategy.nextSteps || [],
    },
    sources: sources.map(({ index, title, url }) => ({ index, title, url })),
    evidence: evidence.map(({ text, citations }) => ({ text, sourceIndices: citations.map(source => source.index) })),
  };
}

export async function exportStrategyToPDF(strategy, lang = null, { signal = undefined } = {}) {
  const response = await fetch("/api/strategy/export/pdf", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/pdf" },
    body: JSON.stringify(createStrategyPdfRequest(strategy, lang)),
    signal,
  });
  if (!response.ok || response.headers.get("Content-Type")?.split(";")[0] !== "application/pdf") {
    throw Object.assign(new Error("PDF export failed"), { status: response.status });
  }
  return { content: await response.blob(), type: "application/pdf", extension: "pdf" };
}

export function createDocumentExport(strategy, lang = null) {
  const currentLang = normalizeExportLang(lang);
  const strings = getExportLocale(currentLang);
  const sourcesHtml = renderExportSources(strategy);

  const sections = (strategy.sections || [])
    .map(
      (section) => `<section><h2>${escapeDocument(section.title)}</h2><p>${escapeDocument(
        section.content,
      )}</p><ul>${(section.bullets || []).map((item) => `<li>${escapeDocument(item)}</li>`).join("")}</ul></section>`,
    )
    .join("");
  const phases = (strategy.actionPlan || [])
    .map(
      (phase) => `<section><h3>${escapeDocument(phase.phase)}</h3><ul>${(phase.actions || [])
        .map((item) => `<li>${escapeDocument(item)}</li>`)
        .join("")}</ul><p><strong>${escapeDocument(strings.expectedOutcome)}</strong> ${escapeDocument(phase.expectedOutcome)}</p></section>`,
    )
    .join("");
  const sourcesSection = sourcesHtml
    ? `<h2>${escapeDocument(strings.docHeadingSources)}</h2><ul>${sourcesHtml}</ul>`
    : "";
  const content = `<!doctype html><html lang="${escapeDocument(currentLang)}"><head><meta charset="utf-8"><title>${escapeDocument(
    strategy.title,
  )}</title><style>body{font:16px/1.65 system-ui;max-width:820px;margin:48px auto;padding:0 24px;color:#172033}h1{font-size:36px}h2{margin-top:36px;border-top:1px solid #dfe3ea;padding-top:24px}h3{margin-top:24px}p{white-space:pre-line}li{margin:7px 0}.summary{font-size:19px;color:#465269}</style></head><body><h1>${escapeDocument(
    strategy.title,
  )}</h1><p class="summary">${escapeDocument(strategy.summary)}</p><h2>${escapeDocument(strings.docHeadingStrategy)}</h2>${sections}<h2>${escapeDocument(strings.docHeadingActionPlan)}</h2>${phases}<h2>${escapeDocument(strings.docHeadingKpis)}</h2><ul>${(strategy.kpis || [])
    .map((kpi) => `<li><strong>${escapeDocument(kpi.name)}</strong> — ${escapeDocument(kpi.reason)} ${escapeDocument(kpi.target)}</li>`)
    .join("")}</ul><h2>${escapeDocument(strings.docHeadingNextSteps)}</h2><ol>${(strategy.nextSteps || [])
    .map((item) => `<li>${escapeDocument(item)}</li>`)
    .join("")}</ol>${sourcesSection}</body></html>`;

  return { content, type: "text/html;charset=utf-8", extension: "html" };
}

export function createSpreadsheetExport(strategy, lang = null) {
  const strings = getExportLocale(lang);
  const rows = [strings.csvHeaders];
  (strategy.priorities || []).forEach((item) => rows.push([strings.priority, item.title, item.description, priorityLabel(item.priority, lang), ""]));
  (strategy.actionPlan || []).forEach((phase) =>
    (phase.actions || []).forEach((action) => rows.push([strings.csvActionPlanType, phase.phase, action, "", phase.expectedOutcome])),
  );
  (strategy.kpis || []).forEach((kpi) => rows.push(["KPI", kpi.name, kpi.reason, kpi.target, ""]));
  (strategy.risks || []).forEach((risk) => rows.push([strings.risk, risk.risk, risk.mitigation, "", ""]));
  const evidence = extractExportEvidence(strategy, extractSafeExportSources(strategy));
  for (const item of evidence) {
    rows.push([strings.docHeadingSources, "", item.text, "", item.citations.map(source => source.url).join(" | ")]);
  }
  const content = `\ufeff${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}`;

  return { content, type: "text/csv;charset=utf-8", extension: "csv" };
}

export function createExcelExport(strategy, lang = null) {
  const strings = getExportLocale(lang);
  const row = (cells) => `<Row>${cells.map((value) => `<Cell><Data ss:Type="String">${xmlCell(value)}</Data></Cell>`).join("")}</Row>`;
  const worksheet = (name, rows) => `<Worksheet ss:Name="${xmlCell(name)}"><Table>${rows.map(row).join("")}</Table></Worksheet>`;
  const overview = [
    [strings.sheetStrategy, strategy.title], [strings.excelSummary, strategy.summary], [],
    [strings.priority, strings.excelContent, strings.excelLevel],
    ...(strategy.priorities || []).map((item) => [item.title, item.description, priorityLabel(item.priority, lang)]), [],
    [strings.excelSection, strings.excelContent, strings.excelHighlights],
    ...(strategy.sections || []).map((section) => [section.title, section.content, (section.bullets || []).join(" • ")]),
  ];
  const actionPlan = [[strings.excelPhase, strings.excelAction, strings.expectedOutcome], ...(strategy.actionPlan || []).flatMap((phase) => (phase.actions || []).map((action) => [phase.phase, action, phase.expectedOutcome]))];
  const metricsAndRisks = [
    [strings.excelType, strings.excelNameRisk, strings.excelTargetMitigation, strings.excelRationale],
    ...(strategy.kpis || []).map((kpi) => ["KPI", kpi.name, kpi.target, kpi.reason]),
    ...(strategy.risks || []).map((risk) => [strings.risk, risk.risk, risk.mitigation, ""]),
    ...(strategy.nextSteps || []).map((step) => [strings.excelNextStep, step, "", ""]),
  ];
  const evidence = extractExportEvidence(strategy, extractSafeExportSources(strategy));
  const sourcesSheet = evidence.length ? worksheet(strings.docHeadingSources,
    evidence.map(item => [item.text, ...item.citations.map(source => source.url)])) : "";
  const content = `<?xml version="1.0" encoding="UTF-8"?>\n<?mso-application progid="Excel.Sheet"?>\n<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">${worksheet(strings.sheetStrategy, overview)}${worksheet(strings.sheetActionPlan, actionPlan)}${worksheet(strings.sheetKpisAndRisks, metricsAndRisks)}${sourcesSheet}</Workbook>`;
  return { content, type: "application/vnd.ms-excel;charset=utf-8", extension: "xls" };
}
