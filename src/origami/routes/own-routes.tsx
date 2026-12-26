import { open } from '@tauri-apps/plugin-dialog'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useConnectionData } from '@/hooks/use-connection-data'
import { useVerge } from '@/hooks/use-verge'
import type { IOrigamiRoute } from '@/services/bindings'
import { showNotice } from '@/services/notice-service'

import { changeProgram } from '../apps/change-program'
import { CraneMark } from '../home/crane-mark'
import { useConnection } from '../home/use-connection'
import { Gl, Ic } from '../ui/icons'

import {
  familyOf,
  folderName,
  type LinkedProgram,
  type ProgramChoice,
  withProgramChoice,
} from './linked'
import {
  changeRoute,
  cleanValue,
  recentProcesses,
  removeRoute,
  routeKey,
  type RouteKind,
  type RouteVia,
  upsertRoute,
} from './routes'
import { updateRoutes } from './update-routes'

const isWindows = navigator.userAgent.includes('Windows')

export const Seg = <T extends string>({
  value,
  options,
  onChange,
  label,
  id,
}: {
  value: T
  options: [T, string][]
  onChange: (value: T) => void
  label?: string
  /** Labelled by a visible caption instead of `label`. */
  id?: string
}) => (
  <div
    className="a3-seg"
    role="radiogroup"
    aria-label={id ? undefined : label}
    aria-labelledby={id}
  >
    {options.map(([option, text]) => (
      <button
        key={option}
        type="button"
        role="radio"
        aria-checked={value === option}
        onClick={() => onChange(option)}
      >
        {text}
      </button>
    ))}
  </div>
)

/**
 * The user's own routes, on top of the subscription's rules: a program or a site sent direct or
 * through the VPN until the route is removed. The core puts them first (enhance/origami_routes.rs).
 */
export const OwnRoutes = () => {
  const { t } = useTranslation()
  const { verge, patchVerge } = useVerge()
  const { shownMode: mode } = useConnection()
  const routes = verge?.origami_routes ?? []
  const [kind, setKind] = useState<RouteKind>('app')
  const [via, setVia] = useState<RouteVia>('direct')
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)
  // The whole path of a file picked from disk, which shows what else belongs to the program.
  const [pickedPath, setPickedPath] = useState<string | null>(null)

  const {
    response: { data: connections },
  } = useConnectionData({ enabled: kind === 'app' })
  const recent =
    kind === 'app'
      ? recentProcesses(
          [...connections.activeConnections, ...connections.closedConnections],
          routes,
        )
      : []

  const save = async (
    update: (saved: IOrigamiRoute[]) => IOrigamiRoute[] | null,
    program?: LinkedProgram,
    choice: ProgramChoice = 'auto',
  ) => {
    setSaving(true)
    try {
      if (program) await changeProgram(patchVerge, update, program, choice)
      else await updateRoutes(patchVerge, update)
      return true
    } catch (error) {
      showNotice.error(error)
      return false
    } finally {
      setSaving(false)
    }
  }

  const add = async (raw = value) => {
    const clean = cleanValue(kind, raw)
    if (!clean) {
      showNotice.error(
        kind === 'app' ? 'origami.routes.badApp' : 'origami.routes.badSite',
      )
      return
    }
    const path =
      pickedPath && cleanValue('app', pickedPath) === clean ? pickedPath : null
    const added = await save(
      (saved) =>
        kind === 'app'
          ? withProgramChoice(saved, clean, path, via)
          : upsertRoute(saved, { kind, value: clean, via }),
      kind === 'app' ? { name: clean, path } : undefined,
      via,
    )
    if (added) {
      setValue('')
      setPickedPath(null)
      showNotice.success('origami.routes.added', { name: clean })
    }
  }

  const pickFile = async () => {
    const file = await open({
      directory: false,
      multiple: false,
      filters: isWindows
        ? [{ name: t('origami.routes.programs'), extensions: ['exe'] }]
        : undefined,
    })
    if (typeof file === 'string') {
      setValue(cleanValue('app', file) ?? '')
      setPickedPath(file)
    }
  }

  const hasApps = routes.some((route) => route.kind === 'app')

  const programOf = (route: IOrigamiRoute) =>
    route.kind === 'app' && route.value ? { name: route.value } : undefined

  const kindOf = (route: IOrigamiRoute) => {
    if (route.kind !== 'app') return t('origami.routes.site')
    const what =
      familyOf(route.value ?? '')?.title ??
      (route.folder ? folderName(route.folder) : null)
    return what
      ? t('origami.routes.appLinked', { what })
      : t('origami.routes.app')
  }

  return (
    <div className="a3-rules">
      {routes.length === 0 ? (
        <div className="a3-empty-mini">
          <CraneMark state="off" size="small" />
          <p>
            <b>{t('origami.routes.emptyTitle')}</b>{' '}
            {t('origami.routes.emptyText')}
          </p>
        </div>
      ) : (
        <ul className="a3-rules__list">
          {routes.map((route) => (
            <li key={routeKey(route)}>
              <span className="a3-rules__name">
                <b title={route.value}>{route.value}</b>
                <span className="a3-meta">{kindOf(route)}</span>
              </span>
              <Seg
                label={t('origami.routes.viaFor', { name: route.value })}
                value={route.via as RouteVia}
                onChange={(next) =>
                  void save(
                    (saved) => changeRoute(saved, route, next),
                    programOf(route),
                    next,
                  )
                }
                options={[
                  ['vpn', t('origami.routes.vpn')],
                  ['direct', t('origami.routes.direct')],
                ]}
              />
              <button
                type="button"
                className="a3-iconbtn"
                title={t('origami.routes.remove')}
                aria-label={t('origami.routes.removeFor', {
                  name: route.value,
                })}
                disabled={saving}
                onClick={() =>
                  void save(
                    (saved) => removeRoute(saved, route),
                    programOf(route),
                  )
                }
              >
                <Ic name="x" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {hasApps && mode === 'proxy' && (
        <div className="a3-hintband" role="status">
          <Gl name="bang" />
          <span>{t('origami.routes.proxyMode')}</span>
        </div>
      )}

      <div className="a3-form-row">
        <span className="a3-form-row__l" id="a3-rule-kind">
          {t('origami.routes.kind')}
        </span>
        <Seg
          id="a3-rule-kind"
          value={kind}
          onChange={setKind}
          options={[
            ['app', t('origami.routes.app')],
            ['site', t('origami.routes.site')],
          ]}
        />
      </div>
      <div className="a3-form-row">
        <label className="a3-input">
          <input
            value={value}
            aria-label={
              kind === 'app'
                ? t('origami.routes.app')
                : t('origami.routes.site')
            }
            placeholder={
              kind === 'app'
                ? t('origami.routes.appPlaceholder')
                : t('origami.routes.sitePlaceholder')
            }
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
              event.preventDefault()
              if (value.trim() && !saving) void add()
            }}
          />
          {kind === 'app' && (
            <button
              type="button"
              className="a3-btn a3-btn--quiet a3-rules__file"
              title={t('origami.routes.pickFile')}
              onClick={() => void pickFile()}
            >
              <Ic name="file" />
              {t('origami.routes.pickFileShort')}
            </button>
          )}
        </label>
        {recent.length > 0 && (
          <div className="a3-recent">
            {t('origami.routes.recent')}
            {recent.map((name) => (
              <button
                key={name}
                type="button"
                className="a3-chip"
                onClick={() => setValue(name)}
              >
                {name}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="a3-form-row">
        <span className="a3-form-row__l" id="a3-rule-via">
          {t('origami.routes.via')}
        </span>
        <Seg
          id="a3-rule-via"
          value={via}
          onChange={setVia}
          options={[
            ['vpn', t('origami.routes.vpn')],
            ['direct', t('origami.routes.direct')],
          ]}
        />
      </div>
      <button
        type="button"
        className="a3-btn a3-btn--primary a3-rules__add"
        disabled={!value.trim() || saving}
        onClick={() => void add()}
      >
        {t('origami.routes.add')}
      </button>
    </div>
  )
}
