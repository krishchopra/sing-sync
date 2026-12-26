import { other, type Singer, type Song } from '../shared/song.ts'

/** Songs this browser has used, with their timing and who sings what. Kept on this device only. */
export interface SavedSong {
  id: string
  song: Song
  /** null for the bundled song. */
  file: File | null
  /** Which singer "me" was. Seats can swap next time, and the parts follow the people. */
  me: Singer
  usedAt: number
}

function store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('sing-sync', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('songs', { keyPath: 'id' })
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const tx = open.result.transaction('songs', mode)
      tx.oncomplete = tx.onabort = () => open.result.close()
      resolve(tx.objectStore('songs'))
    }
  })
}

const result = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })

// Private windows can refuse storage. Singing still works, the song just isn't remembered.
export async function listSongs(): Promise<SavedSong[]> {
  try {
    const all: SavedSong[] = await result((await store('readonly')).getAll())
    return all.sort((a, b) => b.usedAt - a.usedAt)
  } catch {
    return []
  }
}

export async function getSong(id: string): Promise<SavedSong | null> {
  try {
    return (await result((await store('readonly')).get(id))) ?? null
  } catch {
    return null
  }
}

export async function saveSong(entry: Omit<SavedSong, 'usedAt'>): Promise<void> {
  try {
    await result((await store('readwrite')).put({ ...entry, usedAt: Date.now() }))
  } catch (error) {
    console.warn('This song could not be remembered on this device', error)
  }
}

export async function removeSong(id: string): Promise<void> {
  await result((await store('readwrite')).delete(id)).catch(() => {})
}

/** The song as it should look now that I'm `me`. */
export function forSeat(saved: Pick<SavedSong, 'song' | 'me'>, me: Singer): Song {
  if (saved.me === me) return saved.song
  return {
    ...saved.song,
    sections: saved.song.sections.map((s) => ({
      ...s,
      part: s.part === 'together' ? s.part : other(s.part),
      ...(s.leader && { leader: other(s.leader) }),
    })),
  }
}
