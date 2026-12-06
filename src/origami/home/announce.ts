// The subscription's `announce` header is meant for me to write to people, but the panel also fills
// it with a status line for Happ ("📅 30 дн. | 📊 20 GiB/0 | ... https://sub.origamivpn.pro/<id>").
// That line repeats what the subscription frame shows and leaks the personal link, so Home skips it.

const STATUS_LINE = [
  // "26845 дн. |", the Happ template's days left.
  /\d+\s*дн\.\s*\|/i,
  // "20.91 GiB/0", traffic used of the limit.
  /\d\s*[KMGT]iB\s*\/\s*\d/i,
  // The personal subscription page.
  /sub\.origamivpn\.pro\/\S+/i,
]

/** True for the panel's status line, which is not a message from me. */
export const isStatusLine = (text: string) =>
  STATUS_LINE.some((pattern) => pattern.test(text))

/** The message to show on Home, or null when there is none worth showing. */
export const announceText = (raw: string | null | undefined) => {
  const text = raw?.replace(/\s+/g, ' ').trim()
  if (!text || isStatusLine(text)) return null
  return text
}

/** Longer messages start folded to a few lines with "Подробнее". */
export const LONG_ANNOUNCE = 180
