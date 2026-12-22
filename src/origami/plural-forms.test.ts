import { describe, expect, it } from 'vitest'

// The code picks these forms by itself (Intl.PluralRules), so the key check does not see them as
// used, and a missing one shows up on screen as a raw key.
type Forms = Record<string, string>
interface Texts {
  programs: { count: Forms }
  home: { subscription: { days: Forms } }
}

const files = import.meta.glob<Texts>('../locales/*/origami.json', {
  eager: true,
  import: 'default',
})
const TAGS: Record<string, string> = { zhtw: 'zh-TW', jp: 'ja' }
const locales = Object.entries(files).map(([path, texts]): [string, Texts] => [
  path.split('/')[2],
  texts,
])

describe('plural forms', () => {
  it('sees the languages', () => {
    expect(locales.map(([name]) => name)).toContain('ru')
  })

  it.each(locales)('%s has every form it needs', (name, texts) => {
    const { pluralCategories } = new Intl.PluralRules(
      TAGS[name] ?? name,
    ).resolvedOptions()
    for (const forms of [texts.programs.count, texts.home.subscription.days]) {
      expect(Object.keys(forms)).toEqual(
        expect.arrayContaining(pluralCategories),
      )
    }
  })
})
