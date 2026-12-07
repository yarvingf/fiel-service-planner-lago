import { useEffect, useMemo, useRef, useState } from 'react'
import { useDatosStore } from '@/state/datosStore'
import { useAsignacionesStore, type AsignacionRec, type IdObjetivo } from '@/state/asignacionesStore'
import { useAuthStore } from '@/state/authStore'
import { tokenizarReportePozos, type EntradaIndiceReporte } from '@/domain/parserCoa'
import { construirIndicePozos, resolverPozoPorCodigo } from '@/domain/resolverPozo'
import { construirDetalleObjetivos } from '@/domain/detalleAsignacion'
import { formatearFecha } from '@/domain/fecha'
import {
  CLASIFICACIONES_TNP,
  aportacionItemPonderacion,
  calcularPorcentajeCierre,
  construirFilasCierreDia,
  crearPonderacionesDesdePlan,
  descomponerActividad,
  detectarSugerenciasTnpEnReporte,
  filasCierreATsv,
  formatearFechaBarra,
  formatearLineaPonderacion,
  formatearTextoPonderacion,
  fusionarItemsPonderacion,
  quitarSubActividadDeItem,
  sintetizarCadenasActividad,
  sumarDiasIso,
  type CierreCuadrillaGuardado,
  type ClasificacionTnp,
  type FilaCierreCuadrilla,
  type ItemPonderacion,
  type ModoItemPonderacion,
} from '@/domain/cierrePlan'
import { copiarAsignaciones, guardarCierresDia, listarCierresDia } from '@/data/persistencia'
import { exportarCierreExcel } from '@/data/exportarCierreExcel'
import { COLORES_ESTATUS } from '@/map/capasMarcadores'
import { mapaInstancia } from '@/map/mapaInstancia'
import './ModalLectorReporte.css'

interface Props {
  onCerrar: () => void
}

type OrdenIndice = 'aparicion' | 'codigo'

interface InfoPlanHoy {
  asignacion: AsignacionRec
  cuadrillaNombre: string
  cuadrillaColor: string
}

interface InfoPozoResuelto {
  pozoId: string
  codigoReal: string
  estatus: 'Abierto' | 'Cerrado' | 'Indeterminado' | null
  ef: string
  mg: string
  lat: number | null
  lon: number | null
  reemplazado: boolean
  planHoy: InfoPlanHoy | null
}

/**
 * Lector inteligente de reportes largos + tabla de Formato de Plan/Cierre diario:
 * - Normaliza códigos de pozo (BA / VLC / VLG), los resalta con su estatus y
 *   cruza contra el Plan del día.
 * - Incluye la tabla de cierre por cuadrilla con las 11 columnas:
 *   Fecha | Campo | C# | Actividad | Plan | Real | Porcentaje (%) | Ponderación | TNP (Hrs) | Clasific | Observaciones
 */
export function ModalLectorReporte({ onCerrar }: Props) {
  const { pozos, instalaciones, verDetalle } = useDatosStore()
  const { asignaciones, cuadrillas, fecha, agregarASeleccion } = useAsignacionesStore()
  const usuarioId = useAuthStore((s) => s.sesion?.user.id ?? '')
  const puedeEditar = useAuthStore((s) => s.perfil?.rol === 'planificador')

  const [texto, setTexto] = useState('')
  const [modoEdicion, setModoEdicion] = useState(true)
  const [busquedaIndice, setBusquedaIndice] = useState('')
  const [ordenIndice, setOrdenIndice] = useState<OrdenIndice>('aparicion')
  const [soloEnPlan, setSoloEnPlan] = useState(false)
  const [verPlanLateral, setVerPlanLateral] = useState(false)
  const [vistaPrincipal, setVistaPrincipal] = useState<'lector' | 'cierre'>('lector')
  const [ocurrenciaActiva, setOcurrenciaActiva] = useState<number | null>(null)
  const [lineaActiva, setLineaActiva] = useState<number | null>(null)
  const [cursorPorPozo, setCursorPorPozo] = useState<Record<string, number>>({})
  const [copiadoNorm, setCopiadoNorm] = useState(false)
  const [msgSeleccion, setMsgSeleccion] = useState('')

  // Estado del Formato de Plan / Cierre por cuadrilla
  const [guardadosRemotos, setGuardadosRemotos] = useState<Map<string, CierreCuadrillaGuardado>>(
    new Map(),
  )
  const [edicionesCierre, setEdicionesCierre] = useState<Map<string, Partial<CierreCuadrillaGuardado>>>(
    new Map(),
  )
  const [cuadrillaEditandoPond, setCuadrillaEditandoPond] = useState<string | null>(null)
  const [cuadrillaViendoDesglose, setCuadrillaViendoDesglose] = useState<string | null>(null)
  const [unidadTnp, setUnidadTnp] = useState<'hrs' | 'min'>('hrs')
  const [guardandoCierre, setGuardandoCierre] = useState(false)
  const [msgCierre, setMsgCierre] = useState('')
  const [copiadoTsv, setCopiadoTsv] = useState(false)

  const contenedorLecturaRef = useRef<HTMLDivElement>(null)
  const refsOcurrencia = useRef<Map<number, HTMLElement>>(new Map())

  useEffect(() => {
    let cancelado = false
    void listarCierresDia(fecha).then((lista) => {
      if (cancelado) return
      setGuardadosRemotos(new Map(lista.map((c) => [c.cuadrillaId, c])))
      setEdicionesCierre(new Map())
    })
    return () => {
      cancelado = true
    }
  }, [fecha])

  const indiceCatalogo = useMemo(() => construirIndicePozos(pozos), [pozos])
  const detalleDe = useMemo(
    () => construirDetalleObjetivos(pozos, instalaciones),
    [pozos, instalaciones],
  )
  const cuadrillasPorId = useMemo(
    () => new Map(cuadrillas.map((c) => [c.id, c])),
    [cuadrillas],
  )

  /** Mapa `pozoId` → asignación del plan del día con su cuadrilla y color. */
  const planHoyPorPozoId = useMemo(() => {
    const m = new Map<string, InfoPlanHoy>()
    for (const a of asignaciones) {
      if (a.fecha !== fecha || !a.objetivoId.startsWith('pozo|')) continue
      const pozoId = a.objetivoId.slice(5)
      const c = cuadrillasPorId.get(a.cuadrillaId)
      m.set(pozoId, {
        asignacion: a,
        cuadrillaNombre: c?.nombre ?? 'Sin cuadrilla',
        cuadrillaColor: c?.color ?? '#9ca3af',
      })
    }
    return m
  }, [asignaciones, fecha, cuadrillasPorId])

  const resultado = useMemo(() => tokenizarReportePozos(texto), [texto])

  /** Mapa de código normalizado del reporte → datos reales del pozo en el universo + cruce con plan. */
  const resueltosPorCodigo = useMemo(() => {
    const m = new Map<string, InfoPozoResuelto>()
    for (const item of resultado.indice) {
      const match = resolverPozoPorCodigo(item.codigo, indiceCatalogo)
      if (!match) continue
      const p = match.pozo
      const det = detalleDe.get(`pozo|${p.id}`)
      m.set(item.codigo, {
        pozoId: p.id,
        codigoReal: p.codigo,
        estatus: det?.estatus ?? null,
        ef: det?.ef ?? '',
        mg: det?.mg ?? '',
        lat: p.lat,
        lon: p.lon,
        reemplazado: p.reemplazado,
        planHoy: planHoyPorPozoId.get(p.id) ?? null,
      })
    }
    return m
  }, [resultado.indice, indiceCatalogo, detalleDe, planHoyPorPozoId])

  /** Mapa inverso `pozoId` → entrada del índice del reporte. */
  const entradaReportePorPozoId = useMemo(() => {
    const m = new Map<string, EntradaIndiceReporte>()
    for (const e of resultado.indice) {
      const info = resueltosPorCodigo.get(e.codigo)
      if (info && !m.has(info.pozoId)) m.set(info.pozoId, e)
    }
    return m
  }, [resultado.indice, resueltosPorCodigo])

  const pozosMencionadosSet = useMemo(
    () => new Set(entradaReportePorPozoId.keys()),
    [entradaReportePorPozoId],
  )

  /** Sugerencias automáticas de TNP, Clasificación y Observaciones extraídas del reporte por cuadrilla. */
  const sugerenciasTnpPorCuadrilla = useMemo(() => {
    const pozoACuad = new Map<string, string>()
    for (const [pid, info] of planHoyPorPozoId.entries()) {
      pozoACuad.set(pid, info.asignacion.cuadrillaId)
    }
    const lineaACuad = new Map<number, string>()
    for (const l of resultado.lineas) {
      for (const tok of l.tokens) {
        if (tok.tipo !== 'pozo') continue
        const res = resueltosPorCodigo.get(tok.codigo)
        if (res?.planHoy) {
          lineaACuad.set(l.lineaIdx, res.planHoy.asignacion.cuadrillaId)
          break
        }
      }
    }
    return detectarSugerenciasTnpEnReporte(texto, cuadrillas, pozoACuad, lineaACuad)
  }, [texto, cuadrillas, planHoyPorPozoId, resultado.lineas, resueltosPorCodigo])

  /** Cantidad de pozos del reporte que están en el Plan del día. */
  const conteoEnPlan = useMemo(
    () =>
      resultado.indice.filter((e) => resueltosPorCodigo.get(e.codigo)?.planHoy != null).length,
    [resultado.indice, resueltosPorCodigo],
  )

  /** Resumen del Plan del día agrupado por cuadrilla para el panel lateral. */
  const gruposPlanHoy = useMemo(() => {
    const delDia = asignaciones.filter(
      (a) => a.fecha === fecha && a.objetivoId.startsWith('pozo|'),
    )
    const grupos = cuadrillas
      .map((c) => ({
        id: c.id,
        nombre: c.nombre,
        color: c.color,
        items: delDia
          .filter((a) => a.cuadrillaId === c.id)
          .sort((x, y) => (x.prioridad ?? 999) - (y.prioridad ?? 999) || x.codigo.localeCompare(y.codigo)),
      }))
      .filter((g) => g.items.length > 0)

    const huerfanos = delDia.filter((a) => !cuadrillasPorId.has(a.cuadrillaId))
    if (huerfanos.length > 0) {
      grupos.push({
        id: '__huerfanos__',
        nombre: 'Sin cuadrilla',
        color: '#9ca3af',
        items: huerfanos,
      })
    }
    return { grupos, totalPozosPlan: delDia.length }
  }, [asignaciones, fecha, cuadrillas, cuadrillasPorId])

  /** Filas de la tabla de Formato de Plan/Cierre combinando base + ediciones locales. */
  const filasCierre = useMemo<FilaCierreCuadrilla[]>(() => {
    const base = construirFilasCierreDia(
      fecha,
      cuadrillas,
      asignaciones,
      detalleDe,
      pozosMencionadosSet,
      guardadosRemotos,
    )
    return base.map((f) => {
      const ed = edicionesCierre.get(f.cuadrillaId)
      return ed ? { ...f, ...ed } : f
    })
  }, [fecha, cuadrillas, asignaciones, detalleDe, pozosMencionadosSet, guardadosRemotos, edicionesCierre])

  const editarFilaCierre = (cuadrillaId: string, cambios: Partial<CierreCuadrillaGuardado>) => {
    setEdicionesCierre((prev) => {
      const n = new Map(prev)
      n.set(cuadrillaId, { ...n.get(cuadrillaId), ...cambios })
      return n
    })
  }

  const sincronizarRealDesdeLector = () => {
    for (const f of filasCierre) {
      editarFilaCierre(f.cuadrillaId, { real: f.detectadosEnReporte })
    }
    setMsgCierre('✓ Columna Real actualizada con los pozos detectados en el reporte')
    setTimeout(() => setMsgCierre(''), 2500)
  }

  const aplicarSugerenciaTnpCuadrilla = (cuadrillaId: string) => {
    const sug = sugerenciasTnpPorCuadrilla.get(cuadrillaId)
    if (!sug) return
    const patch: Partial<CierreCuadrillaGuardado> = {}
    if (sug.tnpHoras !== null) patch.tnpHoras = sug.tnpHoras
    if (sug.clasificacion) patch.clasificacion = sug.clasificacion
    if (sug.observacion) patch.observaciones = sug.observacion
    editarFilaCierre(cuadrillaId, patch)
  }

  const aplicarTodasSugerenciasTnp = () => {
    let aplicadas = 0
    for (const f of filasCierre) {
      if (sugerenciasTnpPorCuadrilla.has(f.cuadrillaId)) {
        aplicarSugerenciaTnpCuadrilla(f.cuadrillaId)
        aplicadas++
      }
    }
    if (aplicadas > 0) {
      setMsgCierre(`✓ TNP y Observaciones autocompletados en ${aplicadas} cuadrilla(s)`)
      setTimeout(() => setMsgCierre(''), 2800)
    }
  }

  const guardarTablaCierre = async () => {
    setGuardandoCierre(true)
    try {
      const { remota } = await guardarCierresDia(fecha, filasCierre)
      const nuevoMapa = new Map<string, CierreCuadrillaGuardado>()
      for (const f of filasCierre) nuevoMapa.set(f.cuadrillaId, f)
      setGuardadosRemotos(nuevoMapa)
      setEdicionesCierre(new Map())
      setMsgCierre(
        remota
          ? '✓ Cierre guardado en Supabase'
          : '✓ Cierre guardado localmente (ejecuta migración 0013 para sincronizar en Supabase)',
      )
      setTimeout(() => setMsgCierre(''), 3200)
    } finally {
      setGuardandoCierre(false)
    }
  }

  const copiarFilasExcel = async (conEncabezado: boolean) => {
    if (filasCierre.length === 0) return
    const tsv = filasCierreATsv(filasCierre, conEncabezado)
    try {
      await navigator.clipboard.writeText(tsv)
      setCopiadoTsv(true)
      setTimeout(() => setCopiadoTsv(false), 2000)
    } catch {
      window.alert('No se pudo copiar al portapapeles')
    }
  }

  const indiceFiltrado = useMemo(() => {
    const q = busquedaIndice.trim().toUpperCase().replace(/[\s-]+/g, '')
    const base = resultado.indice.filter((e) => {
      const info = resueltosPorCodigo.get(e.codigo)
      if (soloEnPlan && !info?.planHoy) return false
      if (!q) return true
      const cod = e.codigo.toUpperCase().replace(/[\s-]+/g, '')
      const real = (info?.codigoReal ?? '').toUpperCase().replace(/[\s-]+/g, '')
      const ef = (info?.ef ?? '').toUpperCase()
      const mg = (info?.mg ?? '').toUpperCase()
      const cuad = (info?.planHoy?.cuadrillaNombre ?? '').toUpperCase()
      return cod.includes(q) || real.includes(q) || ef.includes(q) || mg.includes(q) || cuad.includes(q)
    })

    if (ordenIndice === 'codigo') {
      return [...base].sort((a, b) => a.codigo.localeCompare(b.codigo))
    }
    return base
  }, [resultado.indice, busquedaIndice, ordenIndice, soloEnPlan, resueltosPorCodigo])

  const saltarAOcurrencia = (occIdx: number, lineaIdx?: number) => {
    setOcurrenciaActiva(occIdx)
    if (lineaIdx !== undefined) setLineaActiva(lineaIdx)
    const el = refsOcurrencia.current.get(occIdx)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }

  const alClicIndice = (entrada: EntradaIndiceReporte) => {
    if (modoEdicion) setModoEdicion(false)
    const total = entrada.ocurrencias.length
    const actual = cursorPorPozo[entrada.codigo] ?? -1
    const sigPos = (actual + 1) % total
    const occIdx = entrada.ocurrencias[sigPos]
    setCursorPorPozo((prev) => ({ ...prev, [entrada.codigo]: sigPos }))

    requestAnimationFrame(() => {
      const el = refsOcurrencia.current.get(occIdx)
      const lineaAttr = el?.getAttribute('data-linea')
      saltarAOcurrencia(occIdx, lineaAttr ? Number(lineaAttr) : entrada.primeraLinea)
    })
  }

  const verEnMapa = (codigo: string) => {
    const info = resueltosPorCodigo.get(codigo)
    if (!info) return
    if (info.lon !== null && info.lat !== null) {
      const map = mapaInstancia.current
      map?.flyTo({
        center: [info.lon, info.lat],
        zoom: Math.max(map.getZoom(), 14.5),
        duration: 900,
      })
    }
    verDetalle({ kind: 'pozo', id: info.pozoId })
  }

  const copiarTextoNormalizado = async () => {
    if (!resultado.textoNormalizado.trim()) return
    try {
      await navigator.clipboard.writeText(resultado.textoNormalizado)
      setCopiadoNorm(true)
      setTimeout(() => setCopiadoNorm(false), 2000)
    } catch {
      window.alert('No se pudo copiar al portapapeles')
    }
  }

  const seleccionarTodosEnMapa = () => {
    const ids: IdObjetivo[] = []
    for (const e of resultado.indice) {
      const info = resueltosPorCodigo.get(e.codigo)
      if (info && !info.reemplazado) ids.push(`pozo|${info.pozoId}`)
    }
    if (ids.length === 0) return
    agregarASeleccion(ids)
    setMsgSeleccion(`✓ ${ids.length} pozo(s) añadidos a la selección`)
    setTimeout(() => setMsgSeleccion(''), 2500)
  }

  const pozosActivosDetectados = useMemo(
    () =>
      resultado.indice.filter((e) => {
        const info = resueltosPorCodigo.get(e.codigo)
        return info && !info.reemplazado
      }).length,
    [resultado.indice, resueltosPorCodigo],
  )

  const filaPondActiva = cuadrillaEditandoPond
    ? filasCierre.find((f) => f.cuadrillaId === cuadrillaEditandoPond) ?? null
    : null

  const filaDesgloseActiva = cuadrillaViendoDesglose
    ? filasCierre.find((f) => f.cuadrillaId === cuadrillaViendoDesglose) ?? null
    : null

  return (
    <div className="lr-fondo" onClick={onCerrar}>
      <div
        className={`lr-modal${verPlanLateral || vistaPrincipal === 'cierre' ? ' lr-modal-con-plan' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="lr-cabecera">
          <div className="lr-titulo-bloque">
            <div className="lr-tabs-principales" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={vistaPrincipal === 'lector'}
                className={`lr-tab-principal${vistaPrincipal === 'lector' ? ' lr-tab-principal-activa' : ''}`}
                onClick={() => setVistaPrincipal('lector')}
              >
                🔎 Lector de Reportes
                {resultado.indice.length > 0 && (
                  <span className="lr-tab-pill">{resultado.indice.length} pozos</span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={vistaPrincipal === 'cierre'}
                className={`lr-tab-principal${vistaPrincipal === 'cierre' ? ' lr-tab-principal-activa' : ''}`}
                onClick={() => setVistaPrincipal('cierre')}
              >
                📊 Formato de Cierre / Control
                <span className="lr-tab-pill">{filasCierre.length} cuadrillas</span>
              </button>
            </div>
          </div>
          <div className="lr-cabecera-acciones">
            {vistaPrincipal === 'lector' && (
              <>
                <button
                  type="button"
                  className={`lr-btn${verPlanLateral ? ' lr-btn-activo' : ''}`}
                  onClick={() => setVerPlanLateral((v) => !v)}
                  title="Mostrar/ocultar lista de pozos del Plan del día a un lado"
                >
                  📅 Pozos del Plan ({gruposPlanHoy.totalPozosPlan})
                </button>
                {texto.trim() && (
                  <>
                    <button
                      type="button"
                      className={`lr-btn${!modoEdicion ? ' lr-btn-activo' : ''}`}
                      onClick={() => setModoEdicion((m) => !m)}
                      title="Alternar entre editar el texto crudo o la vista de lectura resaltada"
                    >
                      {modoEdicion ? '📖 Vista lectura' : '✎ Editar texto'}
                    </button>
                    <button
                      type="button"
                      className="lr-btn"
                      onClick={() => void copiarTextoNormalizado()}
                      title="Copia el reporte completo con todos los nombres de pozo ya normalizados"
                    >
                      {copiadoNorm ? '¡Copiado!' : '📋 Copiar normalizado'}
                    </button>
                    <button
                      type="button"
                      className="lr-btn"
                      onClick={() => {
                        setTexto('')
                        setModoEdicion(true)
                        setOcurrenciaActiva(null)
                        setLineaActiva(null)
                        setCursorPorPozo({})
                      }}
                    >
                      Limpiar
                    </button>
                  </>
                )}
              </>
            )}
            <button type="button" className="lr-cerrar" onClick={onCerrar} aria-label="Cerrar">
              ×
            </button>
          </div>
        </div>

        {vistaPrincipal === 'lector' && (
        <div className={`lr-cuerpo${verPlanLateral ? ' lr-cuerpo-con-plan' : ''}`}>
          {/* Columna izquierda: editor o visor del reporte con pozos resaltados */}
          <div className="lr-panel-texto">
            {modoEdicion ? (
              <div className="lr-editor-wrap">
                <textarea
                  className="lr-textarea"
                  value={texto}
                  onChange={(e) => setTexto(e.target.value)}
                  onPaste={(e) => {
                    const pegado = e.clipboardData.getData('text')
                    if (pegado && pegado.trim().length > 0 && !texto.trim()) {
                      e.preventDefault()
                      setTexto(pegado)
                      setModoEdicion(false)
                    }
                  }}
                  placeholder="Pega aquí el reporte de WhatsApp, correo o novedad operativa…&#10;&#10;Al pegar, se normalizarán y resaltarán automáticamente todos los pozos (BA, VLC, VLG), se cruzarán con el Plan del día y podrás completar la Tabla de Cierre abajo."
                  autoFocus
                />
                {texto.trim() && (
                  <div className="lr-editor-barra">
                    <span>
                      Detectados: <b>{resultado.indice.length}</b> pozo(s) únicos ·{' '}
                      <b>{resultado.totalOcurrencias}</b> menciones
                    </span>
                    <button
                      type="button"
                      className="lr-btn lr-btn-primario"
                      onClick={() => setModoEdicion(false)}
                    >
                      Analizar y leer →
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="lr-visor" ref={contenedorLecturaRef}>
                {resultado.lineas.map((linea) => {
                  const tienePozo = linea.tokens.some((t) => t.tipo === 'pozo')
                  const esLineaActiva = lineaActiva === linea.lineaIdx
                  return (
                    <div
                      key={linea.lineaIdx}
                      className={`lr-linea${tienePozo ? ' lr-linea-con-pozo' : ''}${esLineaActiva ? ' lr-linea-activa' : ''}`}
                    >
                      <span className="lr-num-linea">{linea.lineaIdx + 1}</span>
                      <span className="lr-linea-contenido">
                        {linea.tokens.length === 1 &&
                        linea.tokens[0].tipo === 'texto' &&
                        linea.tokens[0].texto === '' ? (
                          '\u00A0'
                        ) : (
                          linea.tokens.map((tok, idx) => {
                            if (tok.tipo === 'texto') {
                              return <span key={idx}>{tok.texto}</span>
                            }
                            const info = resueltosPorCodigo.get(tok.codigo)
                            const codigoMostrar = info?.codigoReal ?? tok.codigo
                            const colorEst = info?.estatus
                              ? COLORES_ESTATUS[info.estatus]
                              : undefined
                            const plan = info?.planHoy ?? null
                            const esActivo = ocurrenciaActiva === tok.ocurrenciaIdx
                            return (
                              <mark
                                key={idx}
                                ref={(el) => {
                                  if (el) refsOcurrencia.current.set(tok.ocurrenciaIdx, el)
                                  else refsOcurrencia.current.delete(tok.ocurrenciaIdx)
                                }}
                                data-linea={tok.lineaIdx}
                                className={`lr-chip-pozo${esActivo ? ' lr-chip-activo' : ''}${plan ? ' lr-chip-en-plan' : ''}${!info ? ' lr-chip-desconocido' : ''}`}
                                title={
                                  info
                                    ? `${codigoMostrar} (escrito "${tok.original}") · ${info.estatus ?? 'Sin estatus'}${plan ? ` · EN PLAN HOY: ${plan.cuadrillaNombre}${plan.asignacion.actividad ? ` (${plan.asignacion.actividad})` : ''}` : ''}${info.mg ? ` · MG ${info.mg}` : ''}${info.ef ? ` · ${info.ef}` : ''} — Clic para ver en el mapa`
                                    : `${tok.codigo} (escrito "${tok.original}") · No encontrado en el catálogo`
                                }
                                onClick={() => {
                                  setOcurrenciaActiva(tok.ocurrenciaIdx)
                                  setLineaActiva(tok.lineaIdx)
                                  verEnMapa(tok.codigo)
                                }}
                              >
                                {colorEst && (
                                  <span
                                    className="lr-chip-bolita"
                                    style={{ background: colorEst }}
                                  />
                                )}
                                <span className="lr-chip-codigo">{codigoMostrar}</span>
                                {plan && (
                                  <span
                                    className="lr-chip-plan-tag"
                                    style={{
                                      background: plan.cuadrillaColor,
                                    }}
                                  >
                                    {plan.cuadrillaNombre}
                                  </span>
                                )}
                              </mark>
                            )
                          })
                        )}
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {/* Columna derecha: índice de pozos normalizados para saltar al segmento */}
          <aside className="lr-panel-indice">
            <div className="lr-indice-cabecera">
              <div className="lr-indice-titulo-fila">
                <span className="lr-indice-titulo">
                  Índice de pozos ({resultado.indice.length})
                </span>
                <div className="lr-indice-orden" role="group" aria-label="Orden del índice">
                  <button
                    type="button"
                    className={`lr-orden-btn${ordenIndice === 'aparicion' ? ' lr-orden-activo' : ''}`}
                    onClick={() => setOrdenIndice('aparicion')}
                    title="Orden de aparición en el reporte"
                  >
                    # Orden
                  </button>
                  <button
                    type="button"
                    className={`lr-orden-btn${ordenIndice === 'codigo' ? ' lr-orden-activo' : ''}`}
                    onClick={() => setOrdenIndice('codigo')}
                    title="Orden alfabético por código"
                  >
                    A-Z
                  </button>
                </div>
              </div>

              <input
                type="text"
                className="lr-indice-buscar"
                value={busquedaIndice}
                onChange={(e) => setBusquedaIndice(e.target.value)}
                placeholder="Filtrar índice (pozo, EF, MG, cuadrilla…)"
              />

              <div className="lr-indice-filtros-plan">
                <button
                  type="button"
                  className={`lr-filtro-plan-btn${!soloEnPlan ? ' lr-filtro-plan-activo' : ''}`}
                  onClick={() => setSoloEnPlan(false)}
                >
                  Todos ({resultado.indice.length})
                </button>
                <button
                  type="button"
                  className={`lr-filtro-plan-btn${soloEnPlan ? ' lr-filtro-plan-activo' : ''}`}
                  onClick={() => setSoloEnPlan((s) => !s)}
                  title="Mostrar únicamente los pozos del reporte que están en el Plan del día"
                >
                  En el Plan ({conteoEnPlan})
                </button>
              </div>
            </div>

            <div className="lr-indice-lista">
              {indiceFiltrado.length === 0 ? (
                <div className="lr-indice-vacio">
                  {texto.trim()
                    ? soloEnPlan
                      ? 'Ningún pozo del reporte coincide con el Plan del día.'
                      : 'Ningún pozo coincide con el filtro.'
                    : 'Pega un reporte para generar el índice de pozos.'}
                </div>
              ) : (
                indiceFiltrado.map((entrada) => {
                  const info = resueltosPorCodigo.get(entrada.codigo)
                  const codigoMostrar = info?.codigoReal ?? entrada.codigo
                  const colorEst = info?.estatus ? COLORES_ESTATUS[info.estatus] : undefined
                  const plan = info?.planHoy ?? null
                  const tieneActiva =
                    ocurrenciaActiva !== null &&
                    entrada.ocurrencias.includes(ocurrenciaActiva)
                  const pasoActual = cursorPorPozo[entrada.codigo] ?? 0
                  return (
                    <div
                      key={entrada.codigo}
                      className={`lr-item-indice${tieneActiva ? ' lr-item-indice-activo' : ''}${plan ? ' lr-item-en-plan' : ''}`}
                    >
                      <button
                        type="button"
                        className="lr-item-main"
                        onClick={() => alClicIndice(entrada)}
                        title={`Ir al segmento en el texto (Línea ${entrada.primeraLinea + 1})`}
                      >
                        <span
                          className="lr-item-bolita"
                          style={{ background: colorEst ?? 'rgba(156, 163, 175, 0.45)' }}
                          title={info?.estatus ? `Estatus: ${info.estatus}` : 'No encontrado en catálogo'}
                        />
                        <div className="lr-item-textos">
                          <div className="lr-item-linea1">
                            <span className="lr-item-codigo">{codigoMostrar}</span>
                            {plan && (
                              <span
                                className="lr-item-plan-pill"
                                style={{ background: plan.cuadrillaColor }}
                                title={
                                  plan.asignacion.actividad
                                    ? `En plan (${plan.cuadrillaNombre}): ${plan.asignacion.actividad}`
                                    : `Asignado hoy a ${plan.cuadrillaNombre}`
                                }
                              >
                                {plan.cuadrillaNombre}
                              </span>
                            )}
                            {entrada.ocurrencias.length > 1 ? (
                              <span className="lr-item-badge" title="Cantidad de menciones en el reporte (clic para ir a la siguiente)">
                                {tieneActiva ? `${pasoActual + 1}/${entrada.ocurrencias.length}` : `×${entrada.ocurrencias.length}`}
                              </span>
                            ) : (
                              <span className="lr-item-linea-num">L{entrada.primeraLinea + 1}</span>
                            )}
                          </div>
                          <div className="lr-item-meta">
                            {info ? (
                              <>
                                {plan?.asignacion.actividad ? `${plan.asignacion.actividad} · ` : ''}
                                {info.mg || info.ef
                                  ? [info.mg, info.ef].filter(Boolean).join(' · ')
                                  : 'Sin EF/MG'}
                              </>
                            ) : (
                              <span className="lr-item-sin-catalogo">Fuera de catálogo</span>
                            )}
                          </div>
                        </div>
                      </button>
                      {info && info.lat !== null && info.lon !== null && (
                        <button
                          type="button"
                          className="lr-item-mapa"
                          title="Volar al pozo en el mapa y abrir su ficha"
                          onClick={() => verEnMapa(entrada.codigo)}
                        >
                          ⌖
                        </button>
                      )}
                    </div>
                  )
                })
              )}
            </div>

            {resultado.indice.length > 0 && (
              <div className="lr-indice-pie">
                {msgSeleccion && <div className="lr-msg-ok">{msgSeleccion}</div>}
                <button
                  type="button"
                  className="lr-btn lr-btn-primario lr-btn-full"
                  disabled={pozosActivosDetectados === 0}
                  onClick={seleccionarTodosEnMapa}
                  title="Añade todos los pozos reconocidos del reporte a la selección del mapa"
                >
                  + Seleccionar {pozosActivosDetectados} en el mapa
                </button>
              </div>
            )}
          </aside>

          {/* Columna lateral opcional: Pozos del Plan del día resumidos */}
          {verPlanLateral && (
            <aside className="lr-panel-plan">
              <div className="lr-plan-cabecera">
                <div className="lr-plan-titulo-fila">
                  <span className="lr-indice-titulo">
                    Plan · {formatearFecha(fecha)}
                  </span>
                  <span className="lr-plan-resumen-cruce">
                    <b>{conteoEnPlan}</b>/{gruposPlanHoy.totalPozosPlan} en reporte
                  </span>
                </div>
              </div>

              <div className="lr-plan-lista">
                {gruposPlanHoy.grupos.length === 0 ? (
                  <div className="lr-indice-vacio">
                    No hay pozos asignados para el {formatearFecha(fecha)}.
                  </div>
                ) : (
                  gruposPlanHoy.grupos.map((g) => {
                    const enReporteGrupo = g.items.filter((a) =>
                      entradaReportePorPozoId.has(a.objetivoId.slice(5)),
                    ).length
                    return (
                      <div key={g.id} className="lr-plan-grupo">
                        <div className="lr-plan-grupo-titulo">
                          <span className="lr-plan-punto" style={{ background: g.color }} />
                          <span className="lr-plan-cuad-nombre">{g.nombre}</span>
                          <span className="lr-plan-cuad-conteo">
                            {enReporteGrupo}/{g.items.length}
                          </span>
                        </div>
                        <div className="lr-plan-items">
                          {g.items.map((a) => {
                            const pozoId = a.objetivoId.slice(5)
                            const det = detalleDe.get(a.objetivoId)
                            const est = det?.estatus ?? null
                            const colorEst = est ? COLORES_ESTATUS[est] : undefined
                            const entradaRep = entradaReportePorPozoId.get(pozoId)
                            return (
                              <button
                                key={a.id}
                                type="button"
                                className={`lr-plan-item${entradaRep ? ' lr-plan-item-mencionado' : ''}`}
                                title={
                                  entradaRep
                                    ? `Mencionado en el reporte (Línea ${entradaRep.primeraLinea + 1}) — Clic para ir al segmento`
                                    : `${a.codigo} no aparece en el reporte — Clic para ver en el mapa`
                                }
                                onClick={() => {
                                  if (entradaRep) {
                                    alClicIndice(entradaRep)
                                  } else {
                                    verDetalle({ kind: 'pozo', id: pozoId })
                                  }
                                }}
                              >
                                <span
                                  className="lr-item-bolita"
                                  style={{ background: colorEst ?? 'rgba(156, 163, 175, 0.45)' }}
                                />
                                <div className="lr-plan-item-textos">
                                  <div className="lr-plan-item-fila1">
                                    <span className="lr-item-codigo">{a.codigo}</span>
                                    {entradaRep ? (
                                      <span className="lr-plan-check">✓ En reporte</span>
                                    ) : (
                                      <span className="lr-plan-pend">Sin mención</span>
                                    )}
                                  </div>
                                  <div className="lr-item-meta">
                                    {a.actividad || 'Sin actividad definida'}
                                    {det?.mg || det?.ef
                                      ? ` · ${[det?.mg, det?.ef].filter(Boolean).join(' · ')}`
                                      : ''}
                                  </div>
                                </div>
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    )
                  })
                )}
              </div>
            </aside>
          )}
        </div>
        )}

        {/* Vista de alto completo: Formato de Plan / Cierre por cuadrilla (11 columnas) */}
        {vistaPrincipal === 'cierre' && (
          <div className="lr-cierre-panel">
            <div className="lr-cierre-barra">
              <div className="lr-cierre-titulo-grupo">
                <span className="lr-cierre-titulo">
                  Formato de Control / Cierre del Plan · {formatearFechaBarra(fecha)}
                </span>
                <div className="lr-tnp-switch" title="Unidad de edición para la columna TNP">
                  <span>TNP en:</span>
                  <button
                    type="button"
                    className={unidadTnp === 'hrs' ? 'lr-tnp-activo' : ''}
                    onClick={() => setUnidadTnp('hrs')}
                  >
                    Hrs
                  </button>
                  <button
                    type="button"
                    className={unidadTnp === 'min' ? 'lr-tnp-activo' : ''}
                    onClick={() => setUnidadTnp('min')}
                  >
                    Min
                  </button>
                </div>
                {msgCierre && <span className="lr-cierre-msg">{msgCierre}</span>}
              </div>

              <div className="lr-cierre-acciones">
                {puedeEditar && sugerenciasTnpPorCuadrilla.size > 0 && (
                  <button
                    type="button"
                    className="lr-btn lr-btn-sugerencia"
                    onClick={aplicarTodasSugerenciasTnp}
                    title="Rellena automáticamente TNP, Clasificación (Lancha/Mal tiempo/Otros) y Observaciones detectadas en el reporte"
                  >
                    🪄 Autocompletar TNP/Obs ({sugerenciasTnpPorCuadrilla.size})
                  </button>
                )}
                <button
                  type="button"
                  className="lr-btn"
                  disabled={filasCierre.length === 0}
                  onClick={sincronizarRealDesdeLector}
                  title="Coloca en Real la cantidad de pozos de cada cuadrilla que aparecieron mencionados arriba en el Lector"
                >
                  ⚡ Pasar detectados a Real
                </button>
                <button
                  type="button"
                  className="lr-btn"
                  disabled={filasCierre.length === 0}
                  onClick={() => void copiarFilasExcel(false)}
                  title="Copia las filas separadas por tabulación (sin encabezado) listas para pegar directo en tu hoja de Excel"
                >
                  {copiadoTsv ? '¡Filas copiadas!' : '📋 Copiar filas (Excel)'}
                </button>
                <button
                  type="button"
                  className="lr-btn"
                  disabled={filasCierre.length === 0}
                  onClick={() => void exportarCierreExcel(fecha, filasCierre)}
                  title="Descarga el archivo .xlsx con la tabla formateada"
                >
                  📥 Exportar .xlsx
                </button>
                {puedeEditar && (
                  <button
                    type="button"
                    className="lr-btn lr-btn-primario"
                    disabled={filasCierre.length === 0 || guardandoCierre}
                    onClick={() => void guardarTablaCierre()}
                  >
                    {guardandoCierre ? 'Guardando…' : '💾 Guardar cierre'}
                  </button>
                )}
              </div>
            </div>

            {filasCierre.length === 0 ? (
              <div className="lr-cierre-vacio">
                No hay cuadrillas con asignaciones el {formatearFechaBarra(fecha)} para armar la tabla de cierre.
              </div>
            ) : (
              <div className="lr-cierre-tabla-wrap">
                <table className="lr-cierre-tabla">
                  <thead>
                    <tr>
                      <th>Fecha</th>
                      <th>Campo</th>
                      <th>C#</th>
                      <th>Actividad</th>
                      <th>Plan</th>
                      <th>Real</th>
                      <th>Porcentaje (%)</th>
                      <th>Ponderación</th>
                      <th>TNP ({unidadTnp === 'hrs' ? 'Hrs' : 'Min'})</th>
                      <th>Clasific</th>
                      <th>Observaciones</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filasCierre.map((f) => {
                      const pct = calcularPorcentajeCierre(f)
                      const anchoBarra = Math.max(0, Math.min(100, pct))
                      const textoPond = formatearTextoPonderacion(f.ponderaciones)
                      const valorTnpMostrar =
                        unidadTnp === 'hrs'
                          ? f.tnpHoras
                          : Math.round(f.tnpHoras * 60)
                      const sugTnp = sugerenciasTnpPorCuadrilla.get(f.cuadrillaId)
                      const faltantes = Math.max(0, f.planOriginal - f.detectadosEnReporte)

                      return (
                        <tr key={f.cuadrillaId}>
                          <td className="lr-col-fecha">{formatearFechaBarra(f.fecha)}</td>
                          <td className="lr-col-campo">
                            <input
                              type="text"
                              className="lr-input-celda"
                              value={f.campo}
                              disabled={!puedeEditar}
                              onChange={(e) =>
                                editarFilaCierre(f.cuadrillaId, { campo: e.target.value })
                              }
                            />
                          </td>
                          <td className="lr-col-cnum">
                            <span
                              className="lr-cnum-badge"
                              style={{ borderColor: f.cuadrillaColor }}
                              title={f.cuadrillaNombre}
                            >
                              <i style={{ background: f.cuadrillaColor }} />
                              {f.numeroCuadrilla}
                            </span>
                          </td>
                          <td className="lr-col-actividad">
                            <input
                              type="text"
                              className="lr-input-celda"
                              value={f.actividad}
                              title={f.actividad}
                              disabled={!puedeEditar}
                              onChange={(e) =>
                                editarFilaCierre(f.cuadrillaId, { actividad: e.target.value })
                              }
                            />
                          </td>
                          <td className="lr-col-num">
                            <input
                              type="number"
                              min={0}
                              step={1}
                              className="lr-input-celda lr-input-num"
                              value={f.plan}
                              disabled={!puedeEditar}
                              onChange={(e) =>
                                editarFilaCierre(f.cuadrillaId, {
                                  plan: Math.max(0, Math.trunc(Number(e.target.value) || 0)),
                                })
                              }
                            />
                          </td>
                          <td className="lr-col-num">
                            <div className="lr-real-wrap">
                              <input
                                type="number"
                                min={0}
                                step={1}
                                className="lr-input-celda lr-input-num"
                                value={f.real}
                                disabled={!puedeEditar}
                                onChange={(e) =>
                                  editarFilaCierre(f.cuadrillaId, {
                                    real: Math.max(0, Math.trunc(Number(e.target.value) || 0)),
                                  })
                                }
                              />
                              {puedeEditar && f.real !== f.detectadosEnReporte && (
                                <button
                                  type="button"
                                  className="lr-btn-detectado"
                                  title={`Usar los ${f.detectadosEnReporte} pozo(s) de ${f.cuadrillaNombre} detectados en el reporte`}
                                  onClick={() =>
                                    editarFilaCierre(f.cuadrillaId, {
                                      real: f.detectadosEnReporte,
                                    })
                                  }
                                >
                                  ={f.detectadosEnReporte}
                                </button>
                              )}
                              <button
                                type="button"
                                className={`lr-btn-desglose${faltantes > 0 ? ' lr-btn-desglose-pend' : ''}`}
                                title={
                                  faltantes > 0
                                    ? `Ver ${f.detectadosEnReporte} cumplidos y ${faltantes} pendiente(s) — clic para ver o reprogramar a mañana`
                                    : `Ver los ${f.planOriginal} pozos de ${f.cuadrillaNombre}`
                                }
                                onClick={() => setCuadrillaViendoDesglose(f.cuadrillaId)}
                              >
                                {faltantes > 0 ? `⏳-${faltantes}` : '✓'}
                              </button>
                            </div>
                          </td>
                          <td className="lr-col-pct">
                            <div
                              className="lr-barra-pct"
                              title={
                                f.ponderaciones.length > 0
                                  ? 'Calculado desde la Ponderación'
                                  : 'Calculado como (Real / Plan) × 100'
                              }
                            >
                              <div
                                className="lr-barra-pct-fill"
                                style={{ width: `${anchoBarra}%` }}
                              />
                              <span className="lr-barra-pct-texto">{pct.toFixed(2)}</span>
                            </div>
                          </td>
                          <td className="lr-col-pond">
                            <button
                              type="button"
                              className="lr-pond-trigger"
                              onClick={() => setCuadrillaEditandoPond(f.cuadrillaId)}
                              title="Clic para configurar actividades y pesos de la Ponderación"
                            >
                              {textoPond ? (
                                <span className="lr-pond-lineas">{textoPond}</span>
                              ) : (
                                <span className="lr-pond-vacio">
                                  + Configurar ponderación ({pct.toFixed(0)}% por Real/Plan)
                                </span>
                              )}
                            </button>
                          </td>
                          <td className="lr-col-tnp">
                            <input
                              type="number"
                              min={0}
                              step={unidadTnp === 'hrs' ? 0.25 : 5}
                              className="lr-input-celda lr-input-num"
                              value={valorTnpMostrar || ''}
                              placeholder="0.00"
                              disabled={!puedeEditar}
                              onChange={(e) => {
                                const v = Math.max(0, Number(e.target.value) || 0)
                                const enHoras =
                                  unidadTnp === 'hrs' ? v : Math.round((v / 60) * 100) / 100
                                editarFilaCierre(f.cuadrillaId, { tnpHoras: enHoras })
                              }}
                            />
                          </td>
                          <td className="lr-col-clasif">
                            <select
                              className="lr-select-celda"
                              value={f.clasificacion}
                              disabled={!puedeEditar}
                              onChange={(e) =>
                                editarFilaCierre(f.cuadrillaId, {
                                  clasificacion: e.target.value as ClasificacionTnp,
                                })
                              }
                            >
                              <option value="">—</option>
                              {CLASIFICACIONES_TNP.map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="lr-col-obs">
                            <div className="lr-obs-wrap">
                              <input
                                type="text"
                                className="lr-input-celda"
                                value={f.observaciones}
                                placeholder="Observaciones del día…"
                                disabled={!puedeEditar}
                                onChange={(e) =>
                                  editarFilaCierre(f.cuadrillaId, {
                                    observaciones: e.target.value,
                                  })
                                }
                              />
                              {puedeEditar && sugTnp && f.observaciones !== sugTnp.observacion && (
                                <button
                                  type="button"
                                  className="lr-btn-sug-fila"
                                  title={`Detectado en el reporte: "${sugTnp.observacion}" (${sugTnp.clasificacion || 'Otros'}${sugTnp.tnpHoras !== null ? ` · ${sugTnp.tnpHoras} hrs` : ''}) — Clic para rellenar`}
                                  onClick={() => aplicarSugerenciaTnpCuadrilla(f.cuadrillaId)}
                                >
                                  🪄
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Sub-modal editor de Ponderación por cuadrilla */}
        {filaPondActiva && (
          <EditorPonderacionModal
            fila={filaPondActiva}
            puedeEditar={puedeEditar}
            asignacionesCuadrilla={asignaciones.filter(
              (a) =>
                a.fecha === fecha &&
                a.cuadrillaId === filaPondActiva.cuadrillaId &&
                a.objetivoId.startsWith('pozo|'),
            )}
            pozosMencionados={pozosMencionadosSet}
            onCambiar={(nuevas, actualizarReal, nuevaActividadGeneral) => {
              const cambios: Partial<CierreCuadrillaGuardado> = { ponderaciones: nuevas }
              if (actualizarReal !== undefined) cambios.real = actualizarReal
              if (nuevaActividadGeneral !== undefined) cambios.actividad = nuevaActividadGeneral
              editarFilaCierre(filaPondActiva.cuadrillaId, cambios)
            }}
            onCerrar={() => setCuadrillaEditandoPond(null)}
          />
        )}

        {/* Sub-modal de Cumplidos vs. Faltantes + Reprogramar pendientes al día siguiente */}
        {filaDesgloseActiva && (
          <DesgloseCumplimientoModal
            fila={filaDesgloseActiva}
            fechaActual={fecha}
            puedeEditar={puedeEditar}
            usuarioId={usuarioId}
            asignacionesCuadrilla={asignaciones.filter(
              (a) =>
                a.fecha === fecha &&
                a.cuadrillaId === filaDesgloseActiva.cuadrillaId &&
                a.objetivoId.startsWith('pozo|'),
            )}
            entradaReportePorPozoId={entradaReportePorPozoId}
            onSaltarAReporte={(entrada) => {
              setCuadrillaViendoDesglose(null)
              setVistaPrincipal('lector')
              requestAnimationFrame(() => alClicIndice(entrada))
            }}
            onReprogramado={(n, fechaDest) => {
              setCuadrillaViendoDesglose(null)
              setMsgCierre(`✓ ${n} pozo(s) pendiente(s) pasados al Plan del ${formatearFechaBarra(fechaDest)}`)
              setTimeout(() => setMsgCierre(''), 3500)
            }}
            onCerrar={() => setCuadrillaViendoDesglose(null)}
          />
        )}
      </div>
    </div>
  )
}

interface PropsEditorPond {
  fila: FilaCierreCuadrilla
  puedeEditar: boolean
  asignacionesCuadrilla: readonly AsignacionRec[]
  pozosMencionados: ReadonlySet<string>
  onCambiar: (
    ponderaciones: ItemPonderacion[],
    nuevoReal?: number,
    nuevaActividadGeneral?: string,
  ) => void
  onCerrar: () => void
}

function EditorPonderacionModal({
  fila,
  puedeEditar,
  asignacionesCuadrilla,
  pozosMencionados,
  onCambiar,
  onCerrar,
}: PropsEditorPond) {
  const items = fila.ponderaciones
  const pctTotal = calcularPorcentajeCierre(fila)

  const sincronizarConActividad = (nuevas: ItemPonderacion[]) => {
    const nuevaAct =
      nuevas.length > 0 ? sintetizarCadenasActividad(nuevas.map((i) => i.actividad)) : undefined
    onCambiar(nuevas, undefined, nuevaAct)
  }

  const actualizarItem = (id: string, patch: Partial<ItemPonderacion>) => {
    const nuevas = items.map((it) => (it.id === id ? { ...it, ...patch } : it))
    onCambiar(nuevas)
  }

  const fusionarDuplicadas = () => {
    const fusionadas = fusionarItemsPonderacion(items)
    sincronizarConActividad(fusionadas)
  }

  const quitarSubActividad = (itemId: string, sub: string) => {
    const nuevas = quitarSubActividadDeItem(items, itemId, sub)
    sincronizarConActividad(nuevas)
  }

  const eliminarItem = (id: string) => {
    const nuevas = items.filter((it) => it.id !== id)
    sincronizarConActividad(nuevas)
  }

  const agregarActividadExtra = (modo: ModoItemPonderacion) => {
    const nuevo: ItemPonderacion = {
      id: `pond-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      actividad: modo === 'directo' ? 'Pozo Especial / Actividad Extra' : 'Toma de Parámetros',
      modo,
      real: modo === 'cuenta' ? fila.real : null,
      plan: modo === 'cuenta' ? fila.plan : null,
      porcentaje: 50,
      pesoMax: 50,
    }
    onCambiar([...items, nuevo])
  }

  const cargarDesdePlan = () => {
    const generadas = crearPonderacionesDesdePlan(asignacionesCuadrilla, pozosMencionados)
    sincronizarConActividad(generadas)
  }

  const sumarRealesAColumnaReal = () => {
    const suma = items.reduce((acc, it) => acc + (it.real ?? 0), 0)
    onCambiar(items, suma)
  }

  return (
    <div className="lr-pond-fondo" onClick={onCerrar}>
      <div className="lr-pond-modal" onClick={(e) => e.stopPropagation()}>
        <div className="lr-pond-cabecera">
          <div>
            <div className="lr-pond-titulo">
              Ponderación y Actividades · {fila.cuadrillaNombre} ({fila.campo} #{fila.numeroCuadrilla})
            </div>
            <div className="lr-pond-subtitulo">
              Quita sub-actividades que no se realizaron (×) o ajusta los pesos de cada actividad
            </div>
          </div>
          <button type="button" className="lr-cerrar" onClick={onCerrar} aria-label="Cerrar">
            ×
          </button>
        </div>

        {puedeEditar && descomponerActividad(fila.actividad).length > 1 && (
          <div className="lr-pond-act-general">
            <span className="lr-pond-subchips-label">Actividades en el cierre:</span>
            {descomponerActividad(fila.actividad).map((sub) => (
              <span key={sub} className="lr-act-chip">
                {sub}
                <button
                  type="button"
                  title={`Quitar "${sub}" del cierre y fusionar líneas equivalentes`}
                  onClick={() => {
                    const restantes = descomponerActividad(fila.actividad).filter((p) => p !== sub)
                    const nuevaAct = restantes.join('/') || 'Por definir'
                    let ponds = items
                    for (const it of ponds) {
                      if (
                        descomponerActividad(it.actividad).some(
                          (p) => p.toLowerCase() === sub.toLowerCase(),
                        )
                      ) {
                        ponds = quitarSubActividadDeItem(ponds, it.id, sub)
                      }
                    }
                    onCambiar(ponds, undefined, nuevaAct)
                  }}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        {puedeEditar && (
          <div className="lr-pond-toolbar">
            <button
              type="button"
              className="lr-btn"
              onClick={cargarDesdePlan}
              title="Genera las líneas a partir de las actividades asignadas hoy en el Plan"
            >
              📥 Cargar actividades del Plan
            </button>
            <button
              type="button"
              className="lr-btn"
              onClick={() => agregarActividadExtra('cuenta')}
            >
              + Línea por Cuenta (Real / Plan)
            </button>
            <button
              type="button"
              className="lr-btn"
              onClick={() => agregarActividadExtra('directo')}
            >
              + Línea por % Directo (Extra)
            </button>
            {items.some((i) => (i.real ?? 0) > 0) && (
              <button
                type="button"
                className="lr-btn"
                onClick={sumarRealesAColumnaReal}
                title="Suma los 'Real' de cada línea y actualiza la columna Real de la cuadrilla"
              >
                Σ Pasar suma a Real
              </button>
            )}
          </div>
        )}

        <div className="lr-pond-lista">
          {items.length === 0 ? (
            <div className="lr-pond-sin-items">
              Sin desglose de ponderación — el porcentaje se calcula directo como{' '}
              <b>
                ({fila.real} / {fila.plan}) × 100 = {pctTotal.toFixed(2)}%
              </b>
              . Usa los botones de arriba para desglosar por actividad o agregar actividades extras.
            </div>
          ) : (
            items.map((it) => {
              const aporte = aportacionItemPonderacion(it)
              const preview = formatearLineaPonderacion(it)
              const subPartes = descomponerActividad(it.actividad)
              return (
                <div key={it.id} className="lr-pond-item">
                  {puedeEditar && subPartes.length > 1 && (
                    <div className="lr-pond-subchips">
                      <span className="lr-pond-subchips-label">
                        Sub-actividades (quita la que no se realizó y se fusionará si ya existe otra igual):
                      </span>
                      {subPartes.map((sub) => (
                        <span key={sub} className="lr-act-chip">
                          {sub}
                          <button
                            type="button"
                            title={`Eliminar "${sub}" de esta actividad y fusionar si queda igual a otra`}
                            onClick={() => quitarSubActividad(it.id, sub)}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="lr-pond-item-fila">
                    <input
                      type="text"
                      className="lr-input-celda lr-pond-input-act"
                      value={it.actividad}
                      disabled={!puedeEditar}
                      placeholder="Nombre de la actividad…"
                      onChange={(e) => actualizarItem(it.id, { actividad: e.target.value })}
                      onBlur={fusionarDuplicadas}
                    />

                    <select
                      className="lr-select-celda lr-pond-select-modo"
                      value={it.modo}
                      disabled={!puedeEditar}
                      onChange={(e) =>
                        actualizarItem(it.id, { modo: e.target.value as ModoItemPonderacion })
                      }
                    >
                      <option value="directo">% Directo</option>
                      <option value="cuenta">Segun Cuenta/Plan</option>
                    </select>

                    <label className="lr-pond-mini-label" title="Pozos realizados en esta actividad (opcional en % directo)">
                      Real
                      <input
                        type="number"
                        min={0}
                        step={1}
                        className="lr-input-celda lr-input-num"
                        value={it.real ?? ''}
                        placeholder="—"
                        disabled={!puedeEditar}
                        onChange={(e) =>
                          actualizarItem(it.id, {
                            real:
                              e.target.value === ''
                                ? null
                                : Math.max(0, Math.trunc(Number(e.target.value) || 0)),
                          })
                        }
                      />
                    </label>

                    <label className="lr-pond-mini-label" title="Pozos planificados en esta actividad (opcional en % directo)">
                      de Plan
                      <input
                        type="number"
                        min={0}
                        step={1}
                        className="lr-input-celda lr-input-num"
                        value={it.plan ?? ''}
                        placeholder="—"
                        disabled={!puedeEditar}
                        onChange={(e) =>
                          actualizarItem(it.id, {
                            plan:
                              e.target.value === ''
                                ? null
                                : Math.max(0, Math.trunc(Number(e.target.value) || 0)),
                          })
                        }
                      />
                    </label>

                    {it.modo === 'directo' ? (
                      <label className="lr-pond-mini-label" title="Porcentaje directo que aporta esta actividad">
                        % Aporte
                        <input
                          type="number"
                          min={0}
                          max={200}
                          step={1}
                          className="lr-input-celda lr-input-num"
                          value={it.porcentaje}
                          disabled={!puedeEditar}
                          onChange={(e) =>
                            actualizarItem(it.id, {
                              porcentaje: Math.max(0, Number(e.target.value) || 0),
                            })
                          }
                        />
                      </label>
                    ) : (
                      <label className="lr-pond-mini-label" title="Peso máximo (%) si se cumple el 100% de Real/Plan">
                        Peso máx %
                        <input
                          type="number"
                          min={0}
                          max={200}
                          step={1}
                          className="lr-input-celda lr-input-num"
                          value={it.pesoMax}
                          disabled={!puedeEditar}
                          onChange={(e) =>
                            actualizarItem(it.id, {
                              pesoMax: Math.max(0, Number(e.target.value) || 0),
                            })
                          }
                        />
                      </label>
                    )}

                    <span className="lr-pond-aporte">= {aporte.toFixed(1)}%</span>

                    {puedeEditar && (
                      <button
                        type="button"
                        className="lr-pond-quitar"
                        title="Quitar línea"
                        onClick={() => eliminarItem(it.id)}
                      >
                        ×
                      </button>
                    )}
                  </div>
                  <div className="lr-pond-item-preview">
                    Vista en celda: <code>{preview}</code>
                  </div>
                </div>
              )
            })
          )}
        </div>

        <div className="lr-pond-pie">
          <div className="lr-pond-total">
            Porcentaje resultante:{' '}
            <span className="lr-pond-total-badge">{pctTotal.toFixed(2)}%</span>
          </div>
          {puedeEditar && items.length > 0 && (
            <button
              type="button"
              className="lr-btn"
              onClick={() => onCambiar([])}
              title="Borra las líneas y vuelve al cálculo simple Real / Plan"
            >
              Usar Real/Plan simple
            </button>
          )}
          <button type="button" className="lr-btn lr-btn-primario" onClick={onCerrar}>
            Listo
          </button>
        </div>
      </div>
    </div>
  )
}

interface PropsDesgloseCumplimiento {
  fila: FilaCierreCuadrilla
  fechaActual: string
  puedeEditar: boolean
  usuarioId: string
  asignacionesCuadrilla: readonly AsignacionRec[]
  entradaReportePorPozoId: ReadonlyMap<string, EntradaIndiceReporte>
  onSaltarAReporte: (entrada: EntradaIndiceReporte) => void
  onReprogramado: (cantidad: number, fechaDestino: string) => void
  onCerrar: () => void
}

function DesgloseCumplimientoModal({
  fila,
  fechaActual,
  puedeEditar,
  usuarioId,
  asignacionesCuadrilla,
  entradaReportePorPozoId,
  onSaltarAReporte,
  onReprogramado,
  onCerrar,
}: PropsDesgloseCumplimiento) {
  const cumplidos = useMemo(
    () =>
      asignacionesCuadrilla.filter((a) =>
        entradaReportePorPozoId.has(a.objetivoId.slice(5)),
      ),
    [asignacionesCuadrilla, entradaReportePorPozoId],
  )
  const pendientes = useMemo(
    () =>
      asignacionesCuadrilla.filter(
        (a) => !entradaReportePorPozoId.has(a.objetivoId.slice(5)),
      ),
    [asignacionesCuadrilla, entradaReportePorPozoId],
  )

  const [seleccionados, setSeleccionados] = useState<Set<string>>(
    () => new Set(pendientes.map((a) => a.objetivoId)),
  )
  const [fechaDestino, setFechaDestino] = useState(() => sumarDiasIso(fechaActual, 1))
  const [guardando, setGuardando] = useState(false)
  const [errorLocal, setErrorLocal] = useState('')

  const alternar = (objetivoId: string) =>
    setSeleccionados((prev) => {
      const n = new Set(prev)
      if (n.has(objetivoId)) n.delete(objetivoId)
      else n.add(objetivoId)
      return n
    })

  const reprogramarPendientes = async () => {
    const itemsACopiar = pendientes.filter((a) => seleccionados.has(a.objetivoId))
    if (itemsACopiar.length === 0 || !fechaDestino) return
    setGuardando(true)
    setErrorLocal('')
    try {
      await copiarAsignaciones(
        fechaDestino,
        itemsACopiar.map((a) => ({
          objetivoId: a.objetivoId,
          codigo: a.codigo,
          cuadrillaId: a.cuadrillaId,
          actividad: a.actividad,
          nota: a.nota,
          prioridad: a.prioridad,
          validarAjuste: a.validarAjuste,
          requiereManometro: a.requiereManometro,
          requiereNivel: a.requiereNivel,
        })),
        usuarioId,
      )
      onReprogramado(itemsACopiar.length, fechaDestino)
    } catch (e) {
      setErrorLocal(e instanceof Error ? e.message : 'No se pudo reprogramar')
    } finally {
      setGuardando(false)
    }
  }

  return (
    <div className="lr-pond-fondo" onClick={onCerrar}>
      <div className="lr-pond-modal lr-desglose-modal" onClick={(e) => e.stopPropagation()}>
        <div className="lr-pond-cabecera">
          <div>
            <div className="lr-pond-titulo">
              Pozos de {fila.cuadrillaNombre} · {cumplidos.length} cumplidos / {pendientes.length} sin mención
            </div>
            <div className="lr-pond-subtitulo">
              Revisa qué pozos del Plan aparecieron en el reporte y reprograma los pendientes al día siguiente
            </div>
          </div>
          <button type="button" className="lr-cerrar" onClick={onCerrar} aria-label="Cerrar">
            ×
          </button>
        </div>

        <div className="lr-desglose-columnas">
          <div className="lr-desglose-col">
            <div className="lr-desglose-col-titulo lr-desglose-ok">
              ✓ Mencionados en el reporte ({cumplidos.length})
            </div>
            <div className="lr-desglose-lista">
              {cumplidos.length === 0 ? (
                <div className="lr-indice-vacio">Ningún pozo mencionado aún.</div>
              ) : (
                cumplidos.map((a) => {
                  const ent = entradaReportePorPozoId.get(a.objetivoId.slice(5))
                  return (
                    <button
                      key={a.id}
                      type="button"
                      className="lr-desglose-item lr-desglose-item-ok"
                      onClick={() => ent && onSaltarAReporte(ent)}
                      title="Clic para saltar al segmento del reporte donde se menciona"
                    >
                      <b>{a.codigo}</b>
                      <span>{a.actividad || 'Sin actividad'}</span>
                      {ent && <em>L{ent.primeraLinea + 1} →</em>}
                    </button>
                  )
                })
              )}
            </div>
          </div>

          <div className="lr-desglose-col">
            <div className="lr-desglose-col-titulo lr-desglose-pend">
              ⏳ Faltantes / Sin mención ({pendientes.length})
            </div>
            <div className="lr-desglose-lista">
              {pendientes.length === 0 ? (
                <div className="lr-indice-vacio">¡Todos los pozos del plan fueron mencionados!</div>
              ) : (
                pendientes.map((a) => {
                  const marcado = seleccionados.has(a.objetivoId)
                  return (
                    <label key={a.id} className="lr-desglose-item lr-desglose-item-pend">
                      {puedeEditar && (
                        <input
                          type="checkbox"
                          checked={marcado}
                          onChange={() => alternar(a.objetivoId)}
                        />
                      )}
                      <b>{a.codigo}</b>
                      <span>{a.actividad || 'Sin actividad'}</span>
                    </label>
                  )
                })
              )}
            </div>
          </div>
        </div>

        {errorLocal && <div className="lr-desglose-error">{errorLocal}</div>}

        <div className="lr-pond-pie">
          {puedeEditar && pendientes.length > 0 && (
            <div className="lr-reprogramar-barra">
              <span>Pasar seleccionados al día:</span>
              <input
                type="date"
                className="lr-input-celda lr-input-fecha-dest"
                value={fechaDestino}
                min={sumarDiasIso(fechaActual, 1)}
                onChange={(e) => setFechaDestino(e.target.value)}
              />
              <button
                type="button"
                className="lr-btn lr-btn-primario"
                disabled={guardando || seleccionados.size === 0 || !fechaDestino}
                onClick={() => void reprogramarPendientes()}
              >
                {guardando
                  ? 'Pasando…'
                  : `📅 Pasar ${seleccionados.size} pendiente(s) al ${formatearFechaBarra(fechaDestino)}`}
              </button>
            </div>
          )}
          <button type="button" className="lr-btn" onClick={onCerrar}>
            Cerrar
          </button>
        </div>
      </div>
    </div>
  )
}
