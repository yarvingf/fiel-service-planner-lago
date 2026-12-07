import type ExcelJS from 'exceljs'
import {
  calcularPorcentajeCierre,
  formatearFechaBarra,
  formatearTextoPonderacion,
  type FilaCierreCuadrilla,
} from '@/domain/cierrePlan'

const NAVY = 'FF1E3A6E'
const BLANCO = 'FFFFFFFF'
const AZUL_BARRA = 'FF638EC6'

const BORDE: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FFD0D7DE' } },
  bottom: { style: 'thin', color: { argb: 'FFD0D7DE' } },
  left: { style: 'thin', color: { argb: 'FFD0D7DE' } },
  right: { style: 'thin', color: { argb: 'FFD0D7DE' } },
}

const ENCABEZADOS = [
  'Fecha',
  'Campo',
  'C#',
  'Actividad',
  'Plan',
  'Real',
  'Porcentaje (%)',
  'Ponderación',
  'TNP (Hrs)',
  'Clasific',
  'Observaciones',
] as const

/**
 * Genera y descarga un archivo `.xlsx` con el formato de Plan/Cierre por cuadrilla:
 * Fecha | Campo | C# | Actividad | Plan | Real | Porcentaje (%) | Ponderación | TNP (Hrs) | Clasific | Observaciones
 */
export async function exportarCierreExcel(
  fecha: string,
  filas: readonly FilaCierreCuadrilla[],
): Promise<boolean> {
  if (filas.length === 0) return false
  const { default: ExcelJSRuntime } = await import('exceljs')
  const wb = new ExcelJSRuntime.Workbook()
  const ws = wb.addWorksheet('Cierre Plan')

  const headerRow = ws.getRow(1)
  ENCABEZADOS.forEach((titulo, i) => {
    const c = headerRow.getCell(i + 1)
    c.value = titulo
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } }
    c.font = { bold: true, color: { argb: BLANCO }, size: 10 }
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
    c.border = BORDE
  })
  headerRow.height = 24

  filas.forEach((f, idx) => {
    const r = ws.getRow(idx + 2)
    const pct = calcularPorcentajeCierre(f)
    const pondTexto = formatearTextoPonderacion(f.ponderaciones)
    const nLineas = Math.max(1, pondTexto ? pondTexto.split('\n').length : 1)

    const valores: (string | number)[] = [
      formatearFechaBarra(f.fecha),
      f.campo,
      Number.isFinite(Number(f.numeroCuadrilla)) ? Number(f.numeroCuadrilla) : f.numeroCuadrilla,
      f.actividad,
      f.plan,
      f.real,
      pct,
      pondTexto,
      f.tnpHoras > 0 ? f.tnpHoras : '',
      f.clasificacion,
      f.observaciones,
    ]

    valores.forEach((v, colIdx) => {
      const cell = r.getCell(colIdx + 1)
      cell.value = v
      cell.border = BORDE
      cell.font = { size: 10, bold: colIdx === 6 }
      cell.alignment = {
        vertical: 'middle',
        horizontal: 'center',
        wrapText: colIdx === 3 || colIdx === 7 || colIdx === 10,
      }
      if (colIdx === 6) {
        cell.numFmt = '0.00'
        if (pct > 0) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: AZUL_BARRA } }
        }
      } else if (colIdx === 8 && typeof v === 'number') {
        cell.numFmt = '0.00'
      }
    })

    r.height = Math.max(24, nLineas * 16)
  })

  const anchos = [13, 18, 6, 30, 8, 8, 16, 40, 11, 13, 34]
  anchos.forEach((w, i) => {
    ws.getColumn(i + 1).width = w
  })

  const buf = await wb.xlsx.writeBuffer()
  const blob = new Blob([buf], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `Cierre_Plan_${fecha}.xlsx`
  a.click()
  URL.revokeObjectURL(url)
  return true
}
