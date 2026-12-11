import { useState } from 'react'
import { X, FileText } from 'lucide-react'

interface Props {
  folderPath: string
  onAdd: (filename: string, content: string) => Promise<void>
  onClose: () => void
}

export function AddTextModal({ folderPath, onAdd, onClose }: Props) {
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [saving, setSaving] = useState(false)

  const handleAdd = async () => {
    const t = title.trim()
    const c = content.trim()
    if (!t || !c) return
    setSaving(true)
    try {
      await onAdd(t, c)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-slate-800 border border-slate-700 rounded-2xl p-6 w-full max-w-2xl shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-2.5">
            <FileText className="text-emerald-400" size={18} />
            <div>
              <h2 className="text-white font-semibold">Add Text Content</h2>
              {folderPath && (
                <p className="text-slate-500 text-xs mt-0.5">
                  In: <span className="text-slate-400">{folderPath}</span>
                </p>
              )}
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-lg hover:bg-slate-700 text-slate-400 transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        {/* Title input */}
        <input
          type="text"
          placeholder="Title  (e.g. Chapter 5 Notes)"
          value={title}
          onChange={e => setTitle(e.target.value)}
          className="w-full bg-slate-700/60 border border-slate-600 rounded-xl px-4 py-2.5 text-white placeholder-slate-500 outline-none focus:border-amber-500/50 mb-3 text-sm transition-colors"
          autoFocus
        />

        {/* Content textarea */}
        <textarea
          placeholder="Paste your notes, lecture text, article, or any content here.&#10;&#10;Claude will read this and generate all 7 learning techniques — flashcards, quiz, mnemonics, story, memory palace, cheat sheet, and visual map."
          value={content}
          onChange={e => setContent(e.target.value)}
          rows={11}
          className="w-full bg-slate-700/60 border border-slate-600 rounded-xl px-4 py-3 text-white placeholder-slate-500 outline-none focus:border-amber-500/50 resize-none text-sm leading-relaxed mb-5 transition-colors font-mono"
        />

        {/* Actions */}
        <div className="flex gap-3 justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-slate-300 text-sm font-medium transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={handleAdd}
            disabled={!title.trim() || !content.trim() || saving}
            className="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 disabled:cursor-not-allowed text-black font-bold text-sm transition-colors"
          >
            {saving ? 'Saving…' : 'Add & Generate'}
          </button>
        </div>
      </div>
    </div>
  )
}
