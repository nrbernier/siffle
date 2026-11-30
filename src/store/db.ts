// Song library in IndexedDB (plan section 10): full songs by id, plus a small
// meta store for a fast song list. Every call fails soft: if IndexedDB is
// missing or blocked, the app keeps working on the current song alone.

import type { Song } from '../core/model';
import { migrateSong } from '../core/songfile';

export interface SongMeta {
  id: string;
  title: string;
  updated: number; // ms since epoch
  notes: number;
}

const DB_NAME = 'siffle';
const VERSION = 1;

let dbPromise: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, VERSION);
    } catch {
      return resolve(null);
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('songs')) db.createObjectStore('songs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return dbPromise;
}

function done(tx: IDBTransaction): Promise<boolean> {
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
    tx.onabort = () => resolve(false);
  });
}

function request<T>(req: IDBRequest<T>): Promise<T | undefined> {
  return new Promise((resolve) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(undefined);
  });
}

export function metaOf(song: Song): SongMeta {
  return {
    id: song.id,
    title: song.title,
    updated: Date.now(),
    notes: song.sections.reduce((a, s) => a + s.tracks.reduce((b, t) => b + t.notes.length, 0), 0),
  };
}

export async function putSong(song: Song): Promise<boolean> {
  const db = await open();
  if (!db) return false;
  const tx = db.transaction(['songs', 'meta'], 'readwrite');
  tx.objectStore('songs').put(song);
  tx.objectStore('meta').put(metaOf(song));
  return done(tx);
}

export async function getSong(id: string): Promise<Song | null> {
  const db = await open();
  if (!db) return null;
  const s = await request(db.transaction('songs').objectStore('songs').get(id));
  if (!s) return null;
  try {
    return migrateSong(s);
  } catch {
    return null;
  }
}

export async function listSongs(): Promise<SongMeta[]> {
  const db = await open();
  if (!db) return [];
  const all = (await request(db.transaction('meta').objectStore('meta').getAll())) as SongMeta[] | undefined;
  return (all ?? []).sort((a, b) => b.updated - a.updated);
}

export async function deleteSong(id: string): Promise<boolean> {
  const db = await open();
  if (!db) return false;
  const tx = db.transaction(['songs', 'meta'], 'readwrite');
  tx.objectStore('songs').delete(id);
  tx.objectStore('meta').delete(id);
  return done(tx);
}

export async function available(): Promise<boolean> {
  return (await open()) !== null;
}
