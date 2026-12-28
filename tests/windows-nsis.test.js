import { describe, expect, test } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { registeredNsisDirectory } = require('../electron/update/windowsNsis')

const directory = 'D:\\Tools\\Atlas Fork'
const executable = directory + '\\Atlas.exe'
const uninstaller = directory + '\\Uninstall Atlas.exe'

function registration({
  machineDir = directory,
  machineCommand = '"' + uninstaller + '" /allusers',
  userDir,
  userCommand,
  files = [uninstaller],
} = {}) {
  return {
    read(hive, _key, name) {
      if (hive === 'HKLM') return name === 'InstallLocation' ? machineDir : machineCommand
      return name === 'InstallLocation' ? userDir : userCommand
    },
    exists: (file) => files.includes(file),
  }
}

describe('the Windows Fork update target', () => {
  test('accepts the registered all-users copy with an explicit destination', () => {
    expect(registeredNsisDirectory(executable, registration({ machineDir: directory.toLowerCase() })))
      .toBe(directory.toLowerCase())
  })

  test.each([
    ['a different machine registration', { machineDir: 'C:\\Games\\Atlas' }],
    ['an absent machine registration', { machineDir: null }],
    ['a mismatched uninstaller', { machineCommand: '"C:\\Games\\Atlas\\Uninstall Atlas.exe" /allusers' }],
    ['an unregistered uninstaller', { machineCommand: null }],
    ['a second user installation', { userDir: 'C:\\Games\\Atlas' }],
    ['a stale per-user uninstall command', { userCommand: '"C:\\Games\\Atlas\\Uninstall Atlas.exe" /currentuser' }],
    ['a copied portable install', { files: [uninstaller, directory + '\\portable.txt'] }],
    ['a missing uninstaller file', { files: [] }],
  ])('requires the ZIP for %s', (_description, options) => {
    expect(registeredNsisDirectory(executable, registration(options))).toBeNull()
  })
})
