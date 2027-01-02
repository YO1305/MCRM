import * as XLSX from 'xlsx'
import type { Cell, PresentationReport, ReportSheet } from '@/utils/presentationReport'

const DATE_FORMAT = 'dd.mm.yyyy'

function excelSerial(iso: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  if (!m) return null
  const utc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Math.round(utc / 86_400_000) + 25569
}

function toCell(value: Cell): XLSX.CellObject {
  if (value === null || value === undefined || value === '') return { t: 's', v: '' }
  if (typeof value === 'number') return { t: 'n', v: value }
  if (typeof value === 'string') return { t: 's', v: value }
  const serial = excelSerial(value.date)
  if (serial === null) return { t: 's', v: '' }
  return { t: 'n', v: serial, z: DATE_FORMAT }
}

function cellLength(value: Cell): number {
  if (value === null || value === undefined) return 0
  if (typeof value === 'object') return 10
  return String(value).length
}

export function buildSheet(sheet: ReportSheet): XLSX.WorkSheet {
  const ws: XLSX.WorkSheet = {}
  const widths = sheet.headers.map((h) => h.length)

  sheet.headers.forEach((h, c) => {
    ws[XLSX.utils.encode_cell({ r: 0, c })] = { t: 's', v: h }
  })
  sheet.rows.forEach((row, r) => {
    row.forEach((value, c) => {
      ws[XLSX.utils.encode_cell({ r: r + 1, c })] = toCell(value)
      widths[c] = Math.max(widths[c] || 0, cellLength(value))
    })
  })

  const cols = Math.max(sheet.headers.length, ...sheet.rows.map((r) => r.length), 1)
  ws['!ref'] = XLSX.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: sheet.rows.length, c: cols - 1 },
  })
  ws['!cols'] = Array.from({ length: cols }, (_, c) => ({
    wch: Math.min(60, Math.max(10, (widths[c] || 0) + 2)),
  }))
  ws['!freeze'] = { xSplit: 0, ySplit: 1 } as never
  return ws
}

export function buildWorkbook(report: PresentationReport): XLSX.WorkBook {
  const wb = XLSX.utils.book_new()
  for (const sheet of report.sheets) {
    XLSX.utils.book_append_sheet(wb, buildSheet(sheet), sheet.name.slice(0, 31))
  }
  return wb
}

export function reportFileName(month: string): string {
  return `CRM_отчёт_${month}.xlsx`
}

export function downloadPresentationReport(report: PresentationReport): void {
  XLSX.writeFile(buildWorkbook(report), reportFileName(report.month))
}
