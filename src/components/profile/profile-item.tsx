import { useSortable } from '@dnd-kit/react/sortable'
import {
  CheckBoxOutlineBlankRounded,
  CheckBoxRounded,
  DragIndicatorRounded,
} from '@mui/icons-material'
import {
  Box,
  CircularProgress,
  IconButton,
  Menu,
  MenuItem,
  Typography,
} from '@mui/material'
import { useLockFn } from 'ahooks'
import dayjs from 'dayjs'
import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useReducer,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'

import { BaseDialog } from '@/components/base'
import { EditorViewer } from '@/components/profile/editor-viewer'
import { GroupsEditorViewer } from '@/components/profile/groups-editor-viewer'
import { RulesEditorViewer } from '@/components/profile/rules-editor-viewer'
import { useEditorDocument } from '@/hooks/use-editor-document'
import { useExpertMode } from '@/origami/expert-mode'
import { formatBytes } from '@/origami/format-bytes'
import { showSubscriptionError } from '@/origami/subscription/show-error'
import { Gl, Ic } from '@/origami/ui/icons'
import {
  getNextUpdateTime,
  readProfileFile,
  saveProfileFile,
  updateProfile,
  viewProfile,
} from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'
import {
  useProfileLoadingCache,
  useSetProfileLoading,
} from '@/store/app-store-context'
import type { TranslationKey } from '@/types/generated/i18n-keys'
import { debugLog } from '@/utils/debug'
import { isValidUrl } from '@/utils/network'
import { openExternalUrl } from '@/utils/open-external-url'

import { EnhanceHint } from './enhance-hint'
import { ProxiesEditorViewer } from './proxies-editor-viewer'
import { QrViewer } from './qr-viewer'

type ContextMenuItem = {
  label: string
  handler: () => void
  disabled: boolean
}

const menuLabels: Record<string, TranslationKey> = {
  home: 'profiles.components.menu.home',
  select: 'profiles.components.menu.select',
  shareQrCode: 'profiles.components.menu.shareQrCode',
  editInfo: 'profiles.components.menu.editInfo',
  editFile: 'profiles.components.menu.editFile',
  editRules: 'profiles.components.menu.editRules',
  editProxies: 'profiles.components.menu.editProxies',
  editGroups: 'profiles.components.menu.editGroups',
  extendConfig: 'profiles.components.menu.extendConfig',
  extendScript: 'profiles.components.menu.extendScript',
  openFile: 'profiles.components.menu.openFile',
  update: 'profiles.components.menu.update',
  updateViaProxy: 'profiles.components.menu.updateViaProxy',
  delete: 'shared.actions.delete',
} as const

const EMPTY_CONTEXT_MENU: ContextMenuItem[] = []

// OrigamiVPN: see shownMenuItems.
const SIMPLE_MENU: string[] = [menuLabels.updateViaProxy, menuLabels.delete]

export interface ProfileItemProps {
  id: string
  index: number
  selected: boolean
  activating: boolean
  itemData: IProfileItem
  mutateProfiles: () => Promise<void>
  onSelect: (uid: string, force: boolean) => void
  onEdit: (item: IProfileItem) => void
  onSave?: (uid: string, prev?: string, curr?: string) => void
  onDelete: (uid: string) => void
  batchMode?: boolean
  isSelected?: boolean
  onSelectionChange?: (uid: string) => void
  timerUpdateRevision: number
  completedUpdateRevision: number
  /** OrigamiVPN: the form of the subscription in use, under its title line. */
  details?: ReactNode
}

const ProfileItemBase = (props: ProfileItemProps) => {
  const {
    id,
    index,
    selected,
    activating,
    itemData,
    mutateProfiles,
    onSelect,
    onEdit,
    onSave,
    onDelete,
    batchMode,
    isSelected,
    onSelectionChange,
    timerUpdateRevision,
    completedUpdateRevision,
    details,
  } = props
  const expertMode = useExpertMode()

  const [element, setElement] = useState<Element | null>(null)
  const handleRef = useRef<HTMLButtonElement | null>(null)
  useSortable({
    id,
    index,
    element,
    handle: handleRef,
  })

  const { t } = useTranslation()
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null)
  const [position, setPosition] = useState({ left: 0, top: 0 })
  const loadingCache = useProfileLoadingCache()
  const setProfileLoading = useSetProfileLoading()

  const [showNextUpdate, setShowNextUpdate] = useState(false)
  const [nextUpdateTime, setNextUpdateTime] = useState('')
  const refreshTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  )
  const setLoading = useCallback(
    (loading: boolean) => {
      setProfileLoading([itemData.uid!], loading)
    },
    [itemData.uid, setProfileLoading],
  )

  const { uid, name = 'Profile', extra, updated = 0, option } = itemData

  const fetchNextUpdateTimeCallback = useCallback(
    async (forceRefresh = false) => {
      if (
        itemData.option?.update_interval &&
        itemData.option.update_interval > 0
      ) {
        try {
          debugLog(`尝试获取配置 ${itemData.uid} 的下次更新时间`)

          if (forceRefresh) {
            debugLog(`强制刷新定时器任务`)
          }

          const nextUpdate = await getNextUpdateTime(itemData.uid!)
          debugLog(`获取到下次更新时间结果:`, nextUpdate)

          if (nextUpdate) {
            const nextUpdateDate = dayjs(nextUpdate * 1000)
            const now = dayjs()

            if (nextUpdateDate.isBefore(now)) {
              setNextUpdateTime(
                t('profiles.components.profileItem.status.lastUpdateFailed'),
              )
            } else {
              const diffMinutes = nextUpdateDate.diff(now, 'minute')

              if (diffMinutes < 60) {
                if (diffMinutes <= 0) {
                  setNextUpdateTime(
                    `${t('profiles.components.profileItem.status.nextUp')} <1m`,
                  )
                } else {
                  setNextUpdateTime(
                    `${t('profiles.components.profileItem.status.nextUp')} ${diffMinutes}m`,
                  )
                }
              } else {
                const hours = Math.floor(diffMinutes / 60)
                const mins = diffMinutes % 60
                setNextUpdateTime(
                  `${t('profiles.components.profileItem.status.nextUp')} ${hours}h ${mins}m`,
                )
              }
            }
          } else {
            debugLog(`返回的下次更新时间为空`)
            setNextUpdateTime(
              t('profiles.components.profileItem.status.noSchedule'),
            )
          }
        } catch (err) {
          console.error(`获取下次更新时间出错:`, err)
          setNextUpdateTime(t('profiles.components.profileItem.status.unknown'))
        }
      } else {
        debugLog(`该配置未设置更新间隔或间隔为0`)
        setNextUpdateTime(
          t('profiles.components.profileItem.status.autoUpdateDisabled'),
        )
      }
    },
    [itemData.option?.update_interval, itemData.uid, t],
  )
  const fetchNextUpdateTime = useLockFn(fetchNextUpdateTimeCallback)

  const toggleUpdateTimeDisplay = (e: React.MouseEvent) => {
    e.stopPropagation()

    if (!showNextUpdate) {
      fetchNextUpdateTime()
    }

    setShowNextUpdate(!showNextUpdate)
  }

  useEffect(() => {
    if (showNextUpdate) {
      fetchNextUpdateTime()
    }
  }, [
    fetchNextUpdateTime,
    showNextUpdate,
    itemData.option?.update_interval,
    updated,
  ])

  const isNextUpdateShown = useEffectEvent(() => showNextUpdate)

  useEffect(() => {
    if (timerUpdateRevision === 0 || !isNextUpdateShown()) return

    if (refreshTimeoutRef.current !== undefined) {
      clearTimeout(refreshTimeoutRef.current)
    }
    refreshTimeoutRef.current = window.setTimeout(() => {
      fetchNextUpdateTime(true)
    }, 1000)

    return () => {
      if (refreshTimeoutRef.current !== undefined) {
        clearTimeout(refreshTimeoutRef.current)
      }
    }
  }, [fetchNextUpdateTime, timerUpdateRevision])

  useEffect(() => {
    if (completedUpdateRevision === 0 || !isNextUpdateShown()) return
    fetchNextUpdateTime()
  }, [completedUpdateRevision, fetchNextUpdateTime])

  const hasUrl = !!itemData.url
  const hasExtra = !!extra // only subscription url has extra info
  const hasHome = !!itemData.home // only subscription url has home page

  const { upload = 0, download = 0, total = 0 } = extra ?? {}
  const from = parseUrl(itemData.url!)
  const description = itemData.desc

  const loading = loadingCache.has(itemData.uid!)

  const [, forceRefresh] = useReducer((value: number) => value + 1, 0)
  useEffect(() => {
    if (!hasUrl) return

    let timer: ReturnType<typeof setTimeout> | undefined

    const handler = () => {
      const now = Date.now()
      const lastUpdate = updated! * 1000
      if (now - lastUpdate >= 24 * 36e5) return

      const wait = now - lastUpdate >= 36e5 ? 30e5 : 5e4

      timer = setTimeout(() => {
        forceRefresh()
        handler()
      }, wait)
    }

    handler()

    return () => {
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
    }
  }, [forceRefresh, hasUrl, updated])

  const [fileOpen, setFileOpen] = useState(false)
  const [rulesOpen, setRulesOpen] = useState(false)
  const [proxiesOpen, setProxiesOpen] = useState(false)
  const [groupsOpen, setGroupsOpen] = useState(false)
  const [mergeOpen, setMergeOpen] = useState(false)
  const [scriptOpen, setScriptOpen] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [qrOpen, setQrOpen] = useState(false)

  const loadProfileDocument = useCallback(() => readProfileFile(uid!), [uid])
  const loadMergeDocument = useCallback(
    () => readProfileFile(option?.merge ?? ''),
    [option?.merge],
  )
  const loadScriptDocument = useCallback(
    () => readProfileFile(option?.script ?? ''),
    [option?.script],
  )

  const profileDocument = useEditorDocument({
    open: fileOpen,
    load: loadProfileDocument,
  })
  const mergeDocument = useEditorDocument({
    open: mergeOpen,
    load: loadMergeDocument,
  })
  const scriptDocument = useEditorDocument({
    open: scriptOpen,
    load: loadScriptDocument,
  })

  const onOpenHome = () => {
    setAnchorEl(null)
    if (!itemData.home) return
    void openExternalUrl(itemData.home).catch(showNotice.error)
  }

  const onEditInfo = () => {
    setAnchorEl(null)
    onEdit(itemData)
  }

  const onShareQrCode = () => {
    setAnchorEl(null)
    setQrOpen(true)
  }

  const onEditFile = () => {
    setAnchorEl(null)
    setFileOpen(true)
  }

  const onEditRules = () => {
    setAnchorEl(null)
    setRulesOpen(true)
  }

  const onEditProxies = () => {
    setAnchorEl(null)
    setProxiesOpen(true)
  }

  const onEditGroups = () => {
    setAnchorEl(null)
    setGroupsOpen(true)
  }

  const onEditMerge = () => {
    setAnchorEl(null)
    setMergeOpen(true)
  }

  const onEditScript = () => {
    setAnchorEl(null)
    setScriptOpen(true)
  }

  const onForceSelect = () => {
    setAnchorEl(null)
    onSelect(id, true)
  }

  const onOpenFile = useLockFn(async () => {
    setAnchorEl(null)
    try {
      await mutate(() => viewProfile(itemData.uid!), {
        id: 'view-profile',
        errorNotice: false,
      })
    } catch (err) {
      showNotice.error(err)
    }
  })

  /// 0 不使用任何代理
  /// 1 使用订阅好的代理
  /// 2 至少使用一个代理，根据订阅，如果没订阅，默认使用系统代理
  const onUpdate = useLockFn(async (type: 0 | 1 | 2): Promise<void> => {
    setAnchorEl(null)
    setLoading(true)

    const option: Partial<IProfileOption> = {}
    if (type === 0) {
      option.with_proxy = false
      option.self_proxy = false
    } else if (type === 2) {
      if (itemData.option?.self_proxy) {
        option.with_proxy = false
        option.self_proxy = true
      } else {
        option.with_proxy = true
        option.self_proxy = false
      }
    }

    try {
      const payload = Object.keys(option).length > 0 ? option : undefined
      await mutate(() => updateProfile(itemData.uid!, payload), {
        id: `update-profile:${itemData.uid}`,
        errorNotice: false,
      })

      void mutateProfiles()
    } catch (err) {
      showSubscriptionError(err)
    } finally {
      setLoading(false)
    }
  })

  // The context menu is closed on almost every render; building its items
  // only while open keeps the idle path allocation-free.
  const menuItems: ContextMenuItem[] =
    anchorEl === null
      ? EMPTY_CONTEXT_MENU
      : hasUrl
        ? [
            ...(hasHome
              ? [
                  {
                    label: menuLabels.home,
                    handler: onOpenHome,
                    disabled: false,
                  } satisfies ContextMenuItem,
                ]
              : []),
            {
              label: menuLabels.select,
              handler: onForceSelect,
              disabled: false,
            },
            {
              label: menuLabels.shareQrCode,
              handler: onShareQrCode,
              disabled: false,
            },
            {
              label: menuLabels.editInfo,
              handler: onEditInfo,
              disabled: false,
            },
            {
              label: menuLabels.editFile,
              handler: onEditFile,
              disabled: false,
            },
            {
              label: menuLabels.editRules,
              handler: onEditRules,
              disabled: !option?.rules,
            },
            {
              label: menuLabels.editProxies,
              handler: onEditProxies,
              disabled: !option?.proxies,
            },
            {
              label: menuLabels.editGroups,
              handler: onEditGroups,
              disabled: !option?.groups,
            },
            {
              label: menuLabels.extendConfig,
              handler: onEditMerge,
              disabled: !option?.merge,
            },
            {
              label: menuLabels.extendScript,
              handler: onEditScript,
              disabled: !option?.script,
            },
            {
              label: menuLabels.openFile,
              handler: onOpenFile,
              disabled: false,
            },
            {
              label: menuLabels.update,
              handler: () => onUpdate(0),
              disabled: false,
            },
            {
              label: menuLabels.updateViaProxy,
              handler: () => onUpdate(2),
              disabled: false,
            },
            {
              label: menuLabels.delete,
              handler: () => {
                setAnchorEl(null)
                if (batchMode) {
                  if (onSelectionChange) {
                    onSelectionChange(id)
                  }
                } else {
                  setConfirmOpen(true)
                }
              },
              disabled: false,
            },
          ]
        : [
            {
              label: menuLabels.select,
              handler: onForceSelect,
              disabled: false,
            },
            {
              label: menuLabels.editInfo,
              handler: onEditInfo,
              disabled: false,
            },
            {
              label: menuLabels.editFile,
              handler: onEditFile,
              disabled: false,
            },
            {
              label: menuLabels.editRules,
              handler: onEditRules,
              disabled: !option?.rules,
            },
            {
              label: menuLabels.editProxies,
              handler: onEditProxies,
              disabled: !option?.proxies,
            },
            {
              label: menuLabels.editGroups,
              handler: onEditGroups,
              disabled: !option?.groups,
            },
            {
              label: menuLabels.extendConfig,
              handler: onEditMerge,
              disabled: !option?.merge,
            },
            {
              label: menuLabels.extendScript,
              handler: onEditScript,
              disabled: !option?.script,
            },
            {
              label: menuLabels.openFile,
              handler: onOpenFile,
              disabled: false,
            },
            {
              label: menuLabels.delete,
              handler: () => {
                setAnchorEl(null)
                if (batchMode) {
                  if (onSelectionChange) {
                    onSelectionChange(id)
                  }
                } else {
                  setConfirmOpen(true)
                }
              },
              disabled: false,
            },
          ]
  // OrigamiVPN: without expert mode the menu keeps only what the row and tiles do not show
  // (the row has its own refresh button).
  const shownMenuItems = expertMode
    ? menuItems
    : menuItems.filter((item) => SIMPLE_MENU.includes(item.label))

  const handleSaveProfileDocument = useLockFn(async () => {
    const currentValue = profileDocument.value
    const result = await mutate(() => saveProfileFile(uid!, currentValue), {
      id: `save-profile-file:${uid}`,
      errorNotice: false,
    })
    if (!(result.ok && result.value === true)) {
      await profileDocument.reload()
      return
    }
    onSave?.(id, profileDocument.savedValue, currentValue)
    profileDocument.markSaved(currentValue)
  })

  const handleSaveMergeDocument = useLockFn(async () => {
    const mergeUid = option?.merge ?? ''
    const currentValue = mergeDocument.value
    const result = await mutate(() => saveProfileFile(mergeUid, currentValue), {
      id: `save-profile-file:${mergeUid}`,
      errorNotice: false,
    })
    if (!(result.ok && result.value === true)) {
      await mergeDocument.reload()
      return
    }
    onSave?.(id, mergeDocument.savedValue, currentValue)
    mergeDocument.markSaved(currentValue)
  })

  const handleSaveScriptDocument = useLockFn(async () => {
    const scriptUid = option?.script ?? ''
    const currentValue = scriptDocument.value
    const result = await mutate(
      () => saveProfileFile(scriptUid, currentValue),
      {
        id: `save-profile-file:${scriptUid}`,
        errorNotice: false,
      },
    )
    if (!(result.ok && result.value === true)) {
      await scriptDocument.reload()
      return
    }
    onSave?.(id, scriptDocument.savedValue, currentValue)
    scriptDocument.markSaved(currentValue)
  })

  // OrigamiVPN (design A3): every subscription is one frame. The one in use carries its form
  // (`details`) under the title line; the others are one line with "Use".
  const openMenuAt = (
    event: React.MouseEvent<HTMLElement>,
    atPointer: boolean,
  ) => {
    if (atPointer) {
      setPosition({ top: event.clientY, left: event.clientX })
    } else {
      const rect = event.currentTarget.getBoundingClientRect()
      setPosition({ top: rect.bottom, left: rect.left })
    }
    setAnchorEl(event.currentTarget)
  }

  return (
    <Box
      ref={setElement}
      component="section"
      aria-label={name || undefined}
      aria-busy={activating || undefined}
      className={`a3-frame a3-subcard ${details ? 'a3-subrec' : 'a3-subrow'}`}
      sx={{ position: 'relative' }}
      onContextMenu={(event) => {
        openMenuAt(event, true)
        event.preventDefault()
      }}
    >
      {activating && (
        <Box
          sx={{
            position: 'absolute',
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            inset: 0,
            borderRadius: 'inherit',
            zIndex: 10,
            backdropFilter: 'blur(2px)',
            backgroundColor: 'rgba(0, 0, 0, 0.1)',
          }}
        >
          <CircularProgress
            color="inherit"
            size={20}
            sx={{
              animation: 'pulse 1.5s ease-in-out infinite',
            }}
          />
        </Box>
      )}
      <div className="a3-subtop">
        {batchMode && (
          <IconButton
            size="small"
            sx={{ padding: '2px' }}
            onClick={() => onSelectionChange?.(id)}
          >
            {isSelected ? (
              <CheckBoxRounded color="primary" />
            ) : (
              <CheckBoxOutlineBlankRounded />
            )}
          </IconButton>
        )}
        <button
          ref={handleRef}
          type="button"
          className="a3-subdrag"
          aria-label={t('origami.subscription.drag')}
          title={t('origami.subscription.drag')}
        >
          <DragIndicatorRounded fontSize="small" />
        </button>

        <h2 className="a3-subtop__name" title={name!}>
          {name}
        </h2>
        <span className="a3-muted a3-subtop__from">
          {(description || hasUrl) && (
            <span title={description || `${t('shared.labels.from')} ${from}`}>
              {description || from}
            </span>
          )}
          {!details && hasUrl && !!updated && (
            <>
              {' · '}
              <button
                type="button"
                className="a3-subtime"
                title={
                  showNextUpdate
                    ? t('profiles.components.profileItem.tooltips.showLast')
                    : `${t('shared.labels.updateTime')}: ${parseExpire(updated!)}\n${t('profiles.components.profileItem.tooltips.showNext')}`
                }
                onClick={toggleUpdateTimeDisplay}
              >
                {showNextUpdate
                  ? nextUpdateTime
                  : t('origami.home.subscription.updated', {
                      time: dayjs(updated! * 1000).fromNow(),
                    })}
              </button>
            </>
          )}
        </span>

        {!details && hasExtra && (
          <span className="a3-num a3-subrow__facts">
            {[
              extra?.expire
                ? t('origami.home.subscription.until', {
                    date: dayjs(extra.expire * 1000).format('DD.MM.YYYY'),
                  })
                : null,
              // OrigamiVPN: the units of the rest of the app ("ГБ", decimal comma in Russian).
              hasExtra
                ? total > 0
                  ? `${formatBytes(upload + download)} ${t('origami.subscription.limit', { total: formatBytes(total) })}`
                  : formatBytes(upload + download)
                : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        )}

        {selected ? (
          <span className="a3-badge a3-badge--ok a3-subtop__badge">
            <Gl name="check" />
            {t('origami.subscription.active')}
          </span>
        ) : (
          <button
            type="button"
            className="a3-btn a3-subtop__use"
            disabled={activating}
            onClick={() => onSelect(id, false)}
          >
            {t('origami.subscription.use')}
          </button>
        )}

        {/* The form of the one in use has its own refresh button. */}
        {hasUrl && !details && (
          <button
            type="button"
            className="a3-iconbtn"
            aria-label={t('origami.servers.refreshSub')}
            title={t('origami.servers.refreshSub')}
            disabled={loading}
            onClick={() => {
              if (activating || loading) return
              onUpdate(1)
            }}
          >
            <Ic name="refresh" className={loading ? 'a3-spin' : undefined} />
          </button>
        )}
        <button
          type="button"
          className="a3-iconbtn"
          aria-haspopup="menu"
          aria-label={t('origami.subscription.more')}
          title={t('origami.subscription.more')}
          onClick={(event) => openMenuAt(event, false)}
        >
          <Ic name="dots" />
        </button>
      </div>

      {details}

      <Menu
        open={!!anchorEl}
        anchorEl={anchorEl}
        onClose={() => setAnchorEl(null)}
        anchorPosition={position}
        anchorReference="anchorPosition"
        transitionDuration={225}
        slotProps={{ list: { sx: { py: 0.5 } } }}
        onContextMenu={(e) => {
          setAnchorEl(null)
          e.preventDefault()
        }}
      >
        {shownMenuItems.map((item) => (
          <MenuItem
            key={item.label}
            onClick={item.handler}
            disabled={item.disabled}
            sx={[
              {
                minWidth: 120,
              },
              (theme) => {
                return {
                  color:
                    item.label === menuLabels.delete
                      ? theme.palette.error.main
                      : undefined,
                }
              },
            ]}
            dense
          >
            {t(item.label)}
          </MenuItem>
        ))}
      </Menu>
      {fileOpen && (
        <EditorViewer
          open={true}
          value={profileDocument.value}
          language="yaml"
          path={`profile:${uid}.yaml`}
          loading={profileDocument.loading}
          dirty={profileDocument.dirty}
          onChange={profileDocument.setValue}
          onSave={handleSaveProfileDocument}
          onClose={() => setFileOpen(false)}
        />
      )}
      {rulesOpen && (
        <RulesEditorViewer
          groupsUid={option?.groups ?? ''}
          mergeUid={option?.merge ?? ''}
          profileUid={uid!}
          property={option?.rules ?? ''}
          open={true}
          onSave={(prev, curr) => onSave?.(id, prev, curr)}
          onClose={() => setRulesOpen(false)}
        />
      )}
      {proxiesOpen && (
        <ProxiesEditorViewer
          profileUid={uid!}
          property={option?.proxies ?? ''}
          open={true}
          onSave={(prev, curr) => onSave?.(id, prev, curr)}
          onClose={() => setProxiesOpen(false)}
        />
      )}
      {groupsOpen && (
        <GroupsEditorViewer
          mergeUid={option?.merge ?? ''}
          proxiesUid={option?.proxies ?? ''}
          profileUid={uid!}
          property={option?.groups ?? ''}
          open={true}
          onSave={(prev, curr) => onSave?.(id, prev, curr)}
          onClose={() => {
            setGroupsOpen(false)
          }}
        />
      )}
      {mergeOpen && (
        <EditorViewer
          open={true}
          title={t('profiles.components.menu.extendConfig')}
          description={<EnhanceHint stage="profileMerge" />}
          value={mergeDocument.value}
          language="yaml"
          path={`merge:${option?.merge ?? ''}.yaml`}
          loading={mergeDocument.loading}
          dirty={mergeDocument.dirty}
          onChange={mergeDocument.setValue}
          onSave={handleSaveMergeDocument}
          onClose={() => setMergeOpen(false)}
        />
      )}
      {scriptOpen && (
        <EditorViewer
          open={true}
          title={t('profiles.components.menu.extendScript')}
          description={<EnhanceHint stage="profileScript" />}
          value={scriptDocument.value}
          language="javascript"
          path={`script:${option?.script ?? ''}.js`}
          loading={scriptDocument.loading}
          dirty={scriptDocument.dirty}
          onChange={scriptDocument.setValue}
          onSave={handleSaveScriptDocument}
          onClose={() => setScriptOpen(false)}
        />
      )}

      <BaseDialog
        title={t('profiles.modals.confirmDelete.title')}
        open={confirmOpen}
        okBtn={t('shared.actions.confirm')}
        cancelBtn={t('shared.actions.cancel')}
        contentSx={{ width: { xs: 320, sm: 420 }, userSelect: 'text' }}
        onCancel={() => setConfirmOpen(false)}
        onClose={() => setConfirmOpen(false)}
        onOk={() => {
          onDelete(id)
          setConfirmOpen(false)
        }}
      >
        <Typography variant="body2" sx={{ wordBreak: 'break-word' }}>
          {t('profiles.modals.confirmDelete.message')}
        </Typography>
      </BaseDialog>
      {qrOpen && itemData.url && (
        <QrViewer
          open={true}
          value={`${itemData.url}${itemData.url.includes('?') ? '&' : '?'}name=${encodeURIComponent(name!)}`}
          onClose={() => setQrOpen(false)}
        />
      )}
    </Box>
  )
}

export const ProfileItem = memo(ProfileItemBase)

function parseUrl(url?: string) {
  if (!url) return ''
  return isValidUrl(url) ? new URL(url).host : 'local file'
}

function parseExpire(expire?: number) {
  if (!expire) return '-'
  return dayjs(expire * 1000).format('YYYY-MM-DD')
}
