import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { TaskPage } from './task.tsx'
import { Admin, Docs, Landing, Login, ProfilePage, ProjectPage, ProjectSettings, Projects, PublicProject, Templates } from './pages.tsx'
import { MeContext } from './shell.tsx'
import type { Me } from './shell.tsx'
import { ErrorBoundary, ErrorPage, applyTheme, primeAudio } from './ui.tsx'
import { api, toast } from './api.ts'
import './styles.css'

export function App() {
  const [me, setMe] = useState<Me | undefined>(undefined)
  useEffect(() => { api<{ user: Me }>('/api/me').then((r) => setMe(r.user)).catch(() => setMe(null)) }, [])
  if (me === undefined) return null

  const p = location.pathname
  const match = (re: RegExp) => p.match(re)?.[1]
  const page = (() => {
    const task = match(/^\/t\/([\w-]+)$/)
    if (task) return <TaskPage id={task} /> // public: anyone with the link
    const shared = match(/^\/s\/([\w-]+)$/)
    if (shared) return <TaskPage id={shared} share /> // public, read-only
    const pub = match(/^\/pub\/([\w-]+)$/)
    if (pub) return <PublicProject id={pub} /> // public, read-only: a project's notes and brainstorms
    if (p === '/login') return <Login />
    if (p === '/docs') return <Docs /> // public
    if (!me && p === '/') return <Landing />
    if (!me) { location.replace('/login'); return null }
    const project = match(/^\/p\/([\w-]+)$/)
    if (project) return <ProjectPage id={project} />
    const settings = match(/^\/p\/([\w-]+)\/settings$/)
    if (settings) return <ProjectSettings id={settings} />
    const template = match(/^\/templates\/([\w-]+)$/)
    if (template) return <TaskPage id={template} template />
    if (p === '/templates') return <Templates />
    const note = match(/^\/notes\/([\w-]+)$/)
    if (note) return <TaskPage id={note} template />
    if (p === '/notes') return <Templates notes />
    if (p === '/admin') return <Admin />
    if (p === '/profile') return <ProfilePage />
    if (p === '/') return <Projects />
    if (p === '/archived') return <Projects archived />
    return <ErrorPage code={404} />
  })()
  return <MeContext.Provider value={me}>{page}</MeContext.Provider>
}

// getSelection() misses text selected inside inputs
const selected = () => {
  const a = document.activeElement
  return a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement ? a.value.slice(a.selectionStart ?? 0, a.selectionEnd ?? 0) : getSelection()?.toString()
}

const root = document.getElementById('root')
if (root) {
  applyTheme() // index.html set the theme before paint; this also syncs the theme-color meta, which needs the CSS
  // lets a later chime play; a touch's pointerdown doesn't count as a user activation, its click does
  for (const e of ['click', 'keydown']) addEventListener(e, primeAudio, { once: true })
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme())
  // back/forward restores a frozen page (bfcache): reload so lists show what changed meanwhile, e.g. a new draft task
  addEventListener('pageshow', (e) => { if (e.persisted) location.reload() })
  addEventListener('copy', () => { const s = selected(); if (s) toast(s) }) // ⌘C / right-click copy
  createRoot(root).render(<StrictMode><ErrorBoundary><App /></ErrorBoundary></StrictMode>)
}
