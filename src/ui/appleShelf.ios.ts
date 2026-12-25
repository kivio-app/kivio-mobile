import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SkillBook } from '../../modules/kivio-agent'
import { transport } from '../../modules/kivio-transport'
import {
  initialApplePrefs,
  copyIntoApple,
  restoreApplePrefs,
  appleChatAccess,
  upsertThread,
  type ApplePrefs,
  type AppleThread,
} from './applePreferences'
import type { AppleTurn } from './appleTurn'
import {reviseAppleThread, type AppleRevision} from './appleRevision'
import type { CopyWriter } from '../core/desktopImport'
import { emptyBook } from './phoneSkills'
import { excludeAppleHabits, recordAppleHabit, removeAppleHabits } from './appleHabits'
import { useKit } from './kit'

// One device-only vault. Model credentials stay in the native provider vault.
// Never keep the selected document, OCR payload, voice recording or unsent draft.
const path = 'apple-phone-workspace-v1'
let tail = Promise.resolve()
const uid = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9)
export function useAppleShelf(model: string) {
  const { notice, t } = useKit()
  const [prefs, show] = useState<ApplePrefs>(initialApplePrefs)
  const [ready, loaded] = useState(false)
  const [key, select] = useState(uid)
  const folder = useRef<string | undefined>(undefined)
  const data = useRef(prefs)
  const thread = prefs.threads.find((item) => item.id === key)
  const { scope, readonly } = appleChatAccess(model, thread)
  const route = useMemo(() => ({ key, scope }), [key, scope])
  const currentRoute = useRef<typeof route | undefined>(route)
  currentRoute.current = route
  const book = prefs.books[scope] ?? emptyBook(scope)
  const turns = thread?.turns ?? []
  useEffect(() => {
    let live = true
    tail
      .then(() => transport.read(path))
      .then((raw) => {
        if (!live) return
        const restored = restoreApplePrefs(raw)
        data.current = restored
        show(restored)
        loaded(true)
      })
      .catch(() => {
        if (live) notice(t('无法读取本机对话，请重新打开。', 'Unable to read local chats. Reopen Kivio.'))
      })
    return () => {
      live = false
    }
  }, [])
  const commit = useCallback(
    (apply: (s: ApplePrefs) => ApplePrefs) => {
      if (!ready) return Promise.resolve(false)
      const prev = data.current
      const next = apply(prev)
      if (prev === next) return Promise.resolve(false)
      data.current = next
      show(next)
      const write = tail.then(() => transport.write(path, JSON.stringify(next)))
      tail = write.catch(() => {})
      return write.then(
        () => true,
        () => {
          if (data.current === next) {
            data.current = prev
            show(prev)
          }
          notice(t('未能保存本机记录。', 'Local changes could not be saved.'))
          return false
        },
      )
    },
    [ready, notice, t],
  )
  const start = (group?: string) => {
    currentRoute.current = undefined
    folder.current = group
    select(uid())
  }
  const open = (thread: AppleThread) => {
    if (thread.id !== key) currentRoute.current = undefined
    folder.current = thread.folder
    select(thread.id)
  }
  const forget = async (id: string) => {
    const success = await commit((s) => {
      const removed = s.threads.find((e) => e.id === id)
      if (!removed) return s
      return { ...s, threads: s.threads.filter((e) => e.id !== id), books: removeAppleHabits(s.books, removed) }
    })
    if (success && key === id && currentRoute.current === route) start()
  }
  const saveBook = async (value: SkillBook) => {
    if (currentRoute.current !== route || value.scope !== scope ||
        value.revision !== (data.current.books[scope]?.revision ?? 0)) return false
    const row = { ...value, revision: value.revision + 1 }
    return commit((s) => {
      const threads = s.books[scope]?.patterns.length && !row.patterns.length
        ? s.threads.map((entry) => excludeAppleHabits(entry, scope))
        : s.threads
      return { ...s, threads, books: { ...s.books, [scope]: row } }
    })
  }
  const update = (change: (previous: AppleTurn[]) => AppleTurn[], verified?: string[]) =>
    commit((s) => {
      const old = s.threads.find((th) => th.id === key)
      if (currentRoute.current !== route || readonly || (!!thread && !old) ||
          (old && (old.bot || old.folder !== folder.current))) return s
      const next = change(old?.turns ?? [])
      if (!next.length) return s
      const threads = upsertThread(s.threads, key, '', next)
      if (!old && folder.current && threads[0]?.id === key) threads[0].folder = folder.current
      const after = verified?.length && book.scope === scope && threads[0]?.id === key
        ? recordAppleHabit(s, book, old, threads[0], verified)
        : undefined
      if (verified?.length && !after && threads[0]?.id === key)
        threads[0] = excludeAppleHabits(threads[0], scope, old)
      return { ...s, threads, books: after ? { ...s.books, [scope]: after } : s.books }
    })
  const revise = async (record: AppleTurn,op:AppleRevision,answer?:AppleTurn)=>{
    if(readonly || !thread || !thread.turns.includes(record) || currentRoute.current !== route)return false
    const next=reviseAppleThread(thread,record.id,op,uid(),t('分支 · ','Branch · '),answer)
    if(next===undefined)return false
    const saved=await commit(s=>{
      if(!s.threads.includes(thread))return s
      const threads=next?.id===key||!next?s.threads.filter(entry=>entry.id!==key):s.threads
      const books = op === 'deleteTurn' || (op === 'regenerate' && next?.id === key)
        ? removeAppleHabits(s.books, thread, [record]) : s.books
      return {...s,books,threads:next?[next,...threads]:threads}
    })
    if(saved && currentRoute.current === route) {
      if(!next)start(thread.folder)
      else if(next.id!==key)open(next)
    }
    return saved
  }
  const importCopy: CopyWriter = async (request) => {
    if (!ready) throw Error('not ready')
    const before = data.current
    const { next, saved } = copyIntoApple(before, request, JSON.stringify([model, '']), uid())
    if (next !== before && !(await commit((s) => (s === before ? next : s)))) throw Error('save failed')
    return saved
  }
  return {
    ready,
    importCopy,
    revise,
    prefs,
    commit,
    selectedFolder: folder.current,
    book,
    scope,
    key,
    thread,
    turns,
    start,
    open,
    forget,
    saveBook,
    update,
    readonly,
  }
}
