import type { TreeItem, LearningContent, Flashcard, QuizQuestion } from './types'

export const STATIC_MODE = import.meta.env.VITE_STATIC_MODE === 'true'

/** Encode each path segment but keep slashes so FastAPI path params work. */
function encodePath(p: string): string {
  return p.split('/').map(encodeURIComponent).join('/')
}

export async function getTree(): Promise<TreeItem[]> {
  if (STATIC_MODE) {
    const res = await fetch('/content/index.json')
    if (!res.ok) return []
    return res.json()
  }
  const res = await fetch('/api/tree')
  if (!res.ok) throw new Error('Failed to load tree')
  return res.json()
}

export async function getChildren(folderPath: string): Promise<TreeItem[]> {
  if (STATIC_MODE) {
    const res = await fetch(`/content/${encodePath(folderPath)}/_index.json`)
    if (!res.ok) return []
    return res.json()
  }
  const res = await fetch(`/api/children/${encodePath(folderPath)}`)
  if (!res.ok) throw new Error('Failed to load folder contents')
  return res.json()
}

export interface PhaseTiming {
  count: number
  overall_avg: number | null
  recent_avg: number | null
}

export interface FolderMetrics {
  p1: PhaseTiming  // 7-tabs generation
  p2: PhaseTiming  // extra flashcard/quiz sources
}

export interface FolderStatus {
  total: number
  cached: number
  generating: boolean
  bulk_phase: number
  bulk_phase_label: string
  bulk_done: number
  bulk_total: number
  bulk_failed: number
  bulk_status: string
  bulk_avg_secs: number | null
  bulk_eta_secs: number | null
  bulk_cached_count: number  // files with 7-tab cache (superset of bulk_done)
  metrics?: FolderMetrics
}

export async function getFolderStatus(folderPath: string): Promise<FolderStatus> {
  const res = await fetch(`/api/folder-status/${encodePath(folderPath)}`)
  if (!res.ok) throw new Error('Failed to load folder status')
  return res.json()
}

export async function getAllFolders(): Promise<string[]> {
  const res = await fetch('/api/folders')
  if (!res.ok) return []
  return res.json()
}

export type ContentStatus = { status: 'generating' | 'idle' } | { status: 'failed'; error: string }

export async function startGenerate(path: string): Promise<void> {
  const res = await fetch(`/api/generate/${encodePath(path)}`, { method: 'POST' })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }))
    throw new Error(err.detail ?? 'Failed to start generation')
  }
}

export async function stopGenerate(path: string): Promise<{ status: string }> {
  const res = await fetch(`/api/generate/${encodePath(path)}`, { method: 'DELETE' })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }))
    throw new Error(err.detail ?? 'Failed to stop generation')
  }
  return res.json()
}

export async function getContent(path: string): Promise<LearningContent | ContentStatus> {
  if (STATIC_MODE) {
    const jsonPath = path.replace(/\.(pdf|txt)$/i, '.json')
    const res = await fetch(`/content/${jsonPath}`)
    if (!res.ok) return { status: 'idle' }
    return res.json()
  }
  const res = await fetch(`/api/content/${encodePath(path)}`)
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }))
    throw new Error(err.detail ?? 'Generation failed')
  }
  return res.json()
}

export async function createFolder(path: string): Promise<void> {
  const res = await fetch('/api/folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  })
  if (!res.ok) throw new Error('Failed to create folder')
}

export async function deleteFolder(path: string): Promise<void> {
  await fetch(`/api/folder/${encodePath(path)}`, { method: 'DELETE' })
}

export async function uploadFile(folder: string, file: File): Promise<{ path: string }> {
  const form = new FormData()
  form.append('folder', folder)
  form.append('file', file)
  const res = await fetch('/api/upload', { method: 'POST', body: form })
  if (!res.ok) throw new Error('Upload failed')
  return res.json()
}

export async function addText(
  folder: string,
  filename: string,
  content: string,
): Promise<{ path: string }> {
  const res = await fetch('/api/text', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folder, filename, content }),
  })
  if (!res.ok) throw new Error('Failed to save text')
  return res.json()
}

export async function deleteFile(path: string): Promise<void> {
  await fetch(`/api/file/${encodePath(path)}`, { method: 'DELETE' })
}

export async function renameItem(
  path: string,
  newName: string,
): Promise<{ path: string }> {
  const res = await fetch('/api/rename', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, new_name: newName }),
  })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail ?? 'Rename failed')
  return res.json()
}

export async function moveItem(
  path: string,
  destFolder: string,
): Promise<{ path: string }> {
  const res = await fetch('/api/move', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, dest_folder: destFolder }),
  })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail ?? 'Move failed')
  return res.json()
}

export interface BlogParams {
  item_path: string
  type: 'blog' | 'linkedin'
  format: 'short' | 'medium' | 'long'
  brand?: string
  audience?: string
  keyword?: string
  tone?: string
  cta_url?: string
  niche?: string
  thesis?: string
  extra_context?: string
}

export interface AutoBlog {
  blog: string | null
  linkedin: string | null
}

export async function getAutoBlog(itemPath: string): Promise<AutoBlog> {
  const res = await fetch(`/api/auto/${encodePath(itemPath)}`)
  if (!res.ok) return { blog: null, linkedin: null }
  return res.json()
}

export async function generateAutoBlog(itemPath: string): Promise<AutoBlog> {
  const res = await fetch(`/api/auto/${encodePath(itemPath)}`, { method: 'POST' })
  if (!res.ok) throw new Error('Auto-generation failed')
  return res.json()
}

export async function generateBlog(params: BlogParams): Promise<{ content: string }> {
  const res = await fetch('/api/blog', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail ?? 'Generation failed')
  return res.json()
}

export async function getBlogCache(itemPath: string): Promise<{ blog_post: string | null; linkedin_post: string | null }> {
  const res = await fetch(`/api/blog-cache?item_path=${encodePath(itemPath)}`)
  if (!res.ok) return { blog_post: null, linkedin_post: null }
  return res.json()
}

export interface BulkBlogStatus {
  status: string  // idle | generating | done | cancelled
  done: number
  total: number
  failed: number
  current: string
  current_folder: string
  recent_done: string[]
  log: string[]
}

export async function startBulkBlog(folderPath: string): Promise<BulkBlogStatus> {
  const res = await fetch(`/api/bulk-blog/${encodePath(folderPath)}`, { method: 'POST' })
  if (!res.ok) throw new Error('Failed to start bulk blog generation')
  return res.json()
}

export async function stopBulkBlog(folderPath: string): Promise<void> {
  await fetch(`/api/bulk-blog/${encodePath(folderPath)}`, { method: 'DELETE' })
}

export async function getBulkBlogStatus(folderPath: string): Promise<BulkBlogStatus> {
  const res = await fetch(`/api/bulk-blog/${encodePath(folderPath)}`)
  if (!res.ok) return { status: 'idle', done: 0, total: 0, failed: 0, current: '', current_folder: '', recent_done: [], log: [] }
  return res.json()
}

export async function clearCache(path: string): Promise<void> {
  await fetch(`/api/cache/${encodePath(path)}`, { method: 'DELETE' })
}

export interface TrashItem {
  id: string
  name: string
  original_path: string
  item_type: 'file' | 'folder'
  file_count: number
  deleted_at: string
  warn_at: string
  hard_expires_at: string
  // legacy field (may be absent on new items)
  expires_at?: string
  notification_state: 'none' | 'warned' | 'dismissed' | 'confirmed'
  last_notified_at: string | null
}

export async function getTrash(): Promise<TrashItem[]> {
  const res = await fetch('/api/trash')
  if (!res.ok) return []
  return res.json()
}

export async function getTrashNotifications(): Promise<TrashItem[]> {
  const res = await fetch('/api/trash/notifications')
  if (!res.ok) return []
  return res.json()
}

export async function markNotificationSeen(id: string): Promise<{ ok: boolean; days_left: number }> {
  const res = await fetch(`/api/trash/${id}/notification-seen`, { method: 'POST' })
  if (!res.ok) throw new Error('Failed')
  return res.json()
}

export async function confirmTrashDelete(id: string): Promise<void> {
  await fetch(`/api/trash/${id}/confirm-delete`, { method: 'POST' })
}

export async function restoreTrashItem(id: string): Promise<{ restored: string }> {
  const res = await fetch(`/api/trash/restore/${id}`, { method: 'POST' })
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    throw new Error(err.detail ?? 'Restore failed')
  }
  return res.json()
}

export async function permanentDelete(id: string): Promise<void> {
  await fetch(`/api/trash/${id}`, { method: 'DELETE' })
}


export type MoreSource = 'general' | 'memory_palace' | 'visual_map' | 'story' | 'mnemonics' | 'cheat_sheet'

export async function moreFlashcards(path: string, count: number, source: MoreSource): Promise<Flashcard[]> {
  const res = await fetch(`/api/more/flashcards/${encodePath(path)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ count, source }),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    throw new Error(err.detail ?? 'Failed to generate more flashcards')
  }
  return res.json()
}

export async function moreQuiz(path: string, count: number, source: MoreSource): Promise<QuizQuestion[]> {
  const res = await fetch(`/api/more/quiz/${encodePath(path)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ count, source }),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    throw new Error(err.detail ?? 'Failed to generate more quiz questions')
  }
  return res.json()
}

export async function startBulkSources(folderPath: string): Promise<{ status: string }> {
  const res = await fetch(`/api/bulk-sources/${encodePath(folderPath)}`, { method: 'POST' })
  if (!res.ok) throw new Error('Failed to start bulk generation')
  return res.json()
}

export async function stopBulkSources(folderPath: string): Promise<{ status: string }> {
  const res = await fetch(`/api/bulk-sources/${encodePath(folderPath)}`, { method: 'DELETE' })
  if (!res.ok) throw new Error('Failed to stop bulk generation')
  return res.json()
}

export async function getBulkStatus(folderPath: string): Promise<{ status: string; done: number; total: number; failed: number; phase: number; phase_label: string }> {
  const res = await fetch(`/api/bulk-sources/${encodePath(folderPath)}`)
  if (!res.ok) return { status: 'idle', done: 0, total: 0, failed: 0, phase: 0, phase_label: '' }
  return res.json()
}

export type RegenerateTab = 'cheatsheet' | 'flashcards' | 'quiz' | 'visual' | 'story' | 'mnemonics' | 'memory' | 'all_missing'

export async function regenerateTab(path: string, tab: RegenerateTab): Promise<LearningContent> {
  const res = await fetch(`/api/regenerate-tab/${encodePath(path)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tab }),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    throw new Error(err.detail ?? 'Regeneration failed')
  }
  return res.json()
}

export interface ChatMessage { role: 'user' | 'assistant'; content: string }

export async function getAskHistory(path: string): Promise<ChatMessage[]> {
  const res = await fetch(`/api/ask-history/${encodePath(path)}`)
  if (!res.ok) return []
  const data = await res.json()
  return data.conversation ?? []
}

export async function clearAskHistory(path: string): Promise<void> {
  await fetch(`/api/ask-history/${encodePath(path)}`, { method: 'DELETE' })
}

export async function askAI(path: string, question: string, history: ChatMessage[]): Promise<string> {
  const res = await fetch(`/api/ask/${encodePath(path)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, history }),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    throw new Error(err.detail ?? 'Ask AI failed')
  }
  const data = await res.json()
  return data.answer
}

export interface SearchResult {
  type: 'folder' | 'pdf' | 'text'
  name: string
  path: string
  parent: string
  cached: boolean | null
}

export async function searchFiles(q: string): Promise<SearchResult[]> {
  const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`)
  if (!res.ok) return []
  return res.json()
}

export interface LibraryFolder {
  name: string
  path: string
  total: number
  cached: number
  duplicate: boolean
  children: LibraryFolder[]
}

export async function getLibraryOverview(): Promise<LibraryFolder[]> {
  const res = await fetch('/api/library-overview')
  if (!res.ok) return []
  return res.json()
}
