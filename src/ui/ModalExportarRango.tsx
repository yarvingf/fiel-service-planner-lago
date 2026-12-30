import { useEffect, useMemo, useState } from 'react'
import { useAsignacionesStore } from '@/state/asignacionesStore'
import { useDatosStore } from '@/state/datosStore'
import { construirDetalleObjetivos } from '@/domain/detalleAsignacion'
import {
  construirFilasCierreRango,
  filasCierreATsv,
  formatearFechaBarra,
  sumarDiasIso,
  type CierreCuadrillaGuardado,
} from '@/domain/cierrePlan'
import {
  listarAsignacionesRango,
  listarCierresRango,
  type AsignacionRemota,
} from '@/data/persistencia'
import {
  exportarConsolidadoRangoExcel,
  type TipoConsolidadoRango,
} from '@/data/exportarCierreExcel'
import './ModalLectorReporte.css'

interface Props {
  fechaReferencia: string
  tipoInicial?: TipoConsolidadoRango
  onCerrar: () => void
}

function primerDiaMes(fechaIso: string): string {
  return `${fechaIso.slice(0, 8)}01`
}

function lunesDeSemana(fechaIso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fechaIso)
  if (!m) return fechaIso
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  const dia = dt.getUTCDay() // 0 = dom, 1 = lun
  const delta = dia === 0 ? -6 : 1 - dia
  dt.setUTCDate(dt.getUTCDate() + delta)
  return dt.toISOString().slice(0, 10)
}

/**
 * Modal de exportación consolidada por rango de fechas `[desde, hasta]`:
 * permite descargar un único Excel con Hoja 1 (Cierre Consolidado de 11 columnas)
 * y Hoja 2 (Planes Consolidados por pozo), o copiar las filas TSV del rango.
 */
export function ModalExportarRango({
  fechaReferencia,
  tipoInicial = 'consolidado',
  onCerrar,
}: Props) {
  const { cuadrillas } = useAsignacionesStore()
  const { pozos, instalaciones } = useDatosStore()

  const [desde, setDesde] = useState(() => sumarDiasIso(fechaReferencia, -6))
  const [hasta, setHasta] = useState(fechaReferencia)
  const [tipo, setTipo] = useState<TipoConsolidadoRango>(tipoInicial)
  const [exportando, setExportando] = useState(false)
  const [copiado, setCopiado] = useState(false)
  const [datosRango, setDatosRango] = useState<{
    clave: string
    asignaciones: AsignacionRemota[]
    cierres: CierreCuadrillaGuardado[]
    error: string
  } | null>(null)

  const detalleDe = useMemo(
    () => construirDetalleObjetivos(pozos, instalaciones),
    [pozos, instalaciones],
  )

  const rangoValido = Boolean(desde && hasta && desde <= hasta)
  const claveRango = `${desde}|${hasta}`
  const cargando = rangoValido && datosRango?.clave !== claveRango
  const asignacionesRango = useMemo(
    () => (rangoValido && datosRango?.clave === claveRango ? datosRango.asignaciones : []),
    [rangoValido, datosRango, claveRango],
  )
  const cierresRango = useMemo(
    () => (rangoValido && datosRango?.clave === claveRango ? datosRango.cierres : []),
    [rangoValido, datosRango, claveRango],
  )
  const errorMsg = rangoValido && datosRango?.clave === claveRango ? datosRango.error : ''

  useEffect(() => {
    if (!rangoValido) return
    let vivo = true
    void Promise.all([
      listarAsignacionesRango(desde, hasta),
      listarCierresRango(desde, hasta),
    ])
      .then(([asigs, cierres]) => {
        if (!vivo) return
        setDatosRango({
          clave: claveRango,
          asignaciones: asigs,
          cierres,
          error: '',
        })
      })
      .catch((e) => {
        if (!vivo) return
        setDatosRango({
          clave: claveRango,
          asignaciones: [],
          cierres: [],
          error: e instanceof Error ? e.message : 'Error al consultar el rango',
        })
      })
    return () => {
      vivo = false
    }
  }, [desde, hasta, rangoValido, claveRango])

  const filasCierre = useMemo(
    () =>
      construirFilasCierreRango(
        cuadrillas,
        asignacionesRango,
        cierresRango,
        detalleDe,
      ),
    [cuadrillas, asignacionesRango, cierresRango, detalleDe],
  )

  const totalPozosPlan = useMemo(
    () => asignacionesRango.filter((a) => a.objetivoId.startsWith('pozo|')).length,
    [asignacionesRango],
  )

  const diasConDatos = useMemo(() => {
    const s = new Set<string>()
    for (const f of filasCierre) s.add(f.fecha)
    for (const a of asignacionesRango) if (a.objetivoId.startsWith('pozo|')) s.add(a.fecha)
    return s.size
  }, [filasCierre, asignacionesRango])

  const copiarTsvRango = async () => {
    if (filasCierre.length === 0) return
    const tsv = filasCierreATsv(filasCierre, false)
    try {
      await navigator.clipboard.writeText(tsv)
      setCopiado(true)
      setTimeout(() => setCopiado(false), 2200)
    } catch {
      window.alert('No se pudo copiar al portapapeles')
    }
  }

  const descargarExcel = async () => {
    setExportando(true)
    try {
      const ok = await exportarConsolidadoRangoExcel(
        desde,
        hasta,
        tipo,
        filasCierre,
        cuadrillas,
        asignacionesRango,
        detalleDe,
      )
      if (!ok) {
        window.alert('No hay datos en el rango seleccionado para exportar.')
      }
    } finally {
      setExportando(false)
    }
  }

  const sinDatos =
    (tipo === 'solo_cierre' && filasCierre.length === 0) ||
    (tipo === 'solo_planes' && totalPozosPlan === 0) ||
    (tipo === 'consolidado' && filasCierre.length === 0 && totalPozosPlan === 0)

  return (
    <div className="lr-pond-fondo">
      <div className="lr-pond-modal lr-rango-modal" onClick={(e) => e.stopPropagation()}>
        <div className="lr-pond-cabecera">
          <div>
            <div className="lr-pond-titulo">
              📆 Exportar Consolidado por Rango de Fechas
            </div>
            <div className="lr-pond-subtitulo">
              Exporta o copia el histórico de Cierre y los Planes detallados entre dos fechas
            </div>
          </div>
          <button type="button" className="lr-cerrar" onClick={onCerrar} aria-label="Cerrar">
            ×
          </button>
        </div>

        <div className="lr-rango-controles">
          <label className="lr-rango-fecha">
            Desde
            <input
              type="date"
              className="lr-input-celda"
              value={desde}
              max={hasta}
              onChange={(e) => setDesde(e.target.value)}
            />
          </label>
          <label className="lr-rango-fecha">
            Hasta
            <input
              type="date"
              className="lr-input-celda"
              value={hasta}
              min={desde}
              onChange={(e) => setHasta(e.target.value)}
            />
          </label>
          <div className="lr-rango-atajos">
            <button
              type="button"
              className="lr-btn"
              onClick={() => {
                setDesde(lunesDeSemana(fechaReferencia))
                setHasta(fechaReferencia)
              }}
            >
              Esta semana
            </button>
            <button
              type="button"
              className="lr-btn"
              onClick={() => {
                setDesde(sumarDiasIso(fechaReferencia, -6))
                setHasta(fechaReferencia)
              }}
            >
              Últimos 7 días
            </button>
            <button
              type="button"
              className="lr-btn"
              onClick={() => {
                setDesde(primerDiaMes(fechaReferencia))
                setHasta(fechaReferencia)
              }}
            >
              Este mes
            </button>
          </div>
        </div>

        <div className="lr-rango-opciones" role="radiogroup" aria-label="Tipo de exportación">
          {(
            [
              {
                id: 'consolidado',
                titulo: 'Consolidado Completo',
                desc: 'Hoja 1: Cierre (11 cols) + Hoja 2: Planes (Pozos)',
              },
              {
                id: 'solo_cierre',
                titulo: 'Solo Formato Cierre',
                desc: 'Tabla de 11 columnas por fecha y cuadrilla',
              },
              {
                id: 'solo_planes',
                titulo: 'Solo Planes de Pozos',
                desc: 'Todos los pozos asignados en el período',
              },
            ] as const
          ).map((op) => {
            const activo = tipo === op.id
            return (
              <label
                key={op.id}
                className={`lr-rango-op${activo ? ' lr-rango-op-activa' : ''}`}
              >
                <input
                  type="radio"
                  name="tipo-rango"
                  checked={activo}
                  onChange={() => setTipo(op.id)}
                />
                <b>{op.titulo}</b>
                <span>{op.desc}</span>
              </label>
            )
          })}
        </div>

        <div className="lr-rango-resumen">
          {cargando ? (
            <span>Consultando datos del {formatearFechaBarra(desde)} al {formatearFechaBarra(hasta)}…</span>
          ) : errorMsg ? (
            <span className="lr-desglose-error">{errorMsg}</span>
          ) : (
            <span>
              Período <b>{formatearFechaBarra(desde)}</b> → <b>{formatearFechaBarra(hasta)}</b>:{' '}
              <b>{diasConDatos}</b> día(s) con actividad ·{' '}
              <b>{filasCierre.length}</b> fila(s) de cierre por cuadrilla ·{' '}
              <b>{totalPozosPlan}</b> pozo(s) planificados
            </span>
          )}
        </div>

        <div className="lr-pond-pie">
          <button
            type="button"
            className="lr-btn"
            disabled={cargando || filasCierre.length === 0}
            onClick={() => void copiarTsvRango()}
            title="Copia todas las filas de cierre del rango listas para pegar en Excel"
          >
            {copiado ? '¡Copiado!' : `📋 Copiar Cierre (${filasCierre.length} filas)`}
          </button>
          <button
            type="button"
            className="lr-btn lr-btn-primario"
            disabled={cargando || exportando || sinDatos}
            onClick={() => void descargarExcel()}
          >
            {exportando ? 'Generando Excel…' : '📥 Descargar Excel Consolidado'}
          </button>
        </div>
      </div>
    </div>
  )
}
