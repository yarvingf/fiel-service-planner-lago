import { useMemo, useRef, useState } from 'react'
import { useDatosStore } from '@/state/datosStore'
import { useAsignacionesStore, type AsignacionRec, type IdObjetivo } from '@/state/asignacionesStore'
import { tokenizarReportePozos, type EntradaIndiceReporte } from '@/domain/parserCoa'
import { construirIndicePozos, resolverPozoPorCodigo } from '@/domain/resolverPozo'
import { construirDetalleObjetivos } from '@/domain/detalleAsignacion'
import { formatearFecha } from '@/domain/fecha'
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
 * Lector inteligente de reportes largos:
 * - Pegas cualquier reporte de WhatsApp/correo/guardia.
 * - Normaliza in-situ todos los códigos de pozo (BA / VLC / VLG) y los resalta
 *   con su estatus real del campo (bolita verde/roja/gris).
 * - Genera un índice lateral interactivo a la derecha: al hacer clic en un pozo
 *   del índice, el visor viaja suavemente al segmento exacto del mensaje donde
 *   aparece y lo ilumina. Si el pozo se menciona varias veces (×2, ×3), cada
 *   clic cicla por sus apariciones (1/3 → 2/3 → 3/3).
 */
export function ModalLectorReporte({ onCerrar }: Props) {
  const { pozos, instalaciones, verDetalle } = useDatosStore()
  const { asignaciones, cuadrillas, fecha, agregarASeleccion } = useAsignacionesStore()

  const [texto, setTexto] = useState('')
  const [modoEdicion, setModoEdicion] = useState(true)
  const [busquedaIndice, setBusquedaIndice] = useState('')
  const [ordenIndice, setOrdenIndice] = useState<OrdenIndice>('aparicion')
  const [soloEnPlan, setSoloEnPlan] = useState(false)
  const [verPlanLateral, setVerPlanLateral] = useState(false)
  const [ocurrenciaActiva, setOcurrenciaActiva] = useState<number | null>(null)
  const [lineaActiva, setLineaActiva] = useState<number | null>(null)
  const [cursorPorPozo, setCursorPorPozo] = useState<Record<string, number>>({})
  const [copiadoNorm, setCopiadoNorm] = useState(false)
  const [msgSeleccion, setMsgSeleccion] = useState('')

  const contenedorLecturaRef = useRef<HTMLDivElement>(null)
  const refsOcurrencia = useRef<Map<number, HTMLElement>>(new Map())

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

  /** Mapa inverso `pozoId` → entrada del índice del reporte (para saltar desde el Plan del día al texto). */
  const entradaReportePorPozoId = useMemo(() => {
    const m = new Map<string, EntradaIndiceReporte>()
    for (const e of resultado.indice) {
      const info = resueltosPorCodigo.get(e.codigo)
      if (info && !m.has(info.pozoId)) m.set(info.pozoId, e)
    }
    return m
  }, [resultado.indice, resueltosPorCodigo])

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

    // Si estábamos en modo edición, esperamos al render del visor antes de hacer scroll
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

  return (
    <div className="lr-fondo" onClick={onCerrar}>
      <div
        className={`lr-modal${verPlanLateral ? ' lr-modal-con-plan' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="lr-cabecera">
          <div className="lr-titulo-bloque">
            <span className="lr-titulo">🔎 Lector de Reportes</span>
            <span className="lr-subtitulo">
              Normaliza pozos, cruza contra el Plan del {formatearFecha(fecha)} y navega desde el índice
            </span>
          </div>
          <div className="lr-cabecera-acciones">
            <button
              type="button"
              className={`lr-btn${verPlanLateral ? ' lr-btn-activo' : ''}`}
              onClick={() => setVerPlanLateral((v) => !v)}
              title="Mostrar/ocultar resumen del Plan del día a un lado"
            >
              📅 Plan del día ({gruposPlanHoy.totalPozosPlan})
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
            <button type="button" className="lr-cerrar" onClick={onCerrar} aria-label="Cerrar">
              ×
            </button>
          </div>
        </div>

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
                    // Al pegar un reporte largo pasa directo a Vista Lectura
                    const pegado = e.clipboardData.getData('text')
                    if (pegado && pegado.trim().length > 0 && !texto.trim()) {
                      e.preventDefault()
                      setTexto(pegado)
                      setModoEdicion(false)
                    }
                  }}
                  placeholder="Pega aquí el reporte de WhatsApp, correo o novedad operativa…&#10;&#10;Al pegar, se normalizarán y resaltarán automáticamente todos los pozos (BA, VLC, VLG) y podrás saltar a cada mención desde el índice de la derecha."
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

          {/* Columna lateral opcional: Plan del día resumido con cruce directo al reporte */}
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
      </div>
    </div>
  )
}
