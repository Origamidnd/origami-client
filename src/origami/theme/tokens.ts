export type PaperMode = 'light' | 'dark'

// Design A3 ("Титр"): quiet paper, 2 px ink frames around one record each, one orange accent.
export interface PaperTokens {
  // Surfaces: the window chrome (title bar and tabs), the sheet under the screens, a framed record,
  // raised controls and the pressed/hover tone.
  chrome: string
  sheet: string
  panel: string
  raised: string
  sunk: string
  ink: string
  muted: string
  // Hairline between rows inside a frame, and the 1 px border of controls.
  line: string
  border: string
  // The 2 px frame around one record: ink on light paper, softer grey on dark.
  frame: string
  // The fold: one line in two tones.
  creaseD: string
  creaseL: string
  primary: string
  onPrimary: string
  // The owner's orange: fill of the one main button, the crane, the open tab.
  acc: string
  onAcc: string
  accText: string
  accLine: string
  accSoft: string
  ok: string
  okSoft: string
  // Yellow-olive, so a warning never reads as the orange accent.
  warn: string
  warnSoft: string
  danger: string
  dangerSoft: string
  shPop: string
  // The logo crane's navy facets and the gap between facets.
  crN1: string
  crN2: string
  crGap: string
  onBd: string
  scrim: string
  fade: string
  // Older names still used by stock-styled dialogs and a few shared rules.
  bg: string
  plate: string
  crease: string
  accent: string
  accentText: string
  action: string
  onAction: string
  pale: string
  okBg: string
  okText: string
  warnBg: string
  warnText: string
  dangerBg: string
  dangerText: string
  chip: string
  shadow: string
}

const light = {
  chrome: '#E9E4DB',
  sheet: '#F2EEE6',
  panel: '#FDFBF7',
  raised: '#FFFFFF',
  sunk: '#ECE7DE',
  ink: '#1E1B18',
  muted: '#5C554D',
  line: '#E3DED5',
  border: '#8C8479',
  frame: '#1E1B18',
  creaseD: '#D6CFC3',
  creaseL: '#FFFFFF',
  primary: '#1E1B18',
  onPrimary: '#FBFAF7',
  acc: '#B94E14',
  onAcc: '#FFFFFF',
  accText: '#B04A12',
  accLine: '#C2541A',
  accSoft: '#F9DCC6',
  ok: '#2C6838',
  okSoft: '#E2EEE0',
  warn: '#6B5600',
  warnSoft: '#F4EBC4',
  danger: '#A12E28',
  dangerSoft: '#F8E2DE',
  shPop: '0 12px 32px rgba(30,27,24,.16), 0 1px 3px rgba(30,27,24,.14)',
  crN1: '#1E2B52',
  crN2: '#3A4C7E',
  crGap: 'rgba(255,255,255,.85)',
  onBd: '#FFFFFF',
  scrim: 'rgba(30,27,24,.35)',
  fade: 'rgba(30,27,24,.12)',
}

const dark = {
  chrome: '#141210',
  sheet: '#1B1916',
  panel: '#25221E',
  raised: '#2E2A26',
  sunk: '#2C2824',
  ink: '#EFEAE2',
  muted: '#ADA59A',
  line: '#3A3631',
  border: '#857D72',
  frame: '#857D72',
  creaseD: '#0F0D0B',
  creaseL: '#34302B',
  primary: '#EFEAE2',
  onPrimary: '#1C1A17',
  acc: '#F08A48',
  onAcc: '#1C1A17',
  accText: '#F49A5E',
  accLine: '#F08A48',
  accSoft: '#4A2C1A',
  ok: '#88C893',
  okSoft: '#1F3325',
  warn: '#E2C65A',
  warnSoft: '#38321A',
  danger: '#EF9184',
  dangerSoft: '#442522',
  shPop: '0 12px 32px rgba(0,0,0,.5), 0 1px 3px rgba(0,0,0,.5)',
  crN1: '#4A5E96',
  crN2: '#8497CC',
  crGap: 'rgba(0,0,0,.35)',
  onBd: '#1C1A17',
  scrim: 'rgba(0,0,0,.55)',
  fade: 'rgba(0,0,0,.4)',
}

const withAliases = (t: typeof light): PaperTokens => ({
  ...t,
  bg: t.sheet,
  plate: t.panel,
  crease: t.border,
  accent: t.accLine,
  accentText: t.accText,
  action: t.acc,
  onAction: t.onAcc,
  pale: t.accSoft,
  okBg: t.okSoft,
  okText: t.ok,
  warnBg: t.warnSoft,
  warnText: t.warn,
  dangerBg: t.dangerSoft,
  dangerText: t.danger,
  chip: t.sunk,
  shadow: t.ink,
})

export const paperTokens: Record<PaperMode, PaperTokens> = {
  light: withAliases(light),
  dark: withAliases(dark),
}

export const paperFonts = {
  // Stick Titr: only the state word, the greeting and the screen titles.
  display: "'Stick Titr', 'Golos Text', system-ui, sans-serif",
  body: "'Golos Text', system-ui, -apple-system, 'Segoe UI', sans-serif",
  mono: "ui-monospace, 'Cascadia Mono', Menlo, Consolas, monospace",
}

export const applyPaperCssVars = (mode: PaperMode) => {
  const tokens = paperTokens[mode]
  const root = document.documentElement
  for (const [key, value] of Object.entries(tokens)) {
    root.style.setProperty(
      `--o-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`,
      value,
    )
  }
  root.style.colorScheme = mode
  root.dataset.origamiMode = mode
}
