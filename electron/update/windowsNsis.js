'use strict'

const fs = require('node:fs')
const path = require('node:path').win32
const { execFileSync } = require('node:child_process')

// electron-builder UUID v5 for com.towerwatchman.atlas. Preserve the existing
// install identity so older all-users installations can take the bridge build.
const INSTALL_KEY = 'Software\\f959af4d-0d11-55fc-bf4d-c3e3a1b4f967'
const UNINSTALL_KEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\f959af4d-0d11-55fc-bf4d-c3e3a1b4f967'

function readRegistry(hive, key, name) {
  try {
    const output = execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'),
      ['query', hive + '\\' + key, '/v', name, '/reg:64'],
      { encoding: 'utf8', windowsHide: true, timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] })
    return output.match(/^\s+\S+\s+REG_SZ\s+(.+)$/m)?.[1].trim()
  } catch {
    return undefined
  }
}

// Require positive evidence that both registry paths belong to this copy.
// Setup repeats these checks in its own elevated registry context.
function registeredNsisDirectory(executable, { read = readRegistry, exists = fs.existsSync } = {}) {
  const directory = path.dirname(executable)
  const uninstaller = path.join(directory, 'Uninstall Atlas.exe')
  if (exists(path.join(directory, 'portable.txt')) || !exists(uninstaller)) return null
  const registered = read('HKLM', INSTALL_KEY, 'InstallLocation')
  const command = read('HKLM', UNINSTALL_KEY, 'UninstallString')
  if (registered?.toLowerCase() !== directory.toLowerCase() ||
      command?.toLowerCase() !== ('"' + uninstaller + '" /allusers').toLowerCase() ||
      read('HKCU', INSTALL_KEY, 'InstallLocation') || read('HKCU', UNINSTALL_KEY, 'UninstallString')) return null
  return registered
}

module.exports = { registeredNsisDirectory }
