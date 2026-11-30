// Design A3 icons: one outline set (1.75 stroke, square caps) and small glyphs that always sit next
// to a word (check, dash, cross, bang). Shapes come from the approved mockup (.inhabited/var-a3).

const PATHS = {
  lock: (
    <>
      <rect x="5" y="9" width="10" height="8" />
      <path d="M7 9V6.5a3 3 0 0 1 6 0V9" />
    </>
  ),
  globe: (
    <>
      <circle cx="10" cy="10" r="7" />
      <path d="M3 10h14M10 3c2.6 2.6 2.6 11.4 0 14M10 3c-2.6 2.6-2.6 11.4 0 14" />
    </>
  ),
  camera: (
    <>
      <rect x="3.5" y="3.5" width="13" height="13" />
      <circle cx="10" cy="10" r="3.2" />
      <path d="M13.8 6.2h.4" />
    </>
  ),
  play: (
    <>
      <rect x="3" y="5" width="14" height="10" />
      <path d="M8.5 7.8v4.4l3.8-2.2z" />
    </>
  ),
  chat: (
    <>
      <path d="M3.5 5h13v8.5h-7l-3 2.5v-2.5h-3z" />
      <path d="M7.5 9.2h0M12.5 9.2h0" />
    </>
  ),
  plane: <path d="M3 9.6 17 4l-2.4 12-4.3-3.3L8 15.6v-4L14.6 6.5 6.4 11.2z" />,
  pad: (
    <>
      <rect x="2.5" y="6.5" width="15" height="8" />
      <path d="M6.5 9v3.5M4.8 10.7h3.4M12.5 9.7h0M14.5 11.7h0" />
    </>
  ),
  note: (
    <>
      <path d="M8 15V5l8-2v10" />
      <circle cx="6" cy="15" r="2" />
      <circle cx="14" cy="13" r="2" />
    </>
  ),
  tv: (
    <>
      <path d="M4 3.5h12.5v9l-3 3h-3l-2 2v-2H4z" />
      <path d="M9 7v3M13 7v3" />
    </>
  ),
  spark: (
    <path d="M10 3v4M10 13v4M3 10h4M13 10h4M5.5 5.5 8 8M12 12l2.5 2.5M14.5 5.5 12 8M8 12l-2.5 2.5" />
  ),
  g: <path d="M16.5 10H10M16.5 10a6.5 6.5 0 1 1-1.9-4.6" />,
  bank: <path d="M3 8l7-4 7 4zM5 8v6M8.5 8v6M11.5 8v6M15 8v6M3 16.5h14" />,
  sliders: (
    <>
      <path d="M3.5 6h13M3.5 14h13" />
      <rect x="6" y="4.5" width="3" height="3" fill="var(--o-sheet)" />
      <rect x="11" y="12.5" width="3" height="3" fill="var(--o-sheet)" />
    </>
  ),
  refresh: (
    <>
      <path d="M16 10a6 6 0 1 1-1.8-4.3" />
      <path d="M16 3.5v3.5h-3.5" />
    </>
  ),
  search: (
    <>
      <circle cx="9" cy="9" r="5" />
      <path d="M13 13l4 4" />
    </>
  ),
  chev: <path d="M8 5l5 5-5 5" />,
  down: <path d="M5 8l5 5 5-5" />,
  x: <path d="M5.5 5.5l9 9M14.5 5.5l-9 9" />,
  paste: (
    <>
      <rect x="5" y="4" width="10" height="13" />
      <path d="M8 4V2.8h4V4M7.5 9h5M7.5 12h5" />
    </>
  ),
  file: (
    <>
      <path d="M5 3h7l3 3v11H5z" />
      <path d="M12 3v3h3" />
    </>
  ),
  qr: (
    <>
      <rect x="3" y="3" width="5" height="5" />
      <rect x="12" y="3" width="5" height="5" />
      <rect x="3" y="12" width="5" height="5" />
      <path d="M12 12h2v2h-2zM15 15h2v2h-2zM12 16v1M16 12h1" />
    </>
  ),
  power: (
    <>
      <path d="M10 3v6.5" />
      <path d="M6.2 5.6a6 6 0 1 0 7.6 0" />
    </>
  ),
  card: (
    <>
      <rect x="2.5" y="5" width="15" height="10" />
      <path d="M2.5 8.5h15M5.5 12.5h3" />
    </>
  ),
  send: (
    <>
      <path d="M3 10l14-6-5 13-2.5-5z" />
      <path d="M9.5 12 17 4" />
    </>
  ),
  person: (
    <>
      <circle cx="10" cy="7" r="3" />
      <path d="M4 17c1-3.4 3.4-5 6-5s5 1.6 6 5" />
    </>
  ),
  out: <path d="M8 4h8v8M16 4 6 14M4 8v8h8" />,
  trash: <path d="M4 6h12M8 6V4h4v2M5.5 6l.8 11h7.4l.8-11" />,
  plus: <path d="M10 4v12M4 10h12" />,
  copy: (
    <>
      <rect x="7" y="7" width="10" height="10" />
      <path d="M13 7V3H3v10h4" />
    </>
  ),
  edit: <path d="M4 16l1-4 8-8 3 3-8 8zM11 6l3 3" />,
  dots: <path d="M5 10h0M10 10h0M15 10h0" />,
} as const

const GLYPHS = {
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  dash: <path d="M6 12h12" />,
  cross: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
  bang: <path d="M12 5v9M12 18v1.5" />,
} as const

export type IconName = keyof typeof PATHS
export type GlyphName = keyof typeof GLYPHS

export const Ic = ({
  name,
  className,
}: {
  name: IconName
  className?: string
}) => (
  <svg
    className={className ? `a3-ic ${className}` : 'a3-ic'}
    viewBox="0 0 20 20"
    aria-hidden="true"
    focusable="false"
  >
    {PATHS[name]}
  </svg>
)

export const Gl = ({
  name,
  className,
}: {
  name: GlyphName
  className?: string
}) => (
  <svg
    className={className ? `a3-gl ${className}` : 'a3-gl'}
    viewBox="0 0 24 24"
    aria-hidden="true"
    focusable="false"
  >
    {GLYPHS[name]}
  </svg>
)
