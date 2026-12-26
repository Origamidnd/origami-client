import { isValidUrl } from '@/utils/network'

/** What was pasted: a subscription, the bot it is taken from (the most common wrong paste), or no link. */
export const linkKind = (text: string): 'subscription' | 'bot' | null => {
  const value = text.trim()
  if (/^((https?:\/\/)?(t\.me|telegram\.me)\/|tg:)/i.test(value)) return 'bot'
  return /^https?:\/\/\S+$/.test(value) && isValidUrl(value)
    ? 'subscription'
    : null
}
