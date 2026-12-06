export const APP_MODE_PICKER_HREF = '/?modo=escolher'

export function normalizeAppMode(value) {
  return value === 'cliente' || value === 'corre' ? value : ''
}

export function readAppModePreference(uid, storage) {
  if (!uid) return ''
  try {
    return normalizeAppMode((storage ?? globalThis.localStorage)?.getItem(`correAqui:preferredMode:v1:${uid}`))
  } catch {
    return ''
  }
}

export function rememberAppModePreference(uid, mode, storage) {
  if (!uid || !normalizeAppMode(mode)) return
  try {
    (storage ?? globalThis.localStorage)?.setItem(`correAqui:preferredMode:v1:${uid}`, mode)
  } catch {}
}
