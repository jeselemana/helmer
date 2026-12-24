import { z } from "zod";
import {
  A2UI_ACTION_TYPES,
  A2UI_CATALOG_TYPES,
  A2UI_CHART_TYPES,
  A2UI_ICON_NAMES,
  A2UI_MAX_CHILDREN_PER_LAYOUT,
  A2UI_MAX_LAYOUT_DEPTH,
  A2UI_MODEL_COMPONENT_TYPES,
  parseA2UIContent,
  sanitizeA2UIBlock,
  sanitizeA2UIBlocks,
  sanitizeA2UIUrl,
} from "../../../public/agent-a2ui.js";

export {
  A2UI_ACTION_TYPES,
  A2UI_CATALOG_TYPES,
  A2UI_CHART_TYPES,
  A2UI_ICON_NAMES,
  A2UI_MAX_CHILDREN_PER_LAYOUT,
  A2UI_MAX_LAYOUT_DEPTH,
  A2UI_MODEL_COMPONENT_TYPES,
  parseA2UIContent,
  sanitizeA2UIBlock,
  sanitizeA2UIBlocks,
  sanitizeA2UIUrl,
};

export const A2UIKeyValueSchema = z.object({
  label: z.string().max(80),
  value: z.string().max(300),
}).strict();

export const A2UIListItemSchema = z.object({
  title: z.string().max(260),
  description: z.string().max(400).nullable(),
  meta: z.string().max(120).nullable(),
  status: z.enum(["todo", "in_progress", "done"]).nullable(),
  checked: z.boolean().nullable(),
  url: z.string().max(1000).nullable(),
}).strict();

export const A2UIActionItemSchema = z.object({
  actionType: z.enum(["follow_up", "copy", "open_url", "open_connectors"]),
  label: z.string().max(80),
  style: z.enum(["primary", "secondary"]).nullable(),
  prompt: z.string().max(1000).nullable(),
  copyText: z.string().max(6000).nullable(),
  url: z.string().max(1000).nullable(),
}).strict();

export const A2UIChartPointSchema = z.object({
  label: z.string().max(60),
  value: z.number(),
  secondaryValue: z.number().nullable(),
  meta: z.string().max(120).nullable(),
}).strict();

export const A2UITableColumnSchema = z.object({
  key: z.string().max(48),
  label: z.string().max(80),
  align: z.enum(["left", "center", "right"]).nullable(),
  sortable: z.boolean().nullable(),
}).strict();

export const A2UITabItemSchema = z.object({
  id: z.string().max(48),
  label: z.string().max(48),
  badge: z.string().max(32).nullable(),
  title: z.string().max(160).nullable(),
  body: z.string().max(2000).nullable(),
  fields: z.array(A2UIKeyValueSchema).max(6).nullable(),
  items: z.array(A2UIListItemSchema).max(10).nullable(),
}).strict();

export const A2UIOptionSchema = z.object({
  value: z.string().max(120),
  label: z.string().max(80),
  description: z.string().max(160).nullable(),
  selected: z.boolean().nullable(),
}).strict();

/**
 * Flat strict Zod schema compatible with both OpenAI zodTextFormat and Gemini
 * responseSchema converters (no multi-branch union types).
 * Strictly excludes "approval_card" so only the server creates approval cards.
 */
export const A2UIModelBlockSchema = z.object({
  id: z.string().max(48).nullable(),
  type: z.enum([
    "summary",
    "info_card",
    "list",
    "status",
    "actions",
    "chart",
    "table",
    "tabs",
    "timeline",
    "modal",
    "choice_picker",
    "slider",
    "date_picker",
    "prompt_card",
    "row",
    "column",
    "divider",
    "icon",
  ]),
  eyebrow: z.string().max(80).nullable(),
  title: z.string().max(200).nullable(),
  subtitle: z.string().max(300).nullable(),
  body: z.string().max(3000).nullable(),
  badge: z.string().max(60).nullable(),
  tone: z.enum(["default", "muted", "neutral", "info", "accent", "success", "warning", "danger"]).nullable(),
  variant: z.enum(["bullet", "numbered", "checklist", "sources"]).nullable(),
  state: z.enum(["working", "pending", "success", "warning", "error", "neutral"]).nullable(),
  label: z.string().max(200).nullable(),
  detail: z.string().max(360).nullable(),
  progress: z.number().int().min(0).max(100).nullable(),
  fields: z.array(A2UIKeyValueSchema).max(8).nullable(),
  items: z.array(A2UIListItemSchema).max(20).nullable(),
  actions: z.array(A2UIActionItemSchema).max(4).nullable(),
  chartType: z.enum(["bar", "line", "area", "donut", "sparkline", "kpi"]).nullable(),
  orientation: z.enum(["vertical", "horizontal"]).nullable(),
  unit: z.string().max(24).nullable(),
  value: z.string().max(60).nullable(),
  delta: z.string().max(40).nullable(),
  seriesLabel: z.string().max(60).nullable(),
  secondarySeriesLabel: z.string().max(60).nullable(),
  data: z.array(A2UIChartPointSchema).max(24).nullable(),
  columns: z.array(A2UITableColumnSchema).max(8).nullable(),
  rows: z.array(z.array(z.string().max(240)).max(8)).max(30).nullable(),
  tabs: z.array(A2UITabItemSchema).max(4).nullable(),
  defaultTab: z.string().max(48).nullable(),
  selectionMode: z.enum(["single", "multiple"]).nullable(),
  options: z.array(A2UIOptionSchema).max(16).nullable(),
  min: z.number().nullable(),
  max: z.number().nullable(),
  step: z.number().nullable(),
  defaultNumber: z.number().nullable(),
  defaultDate: z.string().max(20).nullable(),
  minDate: z.string().max(20).nullable(),
  maxDate: z.string().max(20).nullable(),
  submitLabel: z.string().max(60).nullable(),
  promptTemplate: z.string().max(400).nullable(),
  prompt: z.string().max(6000).nullable(),
  description: z.string().max(360).nullable(),
  copyLabel: z.string().max(48).nullable(),
  children: z.array(z.string().max(48)).max(A2UI_MAX_CHILDREN_PER_LAYOUT).nullable(),
  gap: z.enum(["xs", "sm", "md", "lg"]).nullable(),
  align: z.enum(["start", "center", "end", "stretch"]).nullable(),
  justify: z.enum(["start", "center", "end", "between"]).nullable(),
  wrap: z.boolean().nullable(),
  inset: z.boolean().nullable(),
  spacing: z.enum(["sm", "md", "lg"]).nullable(),
  name: z.enum(A2UI_ICON_NAMES).nullable(),
  size: z.enum(["sm", "md", "lg"]).nullable(),
}).strict();
