import type ExcelJS from 'exceljs'
import {
  calcularPorcentajeCierre,
  desglosarCuadrilla,
  formatearFechaBarra,
  formatearTextoPonderacion,
  type FilaCierreCuadrilla,
} from '@/domain/cierrePlan'
import type { Cuadrilla } from '@/domain/cuadrilla'
import type { DetalleObjetivo } from '@/domain/detalleAsignacion'
import type { AsignacionRec } from '@/state/asignacionesStore'
import { compararPlan } from './exportarPlanExcel'

const NAVY = 'FF1E3A6E'
const BLANCO = 'FFFFFFFF'
const AZUL_BARRA = 'FF638EC6'
const VERDE_SI = 'FF00B050'
const ROJO_NO = 'FFC00000'

const BORDE: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FFD0D7DE' } },
  bottom: { style: 'thin', color: { argb: 'FFD0D7DE' } },
  left: { style: 'thin', color: { argb: 'FFD0D7DE' } },
  right: { style: 'thin', color: { argb: 'FFD0D7DE' } },
}

const ENCABEZADOS_CIERRE = [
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

const ENCABEZADOS_PLANES_CONSOLIDADOS = [
  'FECHA',
  'CAMPO',
  'CUADRILLA',
  'C#',
  'POZO',
  'ESTATUS',
  'METODO',
  'EF',
  'MG',
  'POT',
  'BNPD',
  'ACTIVIDAD',
  'PRIORIDAD',
  'VALIDAR AJUSTE',
  'REQUIERE MANÓMETRO',
  'REQUIERE NIVEL',
  'NOTA',
] as const

function llenarHojaCierre(ws: ExcelJS.Worksheet, filas: readonly FilaCierreCuadrilla[]): void {
  const headerRow = ws.getRow(1)
  ENCABEZADOS_CIERRE.forEach((titulo, i) => {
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
  ws.views = [{ state: 'frozen', ySplit: 1 }]
  ws.autoFilter = { from: 'A1', to: 'K1' }
}

function celdaSiNo(cell: ExcelJS.Cell, valor: boolean) {
  cell.value = valor ? 'SI' : 'NO'
  cell.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: valor ? VERDE_SI : ROJO_NO },
  }
  cell.font = { bold: true, color: { argb: BLANCO }, size: 9 }
  cell.alignment = { horizontal: 'center', vertical: 'middle' }
  cell.border = BORDE
}

function llenarHojaPlanesConsolidados(
  ws: ExcelJS.Worksheet,
  cuadrillas: readonly Cuadrilla[],
  asignaciones: readonly AsignacionRec[],
  detalleDe: ReadonlyMap<string, DetalleObjetivo>,
): void {
  const headerRow = ws.getRow(1)
  ENCABEZADOS_PLANES_CONSOLIDADOS.forEach((titulo, i) => {
    const c = headerRow.getCell(i + 1)
    c.value = titulo
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } }
    c.font = { bold: true, color: { argb: BLANCO }, size: 10 }
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
    c.border = BORDE
  })
  headerRow.height = 24

  const mapaCuad = new Map(cuadrillas.map((c) => [c.id, c]))
  const soloPozos = asignaciones
    .filter((a) => a.objetivoId.startsWith('pozo|'))
    .sort(
      (a, b) =>
        a.fecha.localeCompare(b.fecha) ||
        (mapaCuad.get(a.cuadrillaId)?.nombre ?? '').localeCompare(
          mapaCuad.get(b.cuadrillaId)?.nombre ?? '',
        ) ||
        compararPlan(a, b, detalleDe),
    )

  for (const a of soloPozos) {
    const cuad = mapaCuad.get(a.cuadrillaId)
    const nombreCuad = cuad?.nombre ?? 'Sin cuadrilla'
    const { campo, numero } = desglosarCuadrilla(nombreCuad, [a], detalleDe)
    const d = detalleDe.get(a.objetivoId)

    const fila = ws.addRow([
      formatearFechaBarra(a.fecha),
      campo,
      nombreCuad,
      Number.isFinite(Number(numero)) ? Number(numero) : numero,
      a.codigo,
      d?.estatus ?? '',
      d?.metodos.join(' ') ?? '',
      d?.ef ?? '',
      d?.mg ?? '',
      d?.pot ?? null,
      d?.bnpd ?? null,
      a.actividad ?? '',
      a.prioridad ?? null,
      null,
      null,
      null,
      a.nota ?? '',
    ])

    fila.eachCell({ includeEmpty: true }, (c) => {
      c.border = BORDE
      c.alignment = { vertical: 'middle' }
      c.font = { size: 10 }
    })
    fila.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' }
    fila.getCell(4).alignment = { horizontal: 'center', vertical: 'middle' }
    fila.getCell(5).font = { bold: true, size: 10 }
    fila.getCell(6).alignment = { horizontal: 'center', vertical: 'middle' }
    fila.getCell(7).alignment = { horizontal: 'center', vertical: 'middle' }
    fila.getCell(10).alignment = { horizontal: 'right', vertical: 'middle' }
    fila.getCell(11).alignment = { horizontal: 'right', vertical: 'middle' }
    fila.getCell(12).alignment = { vertical: 'middle', wrapText: true }
    fila.getCell(13).alignment = { horizontal: 'right', vertical: 'middle' }
    celdaSiNo(fila.getCell(14), a.validarAjuste)
    celdaSiNo(fila.getCell(15), a.requiereManometro)
    celdaSiNo(fila.getCell(16), a.requiereNivel)
    fila.getCell(17).alignment = { vertical: 'middle', wrapText: true }
  }

  const anchos = [12, 18, 14, 6, 13, 13, 10, 14, 14, 9, 9, 28, 10, 14, 16, 14, 30]
  anchos.forEach((w, i) => {
    ws.getColumn(i + 1).width = w
  })
  ws.views = [{ state: 'frozen', ySplit: 1 }]
  ws.autoFilter = { from: 'A1', to: 'Q1' }
}

function descargarBlob(buf: ExcelJS.Buffer, nombreArchivo: string): void {
  const blob = new Blob([buf], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = nombreArchivo
  a.click()
  URL.revokeObjectURL(url)
}

/**
 * Genera y descarga un archivo `.xlsx` con el formato de Plan/Cierre de un día:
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
  llenarHojaCierre(ws, filas)
  const buf = await wb.xlsx.writeBuffer()
  descargarBlob(buf, `Cierre_Plan_${fecha}.xlsx`)
  return true
}

export type TipoConsolidadoRango = 'consolidado' | 'solo_cierre' | 'solo_planes'

/**
 * Exporta en un único archivo `.xlsx` el consolidado de un rango de fechas `[desde, hasta]`:
 * - Hoja `Cierre Consolidado` (11 columnas por fecha y cuadrilla)
 * - Hoja `Planes Consolidados (Pozos)` (todos los pozos asignados por fecha y cuadrilla)
 */
export async function exportarConsolidadoRangoExcel(
  desde: string,
  hasta: string,
  tipo: TipoConsolidadoRango,
  filasCierre: readonly FilaCierreCuadrilla[],
  cuadrillas: readonly Cuadrilla[],
  asignacionesRango: readonly AsignacionRec[],
  detalleDe: ReadonlyMap<string, DetalleObjetivo>,
): Promise<boolean> {
  const tieneCierre = filasCierre.length > 0
  const tienePlanes = asignacionesRango.some((a) => a.objetivoId.startsWith('pozo|'))
  if (tipo === 'solo_cierre' && !tieneCierre) return false
  if (tipo === 'solo_planes' && !tienePlanes) return false
  if (tipo === 'consolidado' && !tieneCierre && !tienePlanes) return false

  const { default: ExcelJSRuntime } = await import('exceljs')
  const wb = new ExcelJSRuntime.Workbook()

  if ((tipo === 'consolidado' || tipo === 'solo_cierre') && tieneCierre) {
    const wsCierre = wb.addWorksheet('Cierre Consolidado')
    llenarHojaCierre(wsCierre, filasCierre)
  }

  if ((tipo === 'consolidado' || tipo === 'solo_planes') && tienePlanes) {
    const wsPlanes = wb.addWorksheet('Planes Consolidados')
    llenarHojaPlanesConsolidados(wsPlanes, cuadrillas, asignacionesRango, detalleDe)
  }

  if (wb.worksheets.length === 0) return false
  const buf = await wb.xlsx.writeBuffer()
  const prefijo =
    tipo === 'solo_cierre'
      ? 'Cierre_Rango'
      : tipo === 'solo_planes'
        ? 'Planes_Rango'
        : 'Consolidado_Lago'
  descargarBlob(buf, `${prefijo}_${desde}_a_${hasta}.xlsx`)
  return true
}
