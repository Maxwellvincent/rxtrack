import {expect, it, vi} from 'vitest';
import {startWorkspace} from './startWorkspace.js';

it.each([true, false])('requests one mount without timers or frames (hidden=%s)', hidden => {
  const doc = Object.assign(new EventTarget(), {hidden});
  const page = Object.assign(new EventTarget(), {
    document: doc,
    performance: {now: () => 125},
    rxStartup: {visibleAt: hidden ? null : 0},
  });
  const mount = vi.fn(() => 'workspace');
  expect(startWorkspace(mount, page)).toBe('workspace');
  expect(mount).toHaveBeenCalledTimes(1);
  expect(page.rxStartup).toEqual({visibleAt: hidden ? null : 0, mountRequestedAt: 125});
  doc.hidden = false;
  doc.dispatchEvent(new Event('visibilitychange'));
  doc.dispatchEvent(new Event('resume'));
  page.dispatchEvent(new Event('focus'));
  page.dispatchEvent(new Event('pageshow'));
  expect(mount).toHaveBeenCalledTimes(1);
});

it('boots without diagnostics on an older cached document', () => {
  const mount = vi.fn();
  startWorkspace(mount, {});
  expect(mount).toHaveBeenCalledOnce();
});
