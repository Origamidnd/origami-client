import type { IconName } from '../ui/icons'

import { serviceIconKey, type ServiceIconKey } from './service-names'

// The outline icon of design A3 for each template service.
const ICONS: Record<ServiceIconKey, IconName> = {
  blocked: 'lock',
  other: 'globe',
  youtube: 'play',
  discord: 'chat',
  telegram: 'plane',
  games: 'pad',
  music: 'note',
  twitch: 'tv',
  ai: 'spark',
  google: 'g',
  russia: 'bank',
  own: 'sliders',
  unknown: 'globe',
}

export const serviceIcon = (groupName: string): IconName =>
  ICONS[serviceIconKey(groupName)]
