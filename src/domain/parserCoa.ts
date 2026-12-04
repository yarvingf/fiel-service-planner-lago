/**
 * Parser de mensajes COA (estatus de pozos pegados, formato WhatsApp).
 * Port del módulo independiente "PozosA-C COA" a TypeScript — mismas reglas.
 *
 * Reglas:
 * - Solo cuentan líneas que EMPIEZAN con 🟢 (Abierto) o 🔴 (Cerrado).
 * - VLC/VLG + 4 dígitos + letra opcional (solo A o B) → "VLG3301A".
 * - BA + número (pegado, separado o con guion): el número termina en el
 *   primer espacio o guion ("BA 793 - 300" → solo "793"). Una letra final
 *   solo cuenta pegada al número. Se rellena con ceros a la izquierda
 *   hasta 4 caracteres (la letra cuenta) → "BA 0011", "BA 011A".
 * - Si el número ya tiene 4+ dígitos la letra nunca se recorta.
 */

export type EstatusMensaje = 'Abierto' | 'Cerrado'

export interface PozoCoaDetectado {
  /** Código normalizado tal como lo emite el parser ("BA 0011", "VLG3301A"). */
  codigo: string
  estatus: EstatusMensaje
}

const VERDE = '🟢'
const ROJO = '🔴'

const RE_VL = /\b(VL[CG])\s*-?\s*(\d{4})([AB])?/gi
const RE_BA = /\bBA[ \t-]*(\d+[A-Za-z]?)/gi

/** Regla de oro: solo cuenta si la línea EMPIEZA con círculo verde o rojo. */
function estadoDeLinea(linea: string): EstatusMensaje | null {
  const t = linea.trimStart()
  if (t.startsWith(VERDE)) return 'Abierto'
  if (t.startsWith(ROJO)) return 'Cerrado'
  return null
}

function normalizarBA(token: string): string {
  // token ya viene aislado por el regex (número + letra pegada, si tiene).
  const m = /^(\d+)([A-Za-z]?)$/.exec(token)
  const numero = m ? m[1] : token
  const letra = m ? m[2].toUpperCase() : ''
  return `BA ${numero.padStart(4 - letra.length, '0')}${letra}`
}

function extraerPozos(linea: string): string[] {
  const pozos: string[] = []
  const ocupados: [number, number][] = []

  for (const m of linea.matchAll(RE_VL)) {
    pozos.push(m[1].toUpperCase() + m[2] + (m[3] ? m[3].toUpperCase() : ''))
    ocupados.push([m.index, m.index + m[0].length])
  }
  for (const m of linea.matchAll(RE_BA)) {
    // Ignorar un "BA" dentro de un match VL (improbable, pero por seguridad).
    if (ocupados.some(([s, e]) => m.index >= s && m.index < e)) continue
    pozos.push(normalizarBA(m[1]))
    ocupados.push([m.index, m.index + m[0].length])
  }
  return pozos
}

/**
 * Procesa el mensaje completo: pozo → estatus, deduplicado conservando orden
 * (si el mismo pozo aparece dos veces, manda el primero — igual que el original).
 */
export function parsearMensajeCoa(texto: string): PozoCoaDetectado[] {
  const vistos = new Map<string, EstatusMensaje>()
  for (const linea of texto.split('\n')) {
    const estatus = estadoDeLinea(linea)
    if (!estatus) continue
    for (const codigo of extraerPozos(linea)) {
      if (!vistos.has(codigo)) vistos.set(codigo, estatus)
    }
  }
  return [...vistos.entries()].map(([codigo, estatus]) => ({ codigo, estatus }))
}

/**
 * Variante libre: extrae códigos de pozo de CUALQUIER texto pegado, sin
 * exigir 🟢/🔴 al inicio de línea (una lista suelta de pozos, una columna
 * de Excel copiada, un mensaje cualquiera). Deduplicado conservando orden.
 * Solo detecta códigos con prefijo explícito (BA / VLC / VLG) — números
 * sueltos no cuentan como pozo para evitar falsos positivos.
 */
export function extraerCodigosPozos(texto: string): string[] {
  const vistos = new Set<string>()
  const out: string[] = []
  for (const linea of texto.split('\n')) {
    for (const codigo of extraerPozos(linea)) {
      if (!vistos.has(codigo)) {
        vistos.add(codigo)
        out.push(codigo)
      }
    }
  }
  return out
}

export interface TokenTextoReporte {
  tipo: 'texto'
  texto: string
}

export interface TokenPozoReporte {
  tipo: 'pozo'
  /** Fragmento original tal como fue escrito en el reporte (ej. "ba-793"). */
  original: string
  /** Código normalizado (ej. "BA 0793", "VLG3301A"). */
  codigo: string
  /** Índice global de aparición (0, 1, 2, …) para anclar el scroll. */
  ocurrenciaIdx: number
  /** Índice de línea (0-based) donde aparece. */
  lineaIdx: number
}

export type TokenReporte = TokenTextoReporte | TokenPozoReporte

export interface LineaTokenizadaReporte {
  lineaIdx: number
  tokens: TokenReporte[]
}

export interface EntradaIndiceReporte {
  /** Código normalizado ("BA 0793", "VLG3301A"). */
  codigo: string
  /** Índices de cada aparición en el texto (`ocurrenciaIdx`) en orden. */
  ocurrencias: number[]
  /** Primera línea donde se menciona (0-based). */
  primeraLinea: number
  /** Extracto corto de la primera línea donde aparece. */
  contexto: string
}

export interface ResultadoTokenizarReporte {
  lineas: LineaTokenizadaReporte[]
  indice: EntradaIndiceReporte[]
  totalOcurrencias: number
  /** Texto completo con todos los códigos reemplazados por su forma normalizada. */
  textoNormalizado: string
}

/**
 * Detecta pozos en una línea con sus rangos `[inicio, fin)` y código normalizado.
 * Evita confundir instalaciones comunes en reportes:
 * - `EF-BA-17` (precedido por `EF-`)
 * - `BA 1-02` / `BA 9-09` (múltiple de gas: 1 o 2 dígitos seguidos de `-dd` sin espacio)
 */
function detectarMatchesLinea(linea: string): { inicio: number; fin: number; codigo: string }[] {
  const hits: { inicio: number; fin: number; codigo: string }[] = []

  for (const m of linea.matchAll(RE_VL)) {
    const inicio = m.index
    const fin = inicio + m[0].length
    const codigo = m[1].toUpperCase() + m[2] + (m[3] ? m[3].toUpperCase() : '')
    hits.push({ inicio, fin, codigo })
  }

  for (const m of linea.matchAll(RE_BA)) {
    const inicio = m.index
    const fin = inicio + m[0].length
    if (hits.some((h) => inicio >= h.inicio && inicio < h.fin)) continue
    // Ignorar "EF-BA-17"
    const antes = linea.slice(Math.max(0, inicio - 3), inicio).toUpperCase()
    if (antes === 'EF-' || antes === 'EF ') continue
    // Ignorar múltiples tipo "BA 1-02" (1-2 dígitos sin letra seguidos de "-dd" pegado)
    const token = m[1]
    const resto = linea.slice(fin)
    if (/^\d{1,2}$/.test(token) && /^-\d{2}\b/.test(resto)) continue
    hits.push({ inicio, fin, codigo: normalizarBA(token) })
  }

  hits.sort((a, b) => a.inicio - b.inicio)
  return hits
}

/**
 * Tokeniza un reporte libre conservando el texto íntegro línea por línea,
 * normalizando cada mención de pozo y construyendo un índice de navegación.
 */
export function tokenizarReportePozos(texto: string): ResultadoTokenizarReporte {
  const lineasCrudas = texto.split('\n')
  const lineas: LineaTokenizadaReporte[] = []
  const mapaIndice = new Map<string, EntradaIndiceReporte>()
  const lineasNorm: string[] = []
  let ocurrenciaIdx = 0

  for (let i = 0; i < lineasCrudas.length; i++) {
    const linea = lineasCrudas[i]
    const matches = detectarMatchesLinea(linea)
    if (matches.length === 0) {
      lineas.push({ lineaIdx: i, tokens: [{ tipo: 'texto', texto: linea }] })
      lineasNorm.push(linea)
      continue
    }

    const tokens: TokenReporte[] = []
    let cursor = 0
    let normBuilder = ''

    for (const m of matches) {
      if (m.inicio > cursor) {
        const frag = linea.slice(cursor, m.inicio)
        tokens.push({ tipo: 'texto', texto: frag })
        normBuilder += frag
      }
      const original = linea.slice(m.inicio, m.fin)
      const occ = ocurrenciaIdx++
      tokens.push({
        tipo: 'pozo',
        original,
        codigo: m.codigo,
        ocurrenciaIdx: occ,
        lineaIdx: i,
      })
      normBuilder += m.codigo

      let entrada = mapaIndice.get(m.codigo)
      if (!entrada) {
        const limpio = linea.trim().replace(/\s+/g, ' ')
        entrada = {
          codigo: m.codigo,
          ocurrencias: [],
          primeraLinea: i,
          contexto: limpio.length > 60 ? `${limpio.slice(0, 57)}…` : limpio,
        }
        mapaIndice.set(m.codigo, entrada)
      }
      entrada.ocurrencias.push(occ)
      cursor = m.fin
    }

    if (cursor < linea.length) {
      const frag = linea.slice(cursor)
      tokens.push({ tipo: 'texto', texto: frag })
      normBuilder += frag
    }

    lineas.push({ lineaIdx: i, tokens })
    lineasNorm.push(normBuilder)
  }

  return {
    lineas,
    indice: [...mapaIndice.values()],
    totalOcurrencias: ocurrenciaIdx,
    textoNormalizado: lineasNorm.join('\n'),
  }
}
