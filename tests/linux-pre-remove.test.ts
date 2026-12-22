import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { expect, it } from 'vitest'

const UNINSTALLER = '/usr/bin/clash-verge-service-uninstall'
const script = readFileSync('src-tauri/packages/linux/pre-remove.sh', 'utf8')

/** Runs a copy with a stand-in for the uninstaller: the real one would remove the service here. */
const removesService = (...args: string[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pre-remove-'))
  const mark = path.join(dir, 'removed')
  const stub = path.join(dir, 'uninstall')
  writeFileSync(stub, `#!/bin/sh\ntouch "${mark}"\n`)
  chmodSync(stub, 0o755)
  const copy = path.join(dir, 'pre-remove.sh')
  const text = script.replaceAll(UNINSTALLER, stub)
  if (text.includes('/usr/bin/')) throw new Error('would touch the system')
  writeFileSync(copy, text)
  execFileSync('bash', [copy, ...args])
  return existsSync(mark)
}

it.skipIf(process.platform === 'win32')(
  'keeps the service through a package upgrade and removes it with the package',
  () => {
    // rpm says how many copies of the package stay, deb names the action.
    expect(removesService('1')).toBe(false)
    expect(removesService('upgrade', '1.0.6')).toBe(false)
    expect(removesService('0')).toBe(true)
    expect(removesService('remove')).toBe(true)
  },
)
