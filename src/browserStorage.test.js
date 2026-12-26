import { it, expect, vi } from 'vitest';
import { readPreference, writePreference, storageReport, releaseConfirmedCloudCopy } from './browserStorage.js';
it('keeps a preference usable for this session when browser writes fail', () => {
  vi.stubGlobal('localStorage', {getItem:()=>null,setItem:()=>{throw new Error('QuotaExceededError')}});
  expect(writePreference('day-test','review')).toBe(false);
  expect(readPreference('day-test')).toBe('review');
  vi.unstubAllGlobals();
});
it('removes only byte-identical confirmed copies and preserves divergent or missing data', () => {
  const data = new Map([['same',JSON.stringify({a:1})],['different',JSON.stringify({a:2})]]);
  const storage={getItem:k=>data.get(k)??null,removeItem:k=>data.delete(k)};
  expect(releaseConfirmedCloudCopy('same',{a:1},storage)).toBe(true);
  expect(releaseConfirmedCloudCopy('different',{a:1},storage)).toBe(false);
  expect(releaseConfirmedCloudCopy('missing',{a:1},storage)).toBe(false);
  expect(data.has('different')).toBe(true);
});
it('reports largest RxTrack records without reading out their contents or account IDs', () => {
  const entries=[['rxt:private-user:rxt-question-banks','long value'],['rxt-mode','x'],['other','bigger unrelated data']];
  const storage={length:entries.length,key:i=>entries[i][0],getItem:k=>entries.find(e=>e[0]===k)?.[1]};
  const report=storageReport(storage);
  expect(report.entries).toHaveLength(2);
  expect(report.entries[0].key).toBe('rxt-question-banks');
  expect(JSON.stringify(report)).not.toContain('private-user');
  expect(JSON.stringify(report)).not.toContain('long value');
});
it('accepts reordered map keys but protects answer order, types and concurrent changes', () => {
  const raw=JSON.stringify({log:[{a:1,b:false},2]});
  const storage={getItem:()=>raw,removeItem:vi.fn()};
  const release=log=>releaseConfirmedCloudCopy('archive',{log},storage);
  expect(release([{b:false,a:1},2])).toBe(true);
  expect(release([2,{b:false,a:1}])).toBe(false);
  expect(release([{b:0,a:1},2])).toBe(false);
  expect(release([{a:1},2])).toBe(false);
  storage.getItem=vi.fn().mockReturnValueOnce(raw).mockReturnValue('changed');
  expect(release([{b:false,a:1},2])).toBe(false);
  expect(storage.removeItem).toHaveBeenCalledTimes(1);
});
it('requires the retained legacy slot and the scoped slot to match cloud data', () => {
  const data=new Map([['scoped','{"a":1,"b":2}']]);
  const storage={getItem:k=>data.get(k)??null,removeItem:k=>data.delete(k)};
  const check=()=>releaseConfirmedCloudCopy('scoped',{b:2,a:1},storage,'legacy');
  expect(check()).toBe(false);
  data.set('legacy','{"a":1}');
  expect(check()).toBe(false);
  data.set('legacy','{"b":2,"a":1}');
  expect(check()).toBe(true);
  expect(data.has('legacy')).toBe(true);
});
