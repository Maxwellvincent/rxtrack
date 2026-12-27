// Chrome can report a selected tab as hidden and suspend animation frames
// and timers. Start when the entry module runs. Never reload or remount on
// focus, resume or visibility changes, which could discard quiz state.
export function startWorkspace(mount, page = window) {
  if (page.rxStartup) page.rxStartup.mountRequestedAt = page.performance.now();
  return mount();
}
