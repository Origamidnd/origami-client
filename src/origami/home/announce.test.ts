import { describe, expect, it } from 'vitest'

import { announceText, isStatusLine } from './announce'

describe('announce on Home', () => {
  it('skips the Happ status line the panel puts into announce', () => {
    const line =
      '📅 26845 дн. | 📊 20.91 GiB/0 | RU-приложения работают с VPN Страница подписки - https://sub.origamivpn.pro/AbCdEf123 Канал с новостями - https://t.me/origamivpn'
    expect(isStatusLine(line)).toBe(true)
    expect(announceText(line)).toBeNull()
  })

  it('keeps a message written by hand, links to the channel included', () => {
    const text =
      'Сегодня ночью обновляю Швецию, 10 минут может не работать. Новости: https://t.me/origamivpn'
    expect(announceText(text)).toBe(text)
  })

  it('drops empty text and squeezes spaces', () => {
    expect(announceText('   ')).toBeNull()
    expect(announceText(undefined)).toBeNull()
    expect(announceText(' Привет,\n\nвсем ')).toBe('Привет, всем')
  })
})
