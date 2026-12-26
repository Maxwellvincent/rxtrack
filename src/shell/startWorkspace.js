// A restored background tab may have no paint surface yet. Keep the static
// startup message until activation, then yield one frame before hydration.
// Never remount a running workspace or reset an in-progress quiz on tab switch.
export function startWorkspace(mount, page = window) {
  const doc = page.document;
  if (!doc.hidden) return mount();
  let started = false;
  function start() {
    if (started) return;
    started = true;
    doc.removeEventListener('visibilitychange', activate);
    page.removeEventListener('pageshow', activate);
    page.removeEventListener('focus', activate);
    page.clearTimeout(fallback);
    mount();
  }
  function activate() {
    if (!doc.hidden) page.requestAnimationFrame(() => page.setTimeout(start, 0));
  }
  // Some embedded browsers never report a visibility transition.
  const fallback = page.setTimeout(start, 2500);
  doc.addEventListener('visibilitychange', activate);
  page.addEventListener('pageshow', activate);
  page.addEventListener('focus', activate);
}
