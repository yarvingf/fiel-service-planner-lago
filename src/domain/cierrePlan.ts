import type { Cuadrilla } from './cuadrilla'
import type { DetalleObjetivo } from './detalleAsignacion'
import type { AsignacionRec } from '@/state/asignacionesStore'

export const CLASIFICACIONES_TNP = ['Lancha', 'Mal tiempo', 'Otros'] as const
export type ClasificacionTnp = '' | (typeof CLASIFICACIONES_TNP)[number]

export type ModoItemPonderacion = 'directo' | 'cuenta'

export interface ItemPonderacion {
  id: string
  /** Nombre de la actividad (del Plan o extra que surja). */
  actividad: string
  /**
   * - 'directo': el usuario fija directamente el `porcentaje` que aporta esta línea
   *   (con `real` y `plan` opcionales para mostrar "14 de 19 - 30%").
   * - 'cuenta': aporta proporcionalmente `(real / plan) * pesoMax`.
   */
  modo: ModoItemPonderacion
  real: number | null
  plan: number | null
  /** Usado en modo 'directo': % directo que suma al total (ej. 30, 50). */
  porcentaje: number
  /** Usado en modo 'cuenta': peso máximo (0-100) si se cumple el 100% de `real/plan`. */
  pesoMax: number
}

export interface CierreCuadrillaGuardado {
  id: string
  fecha: string
  cuadrillaId: string
  campo: string
  numeroCuadrilla: string
  actividad: string
  plan: number
  real: number
  ponderaciones: ItemPonderacion[]
  tnpHoras: number
  clasificacion: ClasificacionTnp
  observaciones: string
}

export interface FilaCierreCuadrilla extends CierreCuadrillaGuardado {
  cuadrillaNombre: string
  cuadrillaColor: string
  /** Cuántos pozos asignados a esta cuadrilla hoy fueron detectados en el reporte del Lector. */
  detectadosEnReporte: number
  /** Total de pozos asignados originalmente en el Plan del día para esta cuadrilla. */
  planOriginal: number
}

const RE_CUADRILLA = /^(CT|BL)\s*#?\s*(\d+)$/i

/** Normaliza una sub-actividad para comparar duplicados (sin acentos, minúsculas, espacios colapsados). */
function claveSubActividad(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
}

/**
 * Descompone una cadena de actividad por `/` (ej. `"Toma de Parámetros/Nivel"`)
 * devolviendo cada parte limpia y sin vacíos.
 */
export function descomponerActividad(actividadCruda: string | null | undefined): string[] {
  if (!actividadCruda) return []
  return actividadCruda
    .split('/')
    .map((s) => s.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
}

/**
 * Une todas las actividades de las asignaciones de una cuadrilla descomponiendo
 * primero por `/` y eliminando cualquier sub-actividad redundante (insensible a
 * mayúsculas/acentos). Ej.:
 *   ["Toma de Parámetros/Nivel", "Toma de Parámetros/Arranque", "toma de parametros"]
 *   → "Toma de Parámetros/Nivel/Arranque"
 */
export function sintetizarActividadesCuadrilla(items: readonly AsignacionRec[]): string {
  return sintetizarCadenasActividad(items.map((a) => a.actividad))
}

/**
 * Dada cualquier lista de cadenas de actividad (de asignaciones o de ítems de
 * ponderación), las descompone por `/` y une las partes únicas sin redundancia.
 * Además, si una actividad genérica (ej. "Toma de Parámetros") ya está cubierta
 * por una más específica en la misma cuadrilla (ej. "Toma de Parámetros BES"),
 * conserva la específica y no repite la genérica.
 */
export function sintetizarCadenasActividad(
  actividades: readonly (string | null | undefined)[],
): string {
  const vistas = new Map<string, string>()
  for (const act of actividades) {
    for (const parte of descomponerActividad(act)) {
      const clave = claveSubActividad(parte)
      if (!clave || vistas.has(clave)) continue
      vistas.set(clave, parte)
    }
  }
  const entradas = [...vistas.entries()]
  // Si existe "toma de parametros bes" y también "toma de parametros", omitir el prefijo redundante
  const filtradas = entradas.filter(
    ([claveA]) =>
      !entradas.some(
        ([claveB]) => claveB !== claveA && claveB.startsWith(`${claveA} `),
      ),
  )
  return filtradas.length > 0 ? filtradas.map(([, original]) => original).join('/') : 'Por definir'
}

/** Limpia sub-actividades repetidas dentro de una misma cadena separada por `/`. */
export function normalizarEtiquetaActividad(actividadCruda: string): string {
  const partes = descomponerActividad(actividadCruda)
  const vistas = new Set<string>()
  const limpias: string[] = []
  for (const p of partes) {
    const k = claveSubActividad(p)
    if (!k || vistas.has(k)) continue
    vistas.add(k)
    limpias.push(p)
  }
  return limpias.join('/')
}

/**
 * Fusiona ítems de ponderación que hayan quedado con el mismo nombre de actividad
 * (por ejemplo, cuando a "Toma de Parámetros/Muestra" se le elimina "Muestra" y
 * pasa a llamarse "Toma de Parámetros", fusionándose con el otro "Toma de Parámetros").
 */
export function fusionarItemsPonderacion(
  items: readonly ItemPonderacion[],
): ItemPonderacion[] {
  const porClave = new Map<string, ItemPonderacion>()
  const sinClave: ItemPonderacion[] = []

  for (const raw of items) {
    const etiquetaLimpia = normalizarEtiquetaActividad(raw.actividad) || raw.actividad.trim()
    const clave = claveSubActividad(etiquetaLimpia)
    if (!clave) {
      sinClave.push(raw)
      continue
    }
    const existente = porClave.get(clave)
    if (!existente) {
      porClave.set(clave, { ...raw, actividad: etiquetaLimpia })
    } else {
      const tieneReal = existente.real !== null || raw.real !== null
      const tienePlan = existente.plan !== null || raw.plan !== null
      porClave.set(clave, {
        ...existente,
        real: tieneReal ? (existente.real ?? 0) + (raw.real ?? 0) : null,
        plan: tienePlan ? (existente.plan ?? 0) + (raw.plan ?? 0) : null,
        porcentaje: Math.round((existente.porcentaje + raw.porcentaje) * 100) / 100,
        pesoMax: Math.min(100, Math.round((existente.pesoMax + raw.pesoMax) * 100) / 100),
      })
    }
  }

  return [...porClave.values(), ...sinClave]
}

/**
 * Elimina una sub-actividad (separada por `/`) de un ítem de ponderación.
 * - Si el ítem tenía varias partes (ej. `"Toma de Parámetros/Muestra"`) y se
 *   elimina `"Muestra"`, queda `"Toma de Parámetros"` y se fusiona automáticamente
 *   con cualquier otro ítem que ya sea `"Toma de Parámetros"`.
 * - Si era la única parte del ítem, elimina el ítem completo.
 */
export function quitarSubActividadDeItem(
  items: readonly ItemPonderacion[],
  itemId: string,
  subActividadAEliminar: string,
): ItemPonderacion[] {
  const claveQuitar = claveSubActividad(subActividadAEliminar)
  const modificados: ItemPonderacion[] = []

  for (const it of items) {
    if (it.id !== itemId) {
      modificados.push(it)
      continue
    }
    const restantes = descomponerActividad(it.actividad).filter(
      (p) => claveSubActividad(p) !== claveQuitar,
    )
    if (restantes.length === 0) {
      // Si se quitó la única actividad que tenía la línea, se descarta la línea
      continue
    }
    modificados.push({
      ...it,
      actividad: restantes.join('/'),
    })
  }

  return fusionarItemsPonderacion(modificados)
}

/** Extrae el campo legible y el número de cuadrilla ("BL #1" → { campo: "Bachaquero Lago", numero: "1" }). */
export function desglosarCuadrilla(
  nombreCuadrilla: string,
  items: readonly AsignacionRec[],
  detalleDe: ReadonlyMap<string, DetalleObjetivo>,
): { campo: string; numero: string } {
  const m = RE_CUADRILLA.exec(nombreCuadrilla.trim())
  if (m) {
    const pref = m[1].toUpperCase()
    const num = m[2]
    return {
      campo: pref === 'BL' ? 'Bachaquero Lago' : 'Ceuta Treco',
      numero: num,
    }
  }
  const numMatch = /(\d+)/.exec(nombreCuadrilla)
  const numero = numMatch ? numMatch[1] : nombreCuadrilla

  let ba = 0
  let ct = 0
  for (const a of items) {
    const c = detalleDe.get(a.objetivoId)?.campo
    if (c === 'BA') ba++
    else if (c === 'VLC' || c === 'VLG') ct++
  }
  const campo = ba >= ct && ba > 0 ? 'Bachaquero Lago' : ct > 0 ? 'Ceuta Treco' : 'Bachaquero Lago'
  return { campo, numero }
}

/** Formatea `YYYY-MM-DD` como `DD/MM/YYYY` (formato de la tabla de control). */
export function formatearFechaBarra(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!m) return iso
  return `${m[3]}/${m[2]}/${m[1]}`
}

/** Calcula el porcentaje que aporta un ítem de ponderación individual. */
export function aportacionItemPonderacion(item: ItemPonderacion): number {
  if (item.modo === 'cuenta') {
    const plan = item.plan ?? 0
    const real = item.real ?? 0
    if (plan <= 0) return 0
    return (real / plan) * item.pesoMax
  }
  return Number.isFinite(item.porcentaje) ? item.porcentaje : 0
}

/**
 * Formatea una línea de ponderación tal como aparece en el reporte:
 * - Con cuenta (`real` y `plan` > 0): `"14 Toma de Parámetros 14 de 19 - 30%"`
 * - Solo con `real` (> 0): `"3 Arranque - 20%"`
 * - Sin cuenta (actividad especial/extra): `"Pozo Especial Preparación Arranque- 50%"`
 */
export function formatearLineaPonderacion(item: ItemPonderacion): string {
  const act = item.actividad.trim() || 'Actividad'
  const pct = Math.round(aportacionItemPonderacion(item) * 100) / 100
  const pctTexto = Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1)}%`

  const tieneReal = item.real !== null && item.real !== undefined && item.real >= 0
  const tienePlan = item.plan !== null && item.plan !== undefined && item.plan > 0

  if (tieneReal && tienePlan) {
    return `${item.real} ${act} ${item.real} de ${item.plan} - ${pctTexto}`
  }
  if (tieneReal && (item.real ?? 0) > 0) {
    return `${item.real} ${act} - ${pctTexto}`
  }
  return `${act}- ${pctTexto}`
}

/** Une todas las líneas de ponderación de la cuadrilla en un bloque multilínea. */
export function formatearTextoPonderacion(items: readonly ItemPonderacion[]): string {
  if (items.length === 0) return ''
  return items.map(formatearLineaPonderacion).join('\n')
}

/**
 * Calcula el Porcentaje (%) total de la fila:
 * - Si hay ítems en `ponderaciones`, es la suma de las aportaciones de cada ítem.
 * - Si no hay ítems en `ponderaciones`, es `(real / plan) * 100`.
 */
export function calcularPorcentajeCierre(
  fila: Pick<FilaCierreCuadrilla, 'plan' | 'real' | 'ponderaciones'>,
): number {
  if (fila.ponderaciones.length > 0) {
    const suma = fila.ponderaciones.reduce((acc, it) => acc + aportacionItemPonderacion(it), 0)
    return Math.round(suma * 100) / 100
  }
  if (fila.plan <= 0) return 0
  return Math.round((fila.real / fila.plan) * 10000) / 100
}

/**
 * Genera los ítems iniciales de ponderación agrupando por pozo (1 pozo = 1 unidad,
 * sin discretizar un mismo pozo en múltiples sub-actividades): la suma de `plan`
 * de las líneas coincide exactamente con el total de pozos asignados a la cuadrilla.
 */
export function crearPonderacionesDesdePlan(
  itemsCuadrilla: readonly AsignacionRec[],
  pozosMencionados: ReadonlySet<string>,
): ItemPonderacion[] {
  if (itemsCuadrilla.length === 0) return []
  const porClave = new Map<string, { etiqueta: string; plan: number; real: number }>()
  for (const a of itemsCuadrilla) {
    // Limpia redundancias internas de esa misma asignación pero mantiene 1 pozo = 1 grupo
    const partes = descomponerActividad(a.actividad)
    const vistas = new Set<string>()
    const limpias: string[] = []
    for (const p of partes) {
      const k = claveSubActividad(p)
      if (!k || vistas.has(k)) continue
      vistas.add(k)
      limpias.push(p)
    }
    const etiqueta = limpias.length > 0 ? limpias.join('/') : 'Toma de Parámetros'
    const clave = claveSubActividad(etiqueta)
    const pozoId = a.objetivoId.startsWith('pozo|') ? a.objetivoId.slice(5) : a.objetivoId
    const mencionado = pozosMencionados.has(pozoId)

    const prev = porClave.get(clave) ?? { etiqueta, plan: 0, real: 0 }
    prev.plan += 1
    if (mencionado) prev.real += 1
    porClave.set(clave, prev)
  }

  const totalPlan = itemsCuadrilla.length
  const entradas = [...porClave.values()]
  return entradas.map(({ etiqueta, plan, real }, idx) => {
    const pesoSugerido = Math.round((plan / totalPlan) * 100)
    const pctProporcional = plan > 0 ? Math.round((real / plan) * pesoSugerido) : 0
    return {
      id: `pond-${idx}-${etiqueta}`,
      actividad: etiqueta,
      modo: 'cuenta',
      real,
      plan,
      porcentaje: pctProporcional,
      pesoMax: pesoSugerido,
    }
  })
}

/**
 * Construye las filas del formato de Plan/Cierre para todas las cuadrillas con
 * asignaciones en `fecha` (más cualquier cuadrilla que ya tenga un cierre guardado ese día).
 */
export function construirFilasCierreDia(
  fecha: string,
  cuadrillas: readonly Cuadrilla[],
  asignaciones: readonly AsignacionRec[],
  detalleDe: ReadonlyMap<string, DetalleObjetivo>,
  pozosMencionados: ReadonlySet<string>,
  guardadosPorCuadrilla: ReadonlyMap<string, CierreCuadrillaGuardado>,
): FilaCierreCuadrilla[] {
  const delDia = asignaciones.filter(
    (a) => a.fecha === fecha && a.objetivoId.startsWith('pozo|'),
  )

  const porCuadrilla = new Map<string, AsignacionRec[]>()
  for (const a of delDia) {
    let arr = porCuadrilla.get(a.cuadrillaId)
    if (!arr) porCuadrilla.set(a.cuadrillaId, (arr = []))
    arr.push(a)
  }

  // Incluir cuadrillas con asignaciones hoy o con cierre guardado hoy
  const idsOrdenados: string[] = []
  for (const c of cuadrillas) {
    if (porCuadrilla.has(c.id) || guardadosPorCuadrilla.has(c.id)) {
      idsOrdenados.push(c.id)
    }
  }
  for (const cid of porCuadrilla.keys()) {
    if (!idsOrdenados.includes(cid)) idsOrdenados.push(cid)
  }

  const mapaCuad = new Map(cuadrillas.map((c) => [c.id, c]))

  return idsOrdenados.map((cid) => {
    const cuad = mapaCuad.get(cid)
    const items = porCuadrilla.get(cid) ?? []
    const nombreCuad = cuad?.nombre ?? 'Sin cuadrilla'
    const colorCuad = cuad?.color ?? '#9ca3af'
    const { campo, numero } = desglosarCuadrilla(nombreCuad, items, detalleDe)

    // Actividades del Plan descompuestas por "/" y sin redundancias
    const actividadPlan = sintetizarActividadesCuadrilla(items)
    const planOriginal = items.length
    const detectados = items.filter((a) => pozosMencionados.has(a.objetivoId.slice(5))).length

    const guardado = guardadosPorCuadrilla.get(cid)
    if (guardado) {
      return {
        ...guardado,
        cuadrillaNombre: nombreCuad,
        cuadrillaColor: colorCuad,
        detectadosEnReporte: detectados,
        planOriginal,
      }
    }

    return {
      id: `${fecha}|${cid}`,
      fecha,
      cuadrillaId: cid,
      cuadrillaNombre: nombreCuad,
      cuadrillaColor: colorCuad,
      campo,
      numeroCuadrilla: numero,
      actividad: actividadPlan,
      plan: planOriginal,
      real: detectados,
      ponderaciones: [],
      tnpHoras: 0,
      clasificacion: '',
      observaciones: '',
      detectadosEnReporte: detectados,
      planOriginal,
    }
  })
}

/**
 * Construye todas las filas de cierre consolidadas para un rango de fechas `[desde, hasta]`,
 * combinando para cada fecha con actividad tanto los cierres ya guardados como
 * las asignaciones del Plan de ese día.
 */
export function construirFilasCierreRango(
  cuadrillas: readonly Cuadrilla[],
  asignacionesRango: readonly AsignacionRec[],
  cierresRango: readonly CierreCuadrillaGuardado[],
  detalleDe: ReadonlyMap<string, DetalleObjetivo>,
): FilaCierreCuadrilla[] {
  const fechasSet = new Set<string>()
  for (const a of asignacionesRango) {
    if (a.objetivoId.startsWith('pozo|')) fechasSet.add(a.fecha)
  }
  for (const c of cierresRango) {
    fechasSet.add(c.fecha)
  }

  const fechasOrdenadas = [...fechasSet].sort((a, b) => a.localeCompare(b))
  const out: FilaCierreCuadrilla[] = []

  for (const f of fechasOrdenadas) {
    const asigsDia = asignacionesRango.filter((a) => a.fecha === f)
    const cierresDia = new Map<string, CierreCuadrillaGuardado>()
    for (const c of cierresRango) {
      if (c.fecha === f) cierresDia.set(c.cuadrillaId, c)
    }
    const filasDia = construirFilasCierreDia(
      f,
      cuadrillas,
      asigsDia,
      detalleDe,
      new Set(),
      cierresDia,
    )
    out.push(...filasDia)
  }

  return out
}

/**
 * Genera texto TSV (separado por tabulaciones) con las 11 columnas exactas para
 * pegar directamente en Excel respetando saltos de línea dentro de Ponderación.
 */
export function filasCierreATsv(
  filas: readonly FilaCierreCuadrilla[],
  incluirEncabezado = true,
): string {
  const escCelda = (val: string) => {
    if (val.includes('\n') || val.includes('\t') || val.includes('"')) {
      return `"${val.replace(/"/g, '""')}"`
    }
    return val
  }

  const lineas: string[] = []
  if (incluirEncabezado) {
    lineas.push(
      [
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
      ].join('\t'),
    )
  }

  for (const f of filas) {
    const pct = calcularPorcentajeCierre(f).toFixed(2)
    const pond = formatearTextoPonderacion(f.ponderaciones)
    const tnp = f.tnpHoras > 0 ? f.tnpHoras.toFixed(2) : ''
    lineas.push(
      [
        formatearFechaBarra(f.fecha),
        escCelda(f.campo),
        escCelda(f.numeroCuadrilla),
        escCelda(f.actividad),
        String(f.plan),
        String(f.real),
        pct,
        escCelda(pond),
        tnp,
        f.clasificacion,
        escCelda(f.observaciones),
      ].join('\t'),
    )
  }

  return lineas.join('\n')
}

export interface SugerenciaTnpCuadrilla {
  cuadrillaId: string
  tnpHoras: number | null
  clasificacion: ClasificacionTnp
  observacion: string
}

const RE_LANCHA = /\b(lanchas?|combustible|muelle|zarpe|embarcaci[oó]n|motor|gabarras?|remolcador)\b/i
const RE_MAL_TIEMPO = /\b(mal\s+tiempo|lluvias?|oleajes?|chubascos?|vientos?|tormentas?|condici[oó]n\s+clim[aá]tica|clima)\b/i
const RE_NOVEDAD_TNP = /\b(esperas?|demoras?|tnp|retrasos?|diferidos?|pendientes?\s+por|sin\s+lancha|surtiendo|falla)\b/i

/** Extrae horas decimales de una línea ("1 hora", "1.5 hrs", "45 min", "1h 30m"). */
export function extraerHorasDeLinea(linea: string): number | null {
  // Patrón compuesto: "1h 30m" / "1 hr 30 min"
  const mComp = /(\d+)\s*(?:h|hr|hrs|horas?)\s*(?:y\s*|con\s*)?(\d+)\s*(?:m|min|mins|minutos?)\b/i.exec(linea)
  if (mComp) {
    const h = Number(mComp[1])
    const m = Number(mComp[2])
    return Math.round((h + m / 60) * 100) / 100
  }
  // Solo horas: "1 hora", "1,5 hrs", "2.5 horas"
  const mHrs = /(\d+(?:[.,]\d+)?)\s*(?:h|hr|hrs|horas?)\b/i.exec(linea)
  if (mHrs) {
    return Math.round(Number(mHrs[1].replace(',', '.')) * 100) / 100
  }
  // Solo minutos: "45 min", "30 minutos"
  const mMin = /(\d+)\s*(?:min|mins|minutos?)\b/i.exec(linea)
  if (mMin) {
    return Math.round((Number(mMin[1]) / 60) * 100) / 100
  }
  return null
}

/** Clasifica una línea de novedad en 'Lancha', 'Mal tiempo', 'Otros' o ''. */
export function clasificarLineaTnp(linea: string): ClasificacionTnp {
  if (RE_LANCHA.test(linea)) return 'Lancha'
  if (RE_MAL_TIEMPO.test(linea)) return 'Mal tiempo'
  if (RE_NOVEDAD_TNP.test(linea)) return 'Otros'
  return ''
}

/** Suma `dias` a una fecha `YYYY-MM-DD` devolviendo `YYYY-MM-DD`. */
export function sumarDiasIso(fechaIso: string, dias: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fechaIso)
  if (!m) return fechaIso
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  dt.setUTCDate(dt.getUTCDate() + dias)
  return dt.toISOString().slice(0, 10)
}

/**
 * Analiza las líneas del reporte y asocia cada segmento a la cuadrilla activa
 * en ese tramo del texto (por encabezado de cuadrilla o por los pozos de esa
 * cuadrilla mencionados en las líneas previas), extrayendo sugerencias de
 * `tnpHoras`, `clasificacion` ('Lancha' | 'Mal tiempo' | 'Otros') y `observacion`.
 */
export function detectarSugerenciasTnpEnReporte(
  texto: string,
  cuadrillas: readonly Cuadrilla[],
  pozoIdACuadrillaId: ReadonlyMap<string, string>,
  lineaIdxACuadrillaPorPozo: ReadonlyMap<number, string>,
): Map<string, SugerenciaTnpCuadrilla> {
  const resultado = new Map<string, SugerenciaTnpCuadrilla>()
  if (!texto.trim() || cuadrillas.length === 0) return resultado

  // Construir patrones de reconocimiento de encabezado de cuadrilla
  const patronesCuadrilla = cuadrillas.map((c) => {
    const m = /^(CT|BL)\s*#?\s*(\d+)$/i.exec(c.nombre.trim())
    const regexes: RegExp[] = [
      new RegExp(`\\b${c.nombre.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'),
    ]
    if (m) {
      const pref = m[1].toUpperCase()
      const num = m[2]
      regexes.push(new RegExp(`\\b${pref}\\s*#?\\s*0*${num}\\b`, 'i'))
      regexes.push(
        new RegExp(
          `\\bcuadrilla\\s*(?:n[°ºo]?\\s*)?#?\\s*0*${num}\\b`,
          'i',
        ),
      )
    }
    return { cuadrilla: c, prefijo: m?.[1].toUpperCase() ?? null, regexes }
  })

  const lineas = texto.split('\n')
  let campoContexto: 'BL' | 'CT' | null = null
  let cuadrillaActualId: string | null =
    cuadrillas.length === 1 ? cuadrillas[0].id : null

  void pozoIdACuadrillaId

  for (let i = 0; i < lineas.length; i++) {
    const lineaCruda = lineas[i].trim()
    if (!lineaCruda) continue

    if (/bachaquero/i.test(lineaCruda)) campoContexto = 'BL'
    else if (/ceuta|treco/i.test(lineaCruda)) campoContexto = 'CT'

    // 1. ¿La línea menciona explícitamente una cuadrilla?
    const candidatas = patronesCuadrilla.filter((p) =>
      p.regexes.some((rx) => rx.test(lineaCruda)),
    )
    if (candidatas.length === 1) {
      cuadrillaActualId = candidatas[0].cuadrilla.id
    } else if (candidatas.length > 1 && campoContexto) {
      const delCampo = candidatas.find((c) => c.prefijo === campoContexto)
      cuadrillaActualId = (delCampo ?? candidatas[0]).cuadrilla.id
    }

    // 2. Si la línea tiene pozos de una cuadrilla del plan, actualiza el contexto
    const cuadDePozosLinea = lineaIdxACuadrillaPorPozo.get(i)
    if (cuadDePozosLinea) {
      cuadrillaActualId = cuadDePozosLinea
    }

    if (!cuadrillaActualId) continue

    // 3. Evaluar si la línea describe TNP / espera / observación operativa
    const clasif = clasificarLineaTnp(lineaCruda)
    const horas = extraerHorasDeLinea(lineaCruda)
    const esLineaObservacion =
      /^(\*|•|-|obs(?:ervaci[oó]n(?:es)?)?:?|nota:?|novedad:?|tnp:?)/i.test(lineaCruda) &&
      (clasif !== '' || horas !== null)

    if (clasif !== '' || (horas !== null && RE_NOVEDAD_TNP.test(lineaCruda)) || esLineaObservacion) {
      const limpia = lineaCruda
        .replace(/^(\*|•|-|\s)+/, '')
        .replace(/^(obs(?:ervaci[oó]n(?:es)?)?|nota|novedad|tnp)\s*:\s*/i, '')
        .trim()

      const previa = resultado.get(cuadrillaActualId)
      if (!previa) {
        resultado.set(cuadrillaActualId, {
          cuadrillaId: cuadrillaActualId,
          tnpHoras: horas,
          clasificacion: clasif || 'Otros',
          observacion: limpia,
        })
      } else {
        resultado.set(cuadrillaActualId, {
          cuadrillaId: cuadrillaActualId,
          tnpHoras:
            previa.tnpHoras !== null && horas !== null
              ? Math.round((previa.tnpHoras + horas) * 100) / 100
              : (previa.tnpHoras ?? horas),
          clasificacion:
            previa.clasificacion && previa.clasificacion !== 'Otros'
              ? previa.clasificacion
              : clasif || previa.clasificacion,
          observacion: previa.observacion.includes(limpia)
            ? previa.observacion
            : `${previa.observacion}; ${limpia}`,
        })
      }
    }
  }

  return resultado
}
