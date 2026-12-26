import { Menu, MenuItem } from '@mui/material'
import { useLockFn } from 'ahooks'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'

import { BaseErrorBoundary } from '@/components/base'
import { useProfiles } from '@/hooks/use-profiles'
import { useVerge } from '@/hooks/use-verge'
import { showNotice } from '@/services/notice-service'

import { formatBytes } from '../format-bytes'
import { CraneMark } from '../home/crane-mark'
import { useConnection } from '../home/use-connection'
import {
  familyOf,
  folderName,
  isGenericName,
  isLinkablePublisher,
  type ProgramChoice,
  programFolder,
  programKey,
  publisherLink,
  routeOf,
  withProgramChoice,
} from '../routes/linked'
import {
  learnPublishers,
  publisherOf,
  publishersVersion,
  subscribePublishers,
} from '../routes/publishers'
import { OWN_GROUP } from '../routes/routes'
import { countryLabel } from '../servers/country'
import { parseServerName } from '../servers/model'
import { Gl, Ic } from '../ui/icons'
import type { FocusGroupState } from '../use-focus-group'

import { changeProgram } from './change-program'
import {
  gameTitleOf,
  gameTitlesVersion,
  learnGameTitles,
  subscribeGameTitles,
} from './game-titles'
import {
  keepOrder,
  type ProgramStat,
  programWay,
  sortPrograms,
} from './program-traffic'
import { useProgramTraffic } from './use-program-traffic'

const MAX_ROWS = 50

const CHOICES: ProgramChoice[] = ['auto', 'direct', 'vpn']

/** A sentence with one `<link>...</link>` part; that part becomes a link-styled button. */
const withLink = (text: string, onClick: () => void) => {
  const match = /^(.*?)<link>(.*?)<\/link>(.*)$/s.exec(text)
  if (!match) return text
  return (
    <>
      {match[1]}
      <button type="button" className="a3-link" onClick={onClick}>
        {match[2]}
      </button>
      {match[3]}
    </>
  )
}

/** Which programs use the internet, how they go and how much; each can be sent another way. */
export const OrigamiPrograms = () => {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { verge, patchVerge } = useVerge()
  const { connected, shownMode: mode, connect } = useConnection()
  const { programs } = useProgramTraffic()
  const { profiles, current } = useProfiles()
  const noSubscription = !!profiles && current?.type !== 'remote'
  const routes = verge?.origami_routes ?? []
  useSyncExternalStore(subscribePublishers, publishersVersion)
  const seen = [...programs.values()]
  const pathsKey = seen.map((stat) => stat.path ?? '').join('|')
  useSyncExternalStore(subscribeGameTitles, gameTitlesVersion)
  useEffect(() => {
    const paths = pathsKey.split('|')
    void learnPublishers(paths)
    void learnGameTitles(paths)
  }, [pathsKey])

  // The way menu of one row: the button it opened from and the program.
  // Filters the list by program name, game title or file.
  const [query, setQuery] = useState('')
  const [menu, setMenu] = useState<{
    anchor: HTMLElement
    stat: ProgramStat
  } | null>(null)
  const [turningOn, setTurningOn] = useState(false)

  /** The publisher that links this program with others, if any. */
  const publisherHint = (stat: ProgramStat) => {
    const route = routeOf(routes, stat.name, stat.path)
    const publisher = route?.publisher ?? publisherOf(stat.path)
    return isLinkablePublisher(publisher) ? publisher : null
  }

  const choiceOf = (stat: ProgramStat) =>
    (routeOf(routes, stat.name, stat.path)?.via as ProgramChoice | undefined) ??
    'auto'

  /** What else changes with this program, once it has a choice or belongs to a family. */
  const linkedHint = (stat: ProgramStat) => {
    const family = familyOf(stat.name, stat.path)
    if (family) {
      return t('origami.programs.linked.family', { family: family.title })
    }
    const publisher = publisherHint(stat)
    if (publisher) {
      return t('origami.programs.linked.family', { family: publisher })
    }
    const folder = routeOf(routes, stat.name, stat.path)?.folder
    return folder
      ? t('origami.programs.linked.folder', { folder: folderName(folder) })
      : null
  }

  // No lock: changes wait for each other in updateRoutes, and a lock would drop the second one.
  const setChoice = async (stat: ProgramStat, choice: ProgramChoice) => {
    const { name, path } = stat
    const link = publisherLink(seen, name, path, publisherOf)
    const next = withProgramChoice(routes, name, path, choice, link)
    const family = familyOf(name, path)
    const folder = routeOf(next, name, path)?.folder
    const publisher = publisherHint(stat)
    const label = family
      ? t('origami.programs.linked.allOf', { family: family.title })
      : publisher
        ? t('origami.programs.linked.allOf', { family: publisher })
        : folder
          ? t('origami.programs.linked.withFolder', { name })
          : name
    try {
      await changeProgram(
        patchVerge,
        (fresh) => withProgramChoice(fresh, name, path, choice, link),
        { name, path },
        choice,
      )
      showNotice.success(`origami.programs.set.${choice}`, { name: label })
    } catch (error) {
      showNotice.error(error)
    }
  }

  const turnOn = useLockFn(async () => {
    setTurningOn(true)
    try {
      await connect()
    } catch (error) {
      showNotice.error(error)
    } finally {
      setTurningOn(false)
    }
  })

  // Programs with an own rule stay listed even with no traffic, so the rule can be undone here.
  const rows = new Map(programs)
  for (const route of routes) {
    if (route.kind !== 'app' || !route.value) continue
    const known = [...rows.values()].some(
      ({ name }) => name.toLowerCase() === route.value?.toLowerCase(),
    )
    if (!known) {
      rows.set(route.value, {
        name: route.value,
        direct: 0,
        vpn: 0,
        activeDirect: 0,
        activeVpn: 0,
      })
    }
  }
  const needle = query.trim().toLowerCase()
  const sorted = sortPrograms(rows.values())
    .filter(
      (stat) =>
        !needle ||
        [stat.name, gameTitleOf(stat.path) ?? '', stat.path ?? '']
          .join(' ')
          .toLowerCase()
          .includes(needle),
    )
    .slice(0, MAX_ROWS)
  // The busiest go first, but a row must not jump away from under the cursor: that sent a click to
  // another program. The order is held while the pointer is over the list.
  const heldOrderRef = useRef<string[] | null>(null)
  const list = heldOrderRef.current
    ? keepOrder(sorted, heldOrderRef.current)
    : sorted

  // Games first (a known game title or a launcher family), then the rest, each in the list order.
  const isGame = (stat: ProgramStat) =>
    !!gameTitleOf(stat.path) || !!familyOf(stat.name, stat.path)
  const games = list.filter(isGame)
  const others = list.filter((stat) => !isGame(stat))
  const groups = games.length
    ? [
        {
          id: 'games',
          title: t('origami.programs.groups.games'),
          items: games,
        },
        {
          id: 'other',
          title: t('origami.programs.groups.other'),
          items: others,
        },
      ].filter((group) => group.items.length)
    : [{ id: 'all', title: null, items: others }]

  const countLabel = (count: number) => {
    const form = new Intl.PluralRules(i18n.language).select(count)
    return t(`origami.programs.count.${form}` as never, { count })
  }

  /** How it goes: what its open connections show, or the choice while it is offline. */
  const wayOf = (stat: ProgramStat): { main: string; rest?: string } => {
    const way = programWay(stat)
    if (way === 'vpn') {
      const server = stat.server ? parseServerName(stat.server).base : ''
      return { main: t('origami.programs.way.vpn'), rest: server || undefined }
    }
    if (way === 'direct') return { main: t('origami.programs.way.direct') }
    if (way === 'both') {
      return {
        main: t('origami.programs.way.bothMain'),
        rest: t('origami.programs.way.bothRest'),
      }
    }
    return { main: t(`origami.programs.way.${choiceOf(stat)}`) }
  }

  const openOwnRules = () => {
    const state: FocusGroupState = { origamiFocusGroup: OWN_GROUP }
    navigate('/proxies', { state })
  }

  const openModeSwitch = () => navigate('/settings')

  const row = (stat: ProgramStat) => {
    const key = programKey(stat)
    const linked = stat.name ? linkedHint(stat) : null
    const folder = programFolder(stat.path)
    // Two programs may share a common file name: the folder tells them apart.
    const game =
      gameTitleOf(stat.path) ??
      (isGenericName(stat.name) && folder ? folderName(folder) : null)
    const title = game ?? (stat.name || t('origami.programs.unknown'))
    const way = wayOf(stat)
    const viaVpn = programWay(stat) === 'vpn'
    const wayText = way.rest
      ? `${way.main}, ${viaVpn ? countryLabel(way.rest).name : way.rest}`
      : way.main
    const offline =
      programWay(stat) === 'idle' && stat.direct + stat.vpn > 0
        ? t('origami.programs.way.idle')
        : null
    const notes = [
      game ? stat.name : null,
      stat.name ? null : t('origami.programs.unknownHint'),
      linked,
      offline,
    ].filter((note): note is string => !!note)
    return (
      <div className="a3-prow" key={key || 'unknown'}>
        <div className="a3-pname">
          <b title={stat.name || undefined}>{title}</b>
          {notes.map((note) => (
            <span key={note} className="a3-meta">
              {note}
            </span>
          ))}
        </div>
        <div className="a3-pw-col">
          {stat.name ? (
            <button
              type="button"
              className="a3-pway"
              aria-haspopup="menu"
              aria-expanded={!!menu && programKey(menu.stat) === key}
              aria-label={t('origami.programs.change', {
                name: title,
                way: wayText,
              })}
              onClick={(event) =>
                setMenu({ anchor: event.currentTarget, stat })
              }
            >
              <span className="a3-pway__t">
                <span className="a3-pway__w">{way.main}</span>
                {way.rest &&
                  (viaVpn ? (
                    <>
                      {': '}
                      {countryLabel(way.rest).code && (
                        <span className="a3-cc">
                          {countryLabel(way.rest).code}
                        </span>
                      )}{' '}
                      {countryLabel(way.rest).name}
                    </>
                  ) : (
                    `, ${way.rest}`
                  ))}
              </span>
              <Ic name="down" className="a3-pway__chev" />
            </button>
          ) : (
            <span className="a3-muted">{wayText}</span>
          )}
        </div>
        <div className="a3-ptraffic a3-num">
          {formatBytes(stat.direct + stat.vpn)}
        </div>
      </div>
    )
  }

  const menuChoice = menu ? choiceOf(menu.stat) : null

  return (
    <BaseErrorBoundary>
      <div className="a3-page a3-programs">
        <div className="a3-head">
          <div className="a3-head__t">
            <h1 className="a3-title">{t('origami.programs.title')}</h1>
            <p>{t('origami.programs.lead')}</p>
          </div>
          {(rows.size > 0 || needle) && (
            <div className="a3-head__actions">
              <label className="a3-input a3-psearch">
                <Ic name="search" />
                <input
                  type="search"
                  value={query}
                  aria-label={t('origami.programs.search')}
                  placeholder={t('origami.programs.search')}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
            </div>
          )}
        </div>

        {list.length === 0 && needle ? (
          <p className="a3-meta">
            {t('origami.programs.notFound', { query: query.trim() })}
          </p>
        ) : list.length === 0 ? (
          <section className="a3-pempty">
            <CraneMark state="off" size="small" />
            <div>
              <h2>{t('origami.programs.emptyTitle')}</h2>
              <p>
                {connected
                  ? t('origami.programs.empty')
                  : noSubscription
                    ? t('origami.programs.noSubscription')
                    : t('origami.programs.off')}
              </p>
              {!connected && noSubscription && (
                <button
                  type="button"
                  className="a3-btn a3-btn--primary a3-btn--lg"
                  onClick={() => navigate('/')}
                >
                  <Ic name="plus" />
                  {t('origami.programs.addSubscription')}
                </button>
              )}
              {!connected && !noSubscription && (
                <button
                  type="button"
                  className="a3-btn a3-btn--primary a3-btn--lg"
                  aria-busy={turningOn}
                  disabled={turningOn}
                  onClick={() => void turnOn()}
                >
                  <Ic name="power" />
                  {t('origami.programs.turnOn')}
                </button>
              )}
              <p className="a3-meta a3-pempty__foot">
                {withLink(t('origami.programs.emptyFoot'), openOwnRules)}
              </p>
            </div>
          </section>
        ) : (
          <>
            {!connected && (
              <div className="a3-hintband a3-phint" role="status">
                <Gl name="bang" />
                <span>{t('origami.programs.offBand')}</span>
              </div>
            )}
            {connected && mode === 'proxy' && (
              <div className="a3-hintband a3-phint">
                <Gl name="bang" />
                <span>
                  {withLink(t('origami.programs.proxyHint'), openModeSwitch)}
                </span>
              </div>
            )}

            <div
              className="a3-frame a3-plist"
              onMouseEnter={() => {
                heldOrderRef.current = list.map(programKey)
              }}
              onMouseLeave={() => {
                heldOrderRef.current = null
              }}
            >
              <div className="a3-prow a3-pcols" aria-hidden="true">
                <span>{t('origami.programs.cols.name')}</span>
                <span className="a3-pw-col">
                  {t('origami.programs.cols.way')}
                </span>
                <span className="a3-ptraffic">
                  {t('origami.programs.cols.traffic')}
                </span>
              </div>
              {groups.map((group) =>
                group.title ? (
                  <section
                    key={group.id}
                    className="a3-pgroup"
                    aria-label={group.title}
                  >
                    <div className="a3-pg-head">
                      <h2>{group.title}</h2>
                      <span className="a3-meta">
                        {countLabel(group.items.length)}
                      </span>
                    </div>
                    <hr className="a3-crease" />
                    {group.items.map(row)}
                  </section>
                ) : (
                  <div key={group.id} className="a3-pgroup">
                    {group.items.map(row)}
                  </div>
                ),
              )}
            </div>

            <p className="a3-meta a3-pfoot">
              {withLink(t('origami.programs.foot'), openOwnRules)}
            </p>
          </>
        )}

        <Menu
          open={!!menu}
          anchorEl={menu?.anchor}
          onClose={() => setMenu(null)}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
          transformOrigin={{ vertical: 'top', horizontal: 'left' }}
        >
          {CHOICES.map((choice) => (
            <MenuItem
              key={choice}
              dense
              role="menuitemradio"
              aria-checked={menuChoice === choice}
              selected={menuChoice === choice}
              className="a3-pmenu__item"
              onClick={() => {
                const stat = menu?.stat
                setMenu(null)
                if (stat && choice !== menuChoice) void setChoice(stat, choice)
              }}
            >
              <span className="a3-pmenu__check">
                {menuChoice === choice && <Gl name="check" />}
              </span>
              {t(
                choice === 'auto'
                  ? 'origami.programs.auto'
                  : `origami.routes.${choice}`,
              )}
            </MenuItem>
          ))}
        </Menu>
      </div>
    </BaseErrorBoundary>
  )
}

export default OrigamiPrograms
