// Agent-side only. The owner approves the destination before this runs.
// stdout is a first-login verifier for the deployment, never the password.
import { createHash, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { lstat, open, realpath, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'

function windows(script, extra = {}) {
  const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return execFileSync(
    shell,
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.Encoding]::UTF8;" + script,
    ],
    {
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, ...extra },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  ).trim()
}
function desktop() {
  return process.platform === 'win32'
    ? windows("[Environment]::GetFolderPath('DesktopDirectory')")
    : join(homedir(), 'Desktop')
}
export async function saveFirstAccess(address, owner, folder) {
  const url = new URL(address)
  const email = owner.trim().toLowerCase()
  if (
    url.href !== url.origin + '/' ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  )
    throw Error('Invalid CRM address')
  if (email.length > 320 || !/^[^\s@\x00-\x1f]+@[^\s@\x00-\x1f]+\.[^\s@\x00-\x1f]+$/.test(email))
    throw Error('Invalid owner email')
  if (!folder || !isAbsolute(folder) || !(await lstat(folder)).isDirectory()) throw Error('Choose a folder')
  const dir = await realpath(folder)
  if (process.platform === 'win32' && dir.startsWith('\\\\')) throw Error('Network folder')
  const password = randomBytes(32).toString('base64url')
  const hash = createHash('sha256')
    .update(JSON.stringify(['owner-v2', url.origin, email, password]))
    .digest('hex')
  const filename = 'Execution CRM - first sign-in ' + randomBytes(4).toString('hex') + '.txt'
  const path = join(dir, filename)
  const handle = await open(path, 'wx', 0o600)
  try {
    if (process.platform === 'win32') {
      windows(
        '$id=[Security.Principal.WindowsIdentity]::GetCurrent().User;' +
          '$acl=Get-Acl -LiteralPath $env:CRM_ACCESS_PATH;' +
          '$acl.SetAccessRuleProtection($true,$false);' +
          '$rule=[Security.AccessControl.FileSystemAccessRule]::new($id,"FullControl","Allow");' +
          '$acl.SetAccessRule($rule);Set-Acl -LiteralPath $env:CRM_ACCESS_PATH -AclObject $acl;' +
          'if(!(Get-Acl -LiteralPath $env:CRM_ACCESS_PATH).AreAccessRulesProtected){throw "permissions"}',
        { CRM_ACCESS_PATH: path },
      )
    }
    await handle.writeFile(
      [
        'Execution Managment | First sign-in',
        'Open this address in your browser',
        url.origin + '/#first',
        '',
        'Work email',
        email,
        '',
        'Password',
        password,
        '',
        'This password stays valid until you change it. To change it, open your profile and select Change password.',
        'Anyone with this file can sign in. We recommend saving the password in your password manager, then deleting this file.',
        'Never share the file or paste it into a chat.',
      ].join('\r\n') + '\r\n',
    )
  } catch (error) {
    await handle.close()
    await unlink(path).catch(() => {})
    throw error
  }
  await handle.close()
  return { filename, verifier: 'owner-v2.' + hash }
}
if (
  process.argv[1] &&
  pathToFileURL(await realpath(process.argv[1]).catch(() => process.argv[1])).href === import.meta.url
) {
  const [address, owner, consent, folder, ...extra] = process.argv.slice(2)
  try {
    if (
      extra.length ||
      !((consent === '--save-to-desktop' && !folder) || (consent === '--save-to-folder' && folder))
    )
      throw Error()
    const result = await saveFirstAccess(address, owner, folder ?? desktop())
    console.error('Created ' + result.filename + '. The owner can sign in with the saved password.')
    console.log(result.verifier)
  } catch {
    console.error(
      'Could not create a private first sign-in file. Check the address, owner email and approved local folder. Use --save-to-desktop or --save-to-folder <absolute directory> only with permission.',
    )
    process.exitCode = 1
  }
}
