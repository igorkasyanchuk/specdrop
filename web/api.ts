export async function api<T = any>(url: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await fetch(url, {
    method: opts.method ?? 'GET',
    headers: opts.body ? { 'content-type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw Object.assign(new Error(data.error ?? r.statusText), { status: r.status })
  return data
}

export async function upload(taskId: string, file: File): Promise<{ url: string; name: string; size: number }> {
  const form = new FormData()
  form.append('file', file)
  const r = await fetch(`/api/tasks/${taskId}/files`, { method: 'POST', body: form })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(data.error ?? r.statusText)
  return data
}

// template id → new task with its title, blocks and files
export async function createTask(projectId: string, template?: string) {
  const suffix = new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const { id } = await api<{ id: string }>(`/api/projects/${projectId}/tasks`, { method: 'POST', body: template ? { template, suffix } : undefined })
  location.href = `/t/${id}`
}

export const taskLink = (id: string) => `${location.origin}/t/${id}`
export const aiPrompt = (id: string) => `Use the specdrop skill to do this task and report results back to it: ${taskLink(id)}`
export const copy = (text: string) => navigator.clipboard.writeText(text)
export const fmtDate = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
