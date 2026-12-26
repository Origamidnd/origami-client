import { closeConnection, getConnections } from 'tauri-plugin-mihomo-api'
import { beforeEach, expect, it, vi } from 'vitest'

import type { IOrigamiRoute } from '@/services/bindings'
import { getVergeConfig } from '@/services/cmds'

import { withProgramChoice } from '../routes/linked'
import { changeRoute, removeRoute } from '../routes/routes'

import { changeProgram } from './change-program'

vi.mock('tauri-plugin-mihomo-api', () => ({
  closeConnection: vi.fn(async () => {}),
  delayProxyByName: vi.fn(),
  getConnections: vi.fn(),
  getProxies: vi.fn(async () => ({ proxies: {} })),
  selectNodeForGroup: vi.fn(),
  unfixedProxy: vi.fn(),
}))
vi.mock('@/services/cmds', () => ({ getVergeConfig: vi.fn() }))

let saved: IOrigamiRoute[] = []
const patch = async (value: Partial<IVergeConfig>) => {
  await new Promise((resolve) => setTimeout(resolve, 10))
  saved = value.origami_routes ?? []
}

const open = (id: string, process: string, folder: string) => ({
  id,
  chains: ['DIRECT'],
  rulePayload: 'other',
  metadata: { process, processPath: `${folder}\\${process}` },
})

beforeEach(() => {
  saved = []
  vi.mocked(closeConnection).mockClear()
  vi.mocked(getVergeConfig).mockImplementation(
    async () => ({ origami_routes: saved }) as never,
  )
  vi.mocked(getConnections).mockResolvedValue({
    connections: [
      open('a', 'game.exe', 'C:\\Games\\One'),
      open('b', 'Launcher.exe', 'C:\\Games\\Alpha'),
      open('c', 'Launcher.exe', 'C:\\Games\\Beta'),
    ],
  } as never)
})

const closed = () => vi.mocked(closeConnection).mock.calls.map(([id]) => id)

it('makes a rule work for a program that is already open', async () => {
  await changeProgram(
    patch,
    (routes) => withProgramChoice(routes, 'game.exe', null, 'direct'),
    { name: 'game.exe' },
    'direct',
  )
  expect(saved.map(({ value }) => value)).toEqual(['game.exe'])
  await vi.waitFor(() => expect(closed()).toEqual(['a']))
})

it('touches only the program whose folder the rule names', async () => {
  const alpha: IOrigamiRoute = {
    kind: 'app',
    value: 'Launcher.exe',
    via: 'direct',
    folder: 'C:\\Games\\Alpha',
  }
  const beta = { ...alpha, folder: 'C:\\Games\\Beta' }
  saved = [alpha, beta]
  await changeProgram(
    patch,
    (routes) => changeRoute(routes, alpha, 'vpn'),
    { name: 'Launcher.exe' },
    'vpn',
  )
  await vi.waitFor(() => expect(closed()).toEqual(['b']))
})

it('does both of two quick choices', async () => {
  const choose = (name: string) =>
    changeProgram(
      patch,
      (routes) => withProgramChoice(routes, name, null, 'direct'),
      { name },
      'direct',
    )
  await Promise.all([choose('one.exe'), choose('two.exe')])
  expect(saved.map(({ value }) => value)).toEqual(['one.exe', 'two.exe'])
})

it('leaves connections alone when nothing changed', async () => {
  await changeProgram(patch, () => null, { name: 'game.exe' }, 'direct')
  expect(removeRoute(saved, { kind: 'app', value: 'game.exe' })).toEqual([])
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(closed()).toEqual([])
})
