import { useState } from 'react'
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
