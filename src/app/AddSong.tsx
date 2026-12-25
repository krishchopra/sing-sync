import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { MAX_AUDIO_BYTES } from '../shared/protocol.ts'
import type { Song } from '../shared/song.ts'
import { listSongs, removeSong, type SavedSong } from './library.ts'
import { addStanzas, clock, draftToSong, isTimed, linkRepeats, parseLyrics, type Draft } from './lyrics.ts'
import { guessFromFileName, searchLyrics, type FoundLyrics } from './lyricSearch.ts'
import { alignRepeats, toMono } from './repeats.ts'
import type { Session } from './session.ts'
import { demoSong } from './songs.ts'
import { CheckTiming, TapTiming } from './Timing.tsx'

type Step = 'file' | 'lyrics' | 'tap' | 'check'

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => ref.current?.showModal(), [])
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title}>
      <div className="dialog-head">
        <h1>{title}</h1>
        <button className="quiet" onClick={() => ref.current?.close()}>Close</button>
      </div>
      {children}
    </dialog>
  )
}

export function AddSong({ session, onClose }: { session: Session; onClose: () => void }) {
  const [step, setStep] = useState<Step>('file')
  const [file, setFile] = useState<File | null>(null)
  const [buffer, setBuffer] = useState<AudioBuffer | null>(null)
  const [title, setTitle] = useState('')
  const [artist, setArtist] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [song, setSong] = useState<Song | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [saved, setSaved] = useState<SavedSong[]>([])
  useEffect(() => void listSongs().then((all) => setSaved(all.filter((s) => s.file))), [])

  async function sing(entry: SavedSong) {
    setBusy('Sharing the song with your partner…')
    setProblem(null)
    try {
      await session.useSaved(entry)
      onClose()
    } catch (error) {
      setProblem((error as Error).message)
      setBusy(null)
    }
  }

  async function pickFile(f: File | undefined) {
    if (!f) return
    setProblem(null)
    if (f.size > MAX_AUDIO_BYTES) return setProblem('That file is over 40 MB. Try an MP3 or M4A version.')
    setBusy('Reading the song…')
    try {
      const decoded = await session.decode(await f.arrayBuffer())
      const guess = guessFromFileName(f.name)
      setFile(f)
      setBuffer(decoded)
      setTitle(guess.title)
      setArtist(guess.artist)
      setStep('lyrics')
    } catch {
      setProblem('This browser can’t play that file. MP3, M4A and WAV work best.')
    }
    setBusy(null)
  }

  function useDraft(d: Draft) {
    setProblem(null)
    if (!d.sections.length) return setProblem('There are no lyrics in there yet.')
    setDraft(d)
    if (isTimed(d)) build(d)
    else setStep('tap')
  }

  function build(d: Draft) {
    const next = draftToSong(d, {
      id: crypto.randomUUID(),
      title: title.trim() || 'Our song',
      ...(artist.trim() && { artist: artist.trim() }),
      audioUrl: '',
      durationMs: Math.round(buffer!.duration * 1000),
    })
    // Lyrics for a longer recording can run past the end of this one.
    if (!next.sections.length) return setProblem('Those lyrics don’t fit the length of this song. Try another version.')
    setSong(next)
    setStep('check')
  }

  async function save(timed: Song) {
    setBusy('Sharing the song with your partner…')
    setProblem(null)
    try {
      const channels = Array.from({ length: buffer!.numberOfChannels }, (_, i) => buffer!.getChannelData(i))
      const aligned = alignRepeats(timed, toMono(channels, buffer!.sampleRate))
      await session.useSaved({ id: aligned.id, song: linkRepeats(aligned), file, me: session.getState().me, usedAt: 0 })
      onClose()
    } catch (error) {
      setProblem((error as Error).message)
      setBusy(null)
    }
  }

  return (
    <Dialog title={step === 'file' ? 'Choose a song' : title || 'Your song'} onClose={onClose}>
      {step === 'file' && (
        <div className="step">
          <ul className="results">
            {saved.map((entry) => (
              <li key={entry.id}>
                <button disabled={!!busy} onClick={() => sing(entry)}>
                  <strong>{entry.song.title}</strong>
                  <span>{entry.song.artist}</span>
                  <small>{clock(entry.song.durationMs)}</small>
                </button>
                <button className="link" aria-label={`Forget ${entry.song.title}`} onClick={() => { void removeSong(entry.id); setSaved(saved.filter((x) => x !== entry)) }}>Forget</button>
              </li>
            ))}
            <li>
              <button disabled={!!busy} onClick={() => sing({ id: demoSong.id, song: demoSong, file: null, me: 'A', usedAt: 0 })}>
                <strong>{demoSong.title}</strong><span>Comes with the app</span><small>{clock(demoSong.durationMs)}</small>
              </button>
            </li>
          </ul>
          <p>Or add a karaoke or instrumental version you have as an audio file. Your partner gets it automatically. It’s remembered on this device only.</p>
          <label className="file-button">
            {busy ?? 'Choose an audio file'}
            <input type="file" data-testid="song-file" accept="audio/*,.mp3,.m4a,.wav,.ogg,.flac" disabled={!!busy} onChange={(e) => pickFile(e.target.files?.[0])} />
          </label>
        </div>
      )}
      {step === 'lyrics' && buffer && <FindLyrics {...{ title, setTitle, artist, setArtist }} durationMs={buffer.duration * 1000} onDraft={useDraft} />}
      {step === 'tap' && buffer && draft && (
        <TapTiming context={session.audioContext} buffer={buffer} draft={draft} onBack={() => setStep('lyrics')} onDone={(d) => { setDraft(d); build(d) }} />
      )}
      {step === 'check' && buffer && song && (
        <CheckTiming context={session.audioContext} buffer={buffer} song={song} busy={busy} saveLabel="Use this song" onBack={() => setStep('lyrics')} onSave={save} />
      )}
      {problem && <p className="problem" role="alert">{problem}</p>}
    </Dialog>
  )
}

interface FindProps {
  title: string
  setTitle: (t: string) => void
  artist: string
  setArtist: (a: string) => void
  durationMs: number
  onDraft: (d: Draft) => void
}

function FindLyrics({ title, setTitle, artist, setArtist, durationMs, onDraft }: FindProps) {
  const [results, setResults] = useState<FoundLyrics[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [failed, setFailed] = useState(false)
  const [pasted, setPasted] = useState('')

  async function search(e?: FormEvent) {
    e?.preventDefault()
    if (!title.trim()) return
    setSearching(true)
    setFailed(false)
    try {
      setResults(await searchLyrics(title.trim(), artist.trim(), durationMs, AbortSignal.timeout(15_000)))
    } catch {
      setFailed(true)
      setResults(null)
    }
    setSearching(false)
  }

  const choose = (f: FoundLyrics) => onDraft(f.syncedLyrics ? addStanzas(parseLyrics(f.syncedLyrics), f.plainLyrics) : parseLyrics(f.plainLyrics!))

  return (
    <div className="step">
      <form className="find" onSubmit={search}>
        <label>Title<input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={150} /></label>
        <label>Artist<input value={artist} onChange={(e) => setArtist(e.target.value)} maxLength={150} /></label>
        <button className="primary" disabled={searching || !title.trim()}>{searching ? 'Looking…' : 'Find lyrics'}</button>
      </form>
      {failed && <p className="problem" role="alert">The lyrics library didn’t answer. Try again, or paste the lyrics below.</p>}
      {results?.length === 0 && <p role="status">No lyrics found. Check the spelling, or paste them below.</p>}
      {!!results?.length && (
        <ul className="results">
          {results.map((f) => (
            <li key={f.id}>
              <button onClick={() => choose(f)}>
                <strong>{f.trackName}</strong>
                <span>{f.artistName}</span>
                <small>{f.duration ? clock(f.duration * 1000) : ''}{f.syncedLyrics ? ' with timing' : ' words only'}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
      <details open={failed || results?.length === 0}>
        <summary>Paste lyrics instead</summary>
        <label>
          Leave a blank line between parts. Timed lyrics (LRC) work too.
          <textarea data-testid="paste-lyrics" value={pasted} onChange={(e) => setPasted(e.target.value)} rows={9} spellCheck={false} />
        </label>
        <button disabled={!pasted.trim()} onClick={() => {
          const d = parseLyrics(pasted)
          onDraft(isTimed(d) ? addStanzas(d, null) : d)
        }}>Use these lyrics</button>
      </details>
    </div>
  )
}
