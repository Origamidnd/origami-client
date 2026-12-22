/** The simple screens assume rule mode; a mode not read yet may be the wrong one. */
export const needsRuleMode = (mode: string | null | undefined) =>
  mode?.toLowerCase() !== 'rule'
