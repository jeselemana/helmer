import { LANGUAGES } from "../../../public/languages.js";
import { ui } from "../../../public/locales/ui.js";
import { z } from "zod";
import { StrategySchema } from "../../domain/strategy.js";
import { pdfCitationUrl, renderPdfReport } from "./pdf-report.js";

const strategyFields = StrategySchema.shape;
const pdfStrategy = z.object({
  title: strategyFields.title,
  summary: strategyFields.summary,
  context: strategyFields.context.partial().optional(),
  sections: z.array(strategyFields.sections.element.omit({ id: true }).partial({ summary: true })).max(12).optional(),
  priorities: z.array(strategyFields.priorities.element).max(10).optional(),
  actionPlan: z.array(strategyFields.actionPlan.element).max(10).optional(),
  kpis: z.array(strategyFields.kpis.element).max(12).optional(),
  risks: strategyFields.risks.optional(),
  assumptions: strategyFields.assumptions.optional(),
  nextSteps: z.array(strategyFields.nextSteps.element).max(12).optional(),
}).strict();

export const StrategyPdfRequestSchema = z.object({
  language: z.enum(LANGUAGES),
  strategy: pdfStrategy,
  sources: z.array(z.object({
    index: z.number().int().min(0).max(19),
    title: z.string().min(1).max(255),
    url: z.string().max(2000).refine(value => Boolean(pdfCitationUrl(value))),
  }).strict()).max(20),
  evidence: z.array(strategyFields.orchestration.unwrap().unwrap().shape.evidence.unwrap().element).max(20),
}).strict().superRefine(({ sources, evidence }, ctx) => {
  const indices = new Set(sources.map(source => source.index));
  if (indices.size !== sources.length || evidence.some(item => !item.sourceIndices.every(index => indices.has(index)))) {
    ctx.addIssue({ code: "custom", message: "Invalid source reference" });
  }
});

export const strategyPdfCopy = {
  az: {
    report: "Strateji hesabat və icra planı",
    context: "Strateji kontekst",
    contextLabels: { business: "Biznes", objective: "Məqsəd", market: "Bazar", targetAudience: "Hədəf auditoriyası" },
    priorities: "Strateji prioritetlər",
    priorityColumns: ["Prioritet", "Səviyyə", "Təsvir"],
    decisions: "Strateji qərarlar və istiqamət",
    roadmap: "İcra mərhələləri",
    stage: "Mərhələ",
    outcome: "Gözlənilən nəticə",
    metrics: "Uğur göstəriciləri",
    metricColumns: ["Göstərici", "Hədəf", "Əsaslandırma"],
    risks: "Risklər və həll yolları",
    riskColumns: ["Risk", "Həll yolu"],
    assumptions: "Fərziyyələr",
    steps: "Növbəti addımlar",
    sources: "İstifadə olunan mənbələr",
  },
  en: {
    report: "Strategic report and execution plan",
    context: "Strategic context",
    contextLabels: { business: "Business", objective: "Objective", market: "Market", targetAudience: "Target audience" },
    priorities: "Strategic priorities",
    priorityColumns: ["Priority", "Level", "Description"],
    decisions: "Strategic positioning and direction",
    roadmap: "Execution roadmap",
    stage: "Phase",
    outcome: "Expected outcome",
    metrics: "Success metrics and KPIs",
    metricColumns: ["Metric", "Target", "Rationale"],
    risks: "Risks and mitigations",
    riskColumns: ["Risk", "Mitigation"],
    assumptions: "Assumptions",
    steps: "Next steps",
    sources: "Sources used",
  },
  tr: {
    report: "Strateji raporu ve uygulama planı",
    context: "Stratejik bağlam",
    contextLabels: { business: "İşletme", objective: "Amaç", market: "Pazar", targetAudience: "Hedef kitle" },
    priorities: "Stratejik öncelikler",
    priorityColumns: ["Öncelik", "Düzey", "Açıklama"],
    decisions: "Stratejik konumlandırma ve yön",
    roadmap: "Uygulama planı",
    stage: "Aşama",
    outcome: "Beklenen sonuç",
    metrics: "Başarı ölçütleri ve KPI’lar",
    metricColumns: ["Gösterge", "Hedef", "Gerekçe"],
    risks: "Riskler ve önlemler",
    riskColumns: ["Risk", "Risk azaltma önlemi"],
    assumptions: "Varsayımlar",
    steps: "Sonraki adımlar",
    sources: "Kullanılan kaynaklar",
  },
  es: {
    report: "Informe estratégico y plan de ejecución",
    context: "Contexto estratégico",
    contextLabels: { business: "Empresa", objective: "Objetivo", market: "Mercado", targetAudience: "Público objetivo" },
    priorities: "Prioridades estratégicas",
    priorityColumns: ["Prioridad", "Nivel", "Descripción"],
    decisions: "Posicionamiento y dirección estratégica",
    roadmap: "Plan de ejecución",
    stage: "Fase",
    outcome: "Resultado esperado",
    metrics: "Métricas de éxito y KPI",
    metricColumns: ["Indicador", "Meta", "Justificación"],
    risks: "Riesgos y medidas de mitigación",
    riskColumns: ["Riesgo", "Medida de mitigación"],
    assumptions: "Supuestos",
    steps: "Próximos pasos",
    sources: "Fuentes consultadas",
  },
  ru: {
    report: "Стратегический отчёт и план реализации",
    context: "Стратегический контекст",
    contextLabels: { business: "Бизнес", objective: "Цель", market: "Рынок", targetAudience: "Целевая аудитория" },
    priorities: "Стратегические приоритеты",
    priorityColumns: ["Приоритет", "Уровень", "Описание"],
    decisions: "Стратегическое позиционирование и направление",
    roadmap: "План реализации",
    stage: "Этап",
    outcome: "Ожидаемый результат",
    metrics: "Показатели успеха и KPI",
    metricColumns: ["Показатель", "Цель", "Обоснование"],
    risks: "Риски и меры по их снижению",
    riskColumns: ["Риск", "Мера снижения риска"],
    assumptions: "Допущения",
    steps: "Следующие шаги",
    sources: "Использованные источники",
  },
};

export function strategyPdfReport({ strategy, language, sources, evidence }) {
  const labels = strategyPdfCopy[language];
  /** @type {Array<{kind: string, value: string, level?: number, label?: string, actions?: string[], outcome?: string, outcomeLabel?: string} | {kind: string, items: string[], ordered: boolean} | {kind: string, headers: readonly string[], rows: string[][]} | {kind: string, title: string, url: string}>} */
  const blocks = [{ kind: "lead", value: strategy.summary }];
  const heading = (value, level = 1) => ({ kind: "heading", value, level });
  const list = (items, ordered = false) => ({ kind: "list", items, ordered });
  const text = value => ({ kind: "text", value });

  const context = Object.entries(labels.contextLabels)
    .filter(([key]) => strategy.context?.[key])
    .map(([key, label]) => [label, strategy.context[key]]);
  if (context.length) {
    blocks.push(heading(labels.context));
    for (const [label, value] of context) blocks.push({ kind: "detail", label, value });
  }
  if (strategy.priorities?.length) {
    const { highPriority, mediumPriority, planned } = ui[language];
    const levels = { high: highPriority, medium: mediumPriority, low: planned };
    blocks.push(heading(labels.priorities), {
      kind: "table", headers: labels.priorityColumns,
      rows: strategy.priorities.map(item => [item.title, levels[item.priority], item.description]),
    });
  }
  if (strategy.sections?.length) {
    blocks.push(heading(labels.decisions));
    for (const section of strategy.sections) {
      blocks.push(heading(section.title, 2));
      if (section.summary && section.summary !== section.content) blocks.push(text(section.summary));
      blocks.push(text(section.content));
      if (section.bullets.length) blocks.push(list(section.bullets));
    }
  }
  if (strategy.actionPlan?.length) {
    blocks.push(heading(labels.roadmap));
    for (const [index, phase] of strategy.actionPlan.entries()) {
      blocks.push({
        kind: "stage", label: `${labels.stage} ${index + 1}`, value: phase.phase,
        actions: phase.actions, outcome: phase.expectedOutcome, outcomeLabel: labels.outcome,
      });
    }
  }
  if (strategy.kpis?.length) {
    blocks.push(heading(labels.metrics), {
      kind: "table", headers: labels.metricColumns,
      rows: strategy.kpis.map(item => [item.name, item.target, item.reason]),
    });
  }
  if (strategy.risks?.length) {
    blocks.push(heading(labels.risks), {
      kind: "table", headers: labels.riskColumns,
      rows: strategy.risks.map(item => [item.risk, item.mitigation]),
    });
  }
  if (strategy.assumptions?.length) blocks.push(heading(labels.assumptions), list(strategy.assumptions));
  if (strategy.nextSteps?.length) blocks.push(heading(labels.steps), list(strategy.nextSteps, true));
  if (sources.length) {
    blocks.push(heading(labels.sources));
    const numbers = new Map(sources.map((source, index) => [source.index, index + 1]));
    for (const item of evidence) {
      const references = [...new Set(item.sourceIndices)].map(index => numbers.get(index));
      blocks.push(text(`${item.text} [${references.join(", ")}]`));
    }
    for (const [index, source] of sources.entries()) {
      blocks.push({ kind: "source", title: `[${index + 1}] ${source.title}`, url: source.url });
    }
  }
  return { title: strategy.title, header: labels.report, footer: "Helmer", fontSize: 11, language, blocks };
}

export function renderStrategyPDF(payload) {
  return renderPdfReport(strategyPdfReport(payload));
}
