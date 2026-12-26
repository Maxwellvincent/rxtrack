import {expect, it, vi} from 'vitest';
import {startWorkspace} from './startWorkspace.js';

it('boots visible pages immediately', () => {
  const mount = vi.fn();
  startWorkspace(mount,{document:{hidden:false}});
  expect(mount).toHaveBeenCalledTimes(1);
});
it.each([true,false])('boots a hidden tab once even if activation events are missing (%s)', activate => {
  vi.useFakeTimers();
  try {
    const mount=vi.fn();
    const doc=Object.assign(new EventTarget(), {hidden:true});
    const page=Object.assign(new EventTarget(), {document:doc,setTimeout,clearTimeout,requestAnimationFrame:fn=>setTimeout(fn,16)});
    startWorkspace(mount,page);
    expect(mount).not.toHaveBeenCalled();
    if(activate) {
      doc.hidden=false;
      doc.dispatchEvent(new Event('visibilitychange'));
      page.dispatchEvent(new Event('focus'));
      vi.advanceTimersByTime(20);
      expect(mount).toHaveBeenCalledTimes(1);
    }
    vi.advanceTimersByTime(3000);
    page.dispatchEvent(new Event('pageshow'));
    vi.runAllTimers();
    expect(mount).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});
