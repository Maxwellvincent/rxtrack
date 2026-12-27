// Only invalidate reads. Private answers and session documents never cross
// this channel, and a received notification must never be rebroadcast.
const listeners = new Set();
let channel;

function dispatch(change) {
  for (const listener of listeners) {
    try { listener(change); } catch { /* A refresh cannot fail a completed save. */ }
  }
}

function sessionChannel() {
  if (!channel && typeof window !== 'undefined' && window.BroadcastChannel) {
    try {
      channel = new window.BroadcastChannel('rxtrack-session-publication-v1');
      channel.onmessage = ({data}) => {
        if (data?.type === 'saved' && typeof data.userId === 'string' && data.userId) {
          dispatch({userId: data.userId, blockId: data.blockId});
        }
      };
    } catch { /* Keep local notifications and focus refresh when unavailable. */ }
  }
  return channel;
}

export function subscribeExamSessionChanges(listener) {
  sessionChannel();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function sessionPublicationChanged(current, next) {
  return !!next && (next.progressSavedAt !== current?.progressSavedAt ||
    (next.status !== current?.status && ['submitted', 'abandoned'].includes(next.status)));
}

export function notifyExamSessionChange(change) {
  dispatch(change);
  if (!change?.userId) return;
  try {
    sessionChannel()?.postMessage({type: 'saved', userId: change.userId, blockId: change.blockId});
  } catch { /* Optional across windows. */ }
}

// Diagnostics exercise the same transport with a separate message type.
// A probe can never trigger an exam refresh or edit a session.
export function connectSyncCheck(userId, receive) {
  const bus = sessionChannel();
  if (!bus || !userId) throw new Error('Cross-window messages unavailable');
  const handle = ({data}) => {
    if (data?.type === 'check' && data.userId === userId && /^[a-f0-9-]{36}$/.test(data.id)) receive(data.id);
  };
  bus.addEventListener('message', handle);
  return {
    send: id => bus.postMessage({type: 'check', userId, id}),
    close: () => bus.removeEventListener('message', handle),
  };
}
