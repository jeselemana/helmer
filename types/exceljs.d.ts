import "exceljs"
import type { Buffer as NodeBuffer } from "node:buffer"

// ExcelJS 4.4 also accepts a Node Buffer in XLSX.load (including worker uploads).
declare module "exceljs" {
  interface DataBarRuleType { color?: {argb: string} }
  interface Xlsx {
    load(buffer: NodeBuffer, options?: Partial<XlsxReadOptions>): Promise<Workbook>
  }
}
