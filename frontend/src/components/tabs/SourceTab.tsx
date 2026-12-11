import { useState, useEffect } from 'react'
import { Loader2 } from 'lucide-react'

interface Props {
  itemPath: string
}

function encodePath(p: string) {
  return p.split('/').map(encodeURIComponent).join('/')
}

export function SourceTab({ itemPath }: Props) {
  const isPdf = itemPath.toLowerCase().endsWith('.pdf')
  const url = `/api/source-file/${encodePath(itemPath)}`
  return isPdf ? <PdfViewer url={url} /> : <TextViewer url={url} />
}

function PdfViewer({ url }: { url: string }) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    let revoke: string | null = null
    setBlobUrl(null); setError(false)
    fetch(url)
      .then(r => { if (!r.ok) throw new Error(); return r.blob() })
      .then(blob => {
        const obj = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }))
        revoke = obj
        setBlobUrl(obj)
      })
      .catch(() => setError(true))
    return () => { if (revoke) URL.revokeObjectURL(revoke) }
  }, [url])

  if (error) return (
    <div className="flex items-center justify-center py-16 text-slate-500 text-sm">
      Could not load PDF.
    </div>
  )
  if (!blobUrl) return (
    <div className="flex items-center justify-center py-16 gap-2 text-slate-500 text-sm">
      <Loader2 size={14} className="animate-spin" /> Loading PDF…
    </div>
  )
  return (
    <iframe
      src={blobUrl}
      title="Source PDF"
      className="w-full rounded-lg"
      style={{ height: '72vh', border: 'none', background: '#1e2330' }}
    />
  )
}

function TextViewer({ url }: { url: string }) {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    setText(null); setError(false)
    fetch(url)
      .then(r => { if (!r.ok) throw new Error(); return r.text() })
      .then(setText)
      .catch(() => setError(true))
  }, [url])

  if (error) return (
    <div className="flex items-center justify-center py-16 text-slate-500 text-sm">
      Could not load source file.
    </div>
  )
  if (text === null) return (
    <div className="flex items-center justify-center py-16 gap-2 text-slate-500 text-sm">
      <Loader2 size={14} className="animate-spin" /> Loading…
    </div>
  )
  return (
    <pre
      className="text-xs text-slate-300 leading-relaxed whitespace-pre-wrap break-words overflow-y-auto rounded-lg bg-slate-800/50 p-4"
      style={{ maxHeight: '72vh' }}
    >
      {text}
    </pre>
  )
}
