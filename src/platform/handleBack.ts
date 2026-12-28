import { store } from '../state/store'
import { controller } from '../engine/controller'

/**
 * Hardware Back behavior shared by the Android shell:
 * close transient panels, leave page AR/XR, or return from the stage to the
 * landing page first; return false to let the native activity finish.
 */
export function handleAndroidBack(): boolean {
  if (store.ui.helpOpen) {
    store.ui.helpOpen = false
    return true
  }
  if (store.ui.settingsOpen) {
    store.ui.settingsOpen = false
    return true
  }
  if (store.ui.authorsOpen) {
    store.ui.authorsOpen = false
    return true
  }
  if (store.ui.activityOpen) {
    store.ui.activityOpen = false
    return true
  }
  if (store.ui.arActive) {
    controller.stopAr()
    return true
  }
  if (store.ui.xrActive) {
    if (store.ui.xrMode === 'ar') controller.toggleXrAr()
    else controller.toggleVr()
    return true
  }
  if (store.ui.fallbackVrActive) {
    controller.exitFallbackVr()
    return true
  }
  if (store.view === 'stage') {
    controller.backToLanding()
    return true
  }
  return false
}
