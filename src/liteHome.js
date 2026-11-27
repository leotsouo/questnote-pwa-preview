/**
 * Lite home switch. Opt-in, preview and source builds only. The flag is a per-device UI preference
 * in localStorage only (not part of the save or the backup). No DOM access at import time.
 */
import { RELEASE_PROFILE } from './releaseProfile.js';

export const LITE_HOME_KEY = 'questnote-lite-home';

/** True unless the release profile is 'production' or 'ios'. A source checkout (null profile) is available. */
export function isLiteHomeAvailable(profile = RELEASE_PROFILE?.profile) {
  return profile !== 'production' && profile !== 'ios';
}

/** @returns {boolean} whether the stored flag is on; false when storage is missing or throws. */
export function readLiteHomeFlag(storage = globalThis.localStorage) {
  try { return storage.getItem(LITE_HOME_KEY) === '1'; } catch { return false; }
}

/** Stores '1' when on; removes the key when off. Storage failures are ignored (the switch just does not stick). */
export function writeLiteHomeFlag(on, storage = globalThis.localStorage) {
  try {
    if (on) storage.setItem(LITE_HOME_KEY, '1');
    else storage.removeItem(LITE_HOME_KEY);
  } catch { /* private mode: the switch just does not persist */ }
}

/** Pure: the view supplies senior-mode and guided-onboarding state. */
export function shouldUseLiteHome({ available, flag, senior, guided }) {
  return Boolean(available && flag && !senior && !guided);
}
