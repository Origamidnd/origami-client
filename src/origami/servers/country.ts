// Country codes for the thin "FI" / "DE" boxes of design A3, read from the flag in a server name.

const REGIONAL_A = 0x1f1e6
const FLAG = /([\u{1F1E6}-\u{1F1FF}])([\u{1F1E6}-\u{1F1FF}])/u

export interface CountryLabel {
  /** Two Latin letters from the flag, e.g. "FI"; undefined for names without a flag. */
  code?: string
  /** The name without the flag and the template marks, e.g. "Финляндия СПБ". */
  name: string
}

export const countryLabel = (base: string): CountryLabel => {
  const flag = FLAG.exec(base)
  const code = flag
    ? String.fromCharCode(
        ...[flag[1], flag[2]].map(
          (part) => (part.codePointAt(0) ?? REGIONAL_A) - REGIONAL_A + 65,
        ),
      )
    : undefined
  const name = base
    .replace(FLAG, '')
    .replace(/^(?:[^\p{L}\p{N}]|\s)+/u, '')
    .replace(/\s+/g, ' ')
    .trim()
  return { code, name: name || base }
}
