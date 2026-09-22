import { Component, useState } from 'react'
import type { ReactNode } from 'react'
import { copy } from './api.ts'

export function Logo({ href }: { href?: string }) {
  const inner = <><span className="tilde">~/</span>specdrop<span className="cursor" /></>
  return href ? <a href={href} className="logo">{inner}</a> : <span className="logo">{inner}</span>
}

export function Status({ value }: { value: string }) {
  return <span className={`status status-${value}`}>{value.replace('_', ' ')}</span>
}

export function CopyButton({ label, text, primary }: { label: string; text: string; primary?: boolean }) {
  const [done, setDone] = useState(false)
  return (
    <button className={primary ? 'primary' : ''} onClick={async () => {
      await copy(text)
      setDone(true)
      setTimeout(() => setDone(false), 1500)
    }}>{done ? 'copied ✓' : label}</button>
  )
}

export function ErrorPage({ code, detail }: { code: 404 | 500; detail?: string }) {
  const notFound = code === 404
  return (
    <main className="page error-page">
      <nav className="topbar"><Logo href="/" /></nav>
      <p className="error-code">{code}</p>
      <pre className="error-term">
        <span className="prompt">$</span> {notFound ? `cd ${location.pathname}` : 'specdrop --render'}{'\n'}
        <span className="err">{notFound ? `cd: ${detail ?? 'no such page'}` : `error: ${detail ?? 'something broke on our side'}`}</span>
      </pre>
      <p className="muted">
        {notFound
          ? 'The link may be mistyped, or the task was deleted.'
          : 'Try again in a moment. If it keeps happening, the server logs will say why.'}
      </p>
      <div className="error-actions">
        <a className="btn primary" href="/">← home</a>
        {notFound
          ? history.length > 1 && <button onClick={() => history.back()}>go back</button>
          : <button onClick={() => location.reload()}>reload</button>}
      </div>
    </main>
  )
}

// Render crash anywhere → 500 view instead of a blank page.
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) { return { error } }
  render() { return this.state.error ? <ErrorPage code={500} detail={this.state.error.message} /> : this.props.children }
}
