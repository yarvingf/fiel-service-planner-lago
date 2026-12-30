import { describe, it, expect } from 'vitest'
import {
  aportacionItemPonderacion,
  calcularPorcentajeCierre,
  clasificarLineaTnp,
  construirFilasCierreDia,
  construirFilasCierreRango,
  crearPonderacionesDesdePlan,
  detectarSugerenciasTnpEnReporte,
  extraerHorasDeLinea,
  filasCierreATsv,
  formatearFechaBarra,
  formatearLineaPonderacion,
  formatearTextoPonderacion,
  quitarSubActividadDeItem,
  sintetizarActividadesCuadrilla,
  sintetizarCadenasActividad,
  sumarDiasIso,
  type ItemPonderacion,
} from './cierrePlan'
import type { Cuadrilla } from './cuadrilla'
import type { AsignacionRec } from '@/state/asignacionesStore'

const FECHA = '2026-11-30'

const cuad = (id: string, nombre: string): Cuadrilla => ({
  id,
  nombre,
  color: '#4f8bf7',
  activa: true,
})

const asig = (over: Partial<AsignacionRec>): AsignacionRec => ({
  id: 'a1',
  fecha: FECHA,
  objetivoId: 'pozo|p1',
  codigo: 'BA 1745',
  cuadrillaId: 'c1',
  actividad: 'Toma de Parámetros BES',
  nota: null,
  prioridad: null,
  validarAjuste: false,
  requiereManometro: false,
  requiereNivel: false,
  ...over,
})

describe('cierrePlan', () => {
  it('formatea la fecha YYYY-MM-DD como DD/MM/YYYY', () => {
    expect(formatearFechaBarra('2026-11-30')).toBe('30/11/2026')
  })

  it('formatea las líneas de ponderación y suma su porcentaje igual que en el formato de control', () => {
    const items: ItemPonderacion[] = [
      {
        id: '1',
        actividad: 'Toma de Parámetros',
        modo: 'directo',
        real: 14,
        plan: 19,
        porcentaje: 30,
        pesoMax: 50,
      },
      {
        id: '2',
        actividad: 'Pozo Especial Preparación Arranque',
        modo: 'directo',
        real: null,
        plan: null,
        porcentaje: 50,
        pesoMax: 50,
      },
    ]

    expect(formatearLineaPonderacion(items[0])).toBe('14 Toma de Parámetros 14 de 19 - 30%')
    expect(formatearLineaPonderacion(items[1])).toBe('Pozo Especial Preparación Arranque- 50%')
    expect(formatearTextoPonderacion(items)).toBe(
      '14 Toma de Parámetros 14 de 19 - 30%\nPozo Especial Preparación Arranque- 50%',
    )
    expect(
      calcularPorcentajeCierre({
        plan: 21,
        real: 15,
        ponderaciones: items,
      }),
    ).toBe(80)
  })

  it('calcula aportación proporcional en modo cuenta (Real / Plan * PesoMax)', () => {
    const it: ItemPonderacion = {
      id: 'c',
      actividad: 'Medición',
      modo: 'cuenta',
      real: 10,
      plan: 20,
      porcentaje: 0,
      pesoMax: 60,
    }
    expect(aportacionItemPonderacion(it)).toBe(30)
    expect(formatearLineaPonderacion(it)).toBe('10 Medición 10 de 20 - 30%')
  })

  it('construye 1 fila por cuadrilla concatenando actividades con "/" y contando pozos detectados', () => {
    const cuadrillas = [cuad('c1', 'BL #1')]
    const asignaciones = [
      asig({ id: 'a1', objetivoId: 'pozo|p1', actividad: 'Toma de Parámetros BES' }),
      asig({ id: 'a2', objetivoId: 'pozo|p2', actividad: 'Arranque' }),
      asig({ id: 'a3', objetivoId: 'pozo|p3', actividad: 'Toma de Parámetros BES' }),
    ]
    const mencionados = new Set(['p1', 'p2'])

    const filas = construirFilasCierreDia(
      FECHA,
      cuadrillas,
      asignaciones,
      new Map(),
      mencionados,
      new Map(),
    )

    expect(filas).toHaveLength(1)
    expect(filas[0].campo).toBe('Bachaquero Lago')
    expect(filas[0].numeroCuadrilla).toBe('1')
    expect(filas[0].actividad).toBe('Toma de Parámetros BES/Arranque')
    expect(filas[0].plan).toBe(3)
    expect(filas[0].real).toBe(2)

    const tsv = filasCierreATsv(filas, false)
    expect(tsv).toContain('30/11/2026\tBachaquero Lago\t1\tToma de Parámetros BES/Arranque\t3\t2\t66.67')
  })

  it('descompone el título de Actividad por "/" sin redundancias, pero cuenta por pozo sin discretizar un pozo en varias actividades', () => {
    const asignaciones = [
      asig({ id: 'a1', objetivoId: 'pozo|p1', actividad: 'Toma de Parámetros/Nivel' }),
      asig({ id: 'a2', objetivoId: 'pozo|p2', actividad: 'Toma de Parámetros / Nivel' }),
      asig({ id: 'a3', objetivoId: 'pozo|p3', actividad: 'Toma de Parámetros/Arranque' }),
    ]

    // El rótulo general de la columna Actividad sí une sin repetir "Toma de Parámetros":
    expect(sintetizarActividadesCuadrilla(asignaciones)).toBe(
      'Toma de Parámetros/Nivel/Arranque',
    )

    // Pero el conteo en ponderación es por pozo (suma de plan = 3 pozos, nunca más):
    const ponds = crearPonderacionesDesdePlan(asignaciones, new Set(['p1', 'p3']))
    expect(ponds.map((p) => ({ act: p.actividad, plan: p.plan, real: p.real }))).toEqual([
      { act: 'Toma de Parámetros/Nivel', plan: 2, real: 1 },
      { act: 'Toma de Parámetros/Arranque', plan: 1, real: 1 },
    ])
    expect(ponds.reduce((acc, p) => acc + (p.plan ?? 0), 0)).toBe(3)
  })

  it('detecta horas de TNP, clasificación (Lancha / Mal tiempo / Otros) y observaciones por cuadrilla', () => {
    expect(extraerHorasDeLinea('1 hora espera de lancha surtiendo combustible')).toBe(1)
    expect(extraerHorasDeLinea('45 min de demora por lluvia')).toBe(0.75)
    expect(extraerHorasDeLinea('1h 30m esperando zarpe')).toBe(1.5)
    expect(clasificarLineaTnp('1 hora espera de lancha surtiendo combustible')).toBe('Lancha')
    expect(clasificarLineaTnp('2 hrs diferido por mal tiempo y oleaje')).toBe('Mal tiempo')

    const texto = [
      'Bachaquero Lago',
      'Cuadrilla 1:',
      'Se revisaron BA 1745 y BA 2711.',
      '* 1 hora espera de lancha surtiendo combustible',
      'Ceuta Treco',
      'CT #2:',
      'Demora de 30 min por mal tiempo en el lago',
    ].join('\n')

    const cuadrillas = [cuad('c1', 'BL #1'), cuad('c2', 'CT #2')]
    const sugs = detectarSugerenciasTnpEnReporte(texto, cuadrillas, new Map(), new Map())

    expect(sugs.get('c1')).toEqual({
      cuadrillaId: 'c1',
      tnpHoras: 1,
      clasificacion: 'Lancha',
      observacion: '1 hora espera de lancha surtiendo combustible',
    })
    expect(sugs.get('c2')).toEqual({
      cuadrillaId: 'c2',
      tnpHoras: 0.5,
      clasificacion: 'Mal tiempo',
      observacion: 'Demora de 30 min por mal tiempo en el lago',
    })
    expect(sumarDiasIso('2026-11-30', 1)).toBe('2026-12-01')
  })

  it('al eliminar "Muestra" de "Toma de Parámetros/Muestra" queda "Toma de Parámetros" y se fusiona con la otra línea de Toma de Parámetros', () => {
    const asignaciones = [
      asig({ id: 'a1', objetivoId: 'pozo|p1', actividad: 'Toma de Parámetros' }),
      asig({ id: 'a2', objetivoId: 'pozo|p2', actividad: 'Toma de Parámetros' }),
      asig({ id: 'a3', objetivoId: 'pozo|p3', actividad: 'Toma de Parámetros/Muestra' }),
    ]

    const iniciales = crearPonderacionesDesdePlan(asignaciones, new Set(['p1', 'p3']))
    expect(iniciales).toHaveLength(2)
    const itemConMuestra = iniciales.find((i) => i.actividad === 'Toma de Parámetros/Muestra')!

    const trasQuitarMuestra = quitarSubActividadDeItem(iniciales, itemConMuestra.id, 'Muestra')
    // Ahora ambas son "Toma de Parámetros", por lo que se fusionan en 1 sola línea con plan = 3 y real = 2
    expect(trasQuitarMuestra).toHaveLength(1)
    expect(trasQuitarMuestra[0].actividad).toBe('Toma de Parámetros')
    expect(trasQuitarMuestra[0].plan).toBe(3)
    expect(trasQuitarMuestra[0].real).toBe(2)
    expect(sintetizarCadenasActividad(trasQuitarMuestra.map((i) => i.actividad))).toBe(
      'Toma de Parámetros',
    )
  })

  it('consolida un rango de fechas ordenando cronológicamente y combinando cierres guardados con asignaciones del plan', () => {
    const cuadrillas = [cuad('c1', 'BL #1'), cuad('c2', 'CT #2')]
    const asignaciones = [
      asig({ id: 'a1', fecha: '2026-11-30', cuadrillaId: 'c1', actividad: 'Medición' }),
      asig({ id: 'a2', fecha: '2026-11-29', cuadrillaId: 'c2', actividad: 'Nivel' }),
    ]
    const cierres = [
      {
        id: '2026-11-30|c1',
        fecha: '2026-11-30',
        cuadrillaId: 'c1',
        campo: 'Bachaquero Lago',
        numeroCuadrilla: '1',
        actividad: 'Medición',
        plan: 10,
        real: 8,
        ponderaciones: [],
        tnpHoras: 1,
        clasificacion: 'Lancha' as const,
        observaciones: 'Demora combustible',
      },
    ]

    const consolidado = construirFilasCierreRango(cuadrillas, asignaciones, cierres, new Map())
    expect(consolidado).toHaveLength(2)
    expect(consolidado[0].fecha).toBe('2026-11-29')
    expect(consolidado[0].cuadrillaId).toBe('c2')
    expect(consolidado[0].plan).toBe(1)
    expect(consolidado[1].fecha).toBe('2026-11-30')
    expect(consolidado[1].real).toBe(8)
  })
})
