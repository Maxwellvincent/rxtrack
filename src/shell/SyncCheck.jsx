import {useEffect, useState} from 'react';
import {connectSyncCheck} from '../examSessionChanges.js';
import {replyToCheck, runSyncCheck} from './syncCheck.js';

export function SyncCheck({userId, blockId}) {
  const [bus, setBus] = useState(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState([]);
  useEffect(() => {
    let active = true;
    try {
      const connection = connectSyncCheck(userId, async id => {
        try {
          const replied = await replyToCheck(userId, id);
          if (active && replied) setStatus('Received the other window’s check and saved a reply.');
        } catch { if (active) setStatus('Could not reply. Check your connection.'); }
      });
      setBus(connection);
      return () => { active = false; connection.close(); };
    } catch { setStatus('This browser cannot connect the two windows.'); }
  }, [userId]);

  async function check() {
    setBusy(true);
    setStatus('Waiting for the other window…');
    try {
      await runSyncCheck(userId, bus.send);
      setStatus('Round trip confirmed. Temporary record removed.');
    } catch (error) {
      setStatus(error.message === 'Cleanup unconfirmed' ? 'Could not verify removal of the diagnostic record.' :
        'No confirmed reply. Check both windows are online and have this panel open.');
    } finally { setBusy(false); }
  }

  async function compare(archive) {
    setBusy(true);
    setRows([]);
    setStatus('Reading saved records…');
    try {
      const {snapshotRows, archiveRows} = await import('./syncSnapshot.js');
      setRows(archive ? await archiveRows(userId) : await snapshotRows(userId, blockId));
      setStatus('Compare the counts and codes in both windows for the same block.');
    } catch { setStatus('Could not load all records. Check your connection and try again.'); }
    finally { setBusy(false); }
  }

  return <div className="mt-3 text-sm">
    <p>Open this panel in both windows on the same account. The check sends a temporary Firestore record and removes it after the test. Keep both windows open.</p>
    <div className="my-3 flex flex-wrap gap-2">
      <button className="rounded border border-border px-3 py-2" disabled={!bus || busy} onClick={check}>Check round trip</button>
      <button className="rounded border border-border px-3 py-2" disabled={!blockId || busy} onClick={() => compare(false)}>Compare saved records</button>
      <button className="rounded border border-border px-3 py-2" disabled={busy} onClick={() => compare(true)}>Compare sessions across all blocks</button>
    </div>
    <p role="status">{status}</p>
    {rows.map(([label, count, code]) => <p key={label}>{label} · {count} · <code>{code}</code></p>)}
  </div>;
}
