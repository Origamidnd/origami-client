/** "22 дня", "1 день": the plural form of the language picks the key. */
export const pluralDays = (
  count: number,
  language: string,
  t: (key: string, o?: object) => string,
) => {
  const form = new Intl.PluralRules(language).select(count)
  return t(`origami.home.subscription.days.${form}`, { count })
}
