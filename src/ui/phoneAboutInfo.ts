import catalog from '../../modules/kivio-agent/android/src/main/resources/kivio-efforts.json'

export const mobileProject = 'https://github.com/kivio-app/kivio-mobile'
export const mobileReleases = mobileProject + '/releases'
export const mobileLicense = mobileProject + '/blob/main/LICENSE'
export const modelLibrary = 'https://github.com/kivio-app/kivio-models'

export type UpdateCommand = 'check' | 'pick' | 'download' | 'install' | 'settings'
export type PhoneUpdate = {
  status: string
  ticket?: string
  version?: string
  build?: string
  size?: number
  sha256?: string
}

// No filenames, paths, links or installation instructions come from release notes.
// An offer may not have a versionCode yet. A verified APK must have one.
export function readPhoneUpdate(raw: string): PhoneUpdate {
  try {
    const { status, ticket, version, build, size, sha256 } = JSON.parse(raw)
    if (typeof status !== 'string') return { status: 'unavailable' }
    if (!['offer', 'ready', 'settings', 'permission', 'launched'].includes(status)) return { status }
    if (typeof ticket !== 'string' || !/^[0-9a-f-]{36}$/.test(ticket) ||
        typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) ||
        !Number.isSafeInteger(size) || size <= 0 ||
        (build !== undefined || status !== 'offer') && (typeof build !== 'string' || !/^[1-9]\d{0,18}$/.test(build)))
      return { status: 'invalid' }
    const label = typeof version === 'string' && /^[0-9][\w.+-]{0,63}$/.test(version) ? version : undefined
    return { status, ticket, version: label, build, size, sha256 }
  } catch {
    return { status: 'unavailable' }
  }
}

export function updateActions(result?: PhoneUpdate): UpdateCommand[] {
  if (!result?.ticket) return []
  if (result.status === 'offer') return ['download']
  if (result.status === 'permission') return ['settings', 'install']
  if (['ready', 'settings', 'launched'].includes(result.status)) return ['install']
  return []
}

// PhoneHost obtains both values from PackageManager for the installed APK.
// Keep the long version code as text, independent of JS number precision.
export function installedBuild(label?: string) {
  const match = label?.trim().match(/^(\d+(?:\.\d+){1,3}(?:[-+][a-z0-9.+_-]+)?)?\s*·\s*([1-9]\d{0,18})$/i)
  return match ? { version: match[1], build: match[2] } : undefined
}

// This snapshot only describes reasoning levels. It does not list the
// models installed on the device or the live catalog of any provider.
export function bundledEfforts() {
  const ids = new Set(catalog.groups.flatMap(group => group.models))
  return { version: catalog.version, models: ids.size }
}
