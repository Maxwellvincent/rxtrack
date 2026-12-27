import {it, expect, vi} from 'vitest';
it('delivers only saved-session invalidations across windows without echoing or leaking answers', async () => {
  const channels = [];
  class Bus extends EventTarget {
    constructor() { super(); channels.push(this); }
    postMessage(data) {
      for (const bus of channels) if (bus !== this) {
        bus.onmessage({data});
        bus.dispatchEvent(new MessageEvent('message', {data}));
      }
    }
  }
  vi.stubGlobal('window', {BroadcastChannel: Bus});
  try {
    const first = await import('./examSessionChanges.js');
    vi.resetModules();
    const second = await import('./examSessionChanges.js');
    const a = vi.fn(), b = vi.fn(), probe = vi.fn(), unrelated = vi.fn();
    first.subscribeExamSessionChanges(a);
    second.subscribeExamSessionChanges(b);
    second.connectSyncCheck('other', unrelated);
    const receiver = second.connectSyncCheck('u', probe);
    const sender = first.connectSyncCheck('u', vi.fn());
    const id = crypto.randomUUID();
    sender.send(id);
    expect(probe).toHaveBeenCalledWith(id);
    expect(unrelated).not.toHaveBeenCalled();
    expect(b).not.toHaveBeenCalled();
    receiver.close();
    sender.send(id);
    expect(probe).toHaveBeenCalledTimes(1);
    first.notifyExamSessionChange({userId:'u', blockId:'b', answers:['private']});
    expect(b).toHaveBeenCalledWith({userId:'u', blockId:'b'});
    second.notifyExamSessionChange({userId:'u'});
    expect(a).toHaveBeenCalledTimes(2);
    expect(b).toHaveBeenCalledTimes(2);
  } finally { vi.unstubAllGlobals(); vi.resetModules(); }
});
