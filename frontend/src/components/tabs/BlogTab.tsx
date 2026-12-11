import { useState, useCallback, useEffect } from 'react'
import type { LearningContent } from '../../types'
import { generateBlog, getBlogCache } from '../../api'
import type { AutoBlog } from '../../api'
import { Copy, Check, Loader2, RefreshCw, FileText, Linkedin } from 'lucide-react'

type PostType = 'blog' | 'linkedin'
type Format = 'short' | 'medium' | 'long'

const TONES = [
  'Conversational & practical',
  'Professional & authoritative',
  'Witty & punchy',
  'Data-driven & analytical',
  'Storytelling & narrative',
  'Educational & step-by-step',
]

const FORMAT_LABELS: Record<Format, string> = {
  short: 'Short (~500 words)',
  medium: 'Medium (~1000 words)',
  long: 'Long (~1800 words)',
}

// ── Simple markdown → JSX renderer ──────────────────────────────────────────
function inlineParse(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`)/g)
  return parts.map((p, i) => {
    if (p.startsWith('**') && p.endsWith('**'))
      return <strong key={i} className="text-white font-semibold">{p.slice(2, -2)}</strong>
    if (p.startsWith('*') && p.endsWith('*'))
      return <em key={i} className="text-slate-200">{p.slice(1, -1)}</em>
    if (p.startsWith('`') && p.endsWith('`'))
      return <code key={i} className="bg-slate-700 px-1 py-0.5 rounded text-amber-300 text-xs font-mono">{p.slice(1, -1)}</code>
    return p
  })
}

function MarkdownPreview({ content }: { content: string }) {
  const lines = content.split('\n')
  const nodes: React.ReactNode[] = []
  let listBuf: React.ReactNode[] = []

  const flushList = () => {
    if (listBuf.length) {
      nodes.push(
        <ul key={`ul-${nodes.length}`} className="my-3 space-y-1">
          {listBuf}
        </ul>
      )
      listBuf = []
    }
  }

  lines.forEach((line, i) => {
    if (line.startsWith('# ')) {
      flushList()
      nodes.push(<h1 key={i} className="text-2xl font-bold text-white mt-8 mb-3 leading-tight">{inlineParse(line.slice(2))}</h1>)
    } else if (line.startsWith('## ')) {
      flushList()
      nodes.push(<h2 key={i} className="text-xl font-bold text-slate-100 mt-6 mb-2">{inlineParse(line.slice(3))}</h2>)
    } else if (line.startsWith('### ')) {
      flushList()
      nodes.push(<h3 key={i} className="text-base font-semibold text-amber-300 mt-4 mb-1.5">{inlineParse(line.slice(4))}</h3>)
    } else if (/^[-*] /.test(line)) {
      listBuf.push(
        <li key={i} className="flex gap-2 text-slate-300 text-sm">
          <span className="text-amber-400 mt-1 flex-shrink-0">•</span>
          <span>{inlineParse(line.slice(2))}</span>
        </li>
      )
    } else if (/^\d+\. /.test(line)) {
      const num = line.match(/^(\d+)\. /)?.[1]
      listBuf.push(
        <li key={i} className="flex gap-2 text-slate-300 text-sm">
          <span className="text-amber-400 font-bold flex-shrink-0 w-5 text-right">{num}.</span>
          <span>{inlineParse(line.replace(/^\d+\. /, ''))}</span>
        </li>
      )
    } else if (line.trim() === '') {
      flushList()
      nodes.push(<div key={i} className="h-2" />)
    } else {
      flushList()
      nodes.push(<p key={i} className="text-slate-300 text-sm leading-relaxed">{inlineParse(line)}</p>)
    }
  })
  flushList()
  return <div className="space-y-0.5">{nodes}</div>
}

// ── CopyButton ───────────────────────────────────────────────────────────────
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }
  return (
    <button
      onClick={copy}
      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-sm text-slate-300 hover:text-white transition-colors"
    >
      {copied ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
      {copied ? 'Copied!' : 'Copy'}
    </button>
  )
}

// ── Main BlogTab ──────────────────────────────────────────────────────────────
interface Props {
  content: LearningContent
  itemPath: string
  title: string
  autoBlog: (AutoBlog & { status: 'loading' | 'ready' | 'error' }) | null
}

export function BlogTab({ content, itemPath, title, autoBlog }: Props) {
  const [postType, setPostType] = useState<PostType>('blog')
  const [format, setFormat] = useState<Format>('medium')
  const [viewMode, setViewMode] = useState<'preview' | 'raw'>('preview')

  // Shared fields
  const [audience, setAudience] = useState('')
  const [tone, setTone] = useState(TONES[0])

  // Blog-specific
  const [brand, setBrand] = useState('')
  const [keyword, setKeyword] = useState(title)
  const [ctaUrl, setCtaUrl] = useState('')

  // LinkedIn-specific
  const [niche, setNiche] = useState(title)
  const [thesis, setThesis] = useState(
    content.cheat_sheet?.one_sentence_summary ?? ''
  )

  const [extraContext, setExtraContext] = useState('')

  // Separate outputs per mode — pre-populated from cache or auto-blog
  const [blogOutput, setBlogOutput] = useState<string | null>(null)
  const [linkedinOutput, setLinkedinOutput] = useState<string | null>(null)
  const [status, setStatus] = useState<'idle' | 'generating' | 'error'>('idle')
  const [errorMsg, setErrorMsg] = useState('')

  // Load persisted blog/linkedin from cache on mount
  useEffect(() => {
    getBlogCache(itemPath).then(cached => {
      if (cached.blog_post) setBlogOutput(cached.blog_post)
      if (cached.linkedin_post) setLinkedinOutput(cached.linkedin_post)
    })
  }, [itemPath])

  // Pre-populate from auto-blog when it arrives (only if nothing persisted)
  useEffect(() => {
    if (autoBlog?.status === 'ready') {
      if (autoBlog.blog && !blogOutput) setBlogOutput(autoBlog.blog)
      if (autoBlog.linkedin && !linkedinOutput) setLinkedinOutput(autoBlog.linkedin)
    }
  }, [autoBlog?.status, autoBlog?.blog, autoBlog?.linkedin]) // eslint-disable-line

  const currentOutput = postType === 'blog' ? blogOutput : linkedinOutput
  const setCurrentOutput = postType === 'blog' ? setBlogOutput : setLinkedinOutput

  const generate = useCallback(async () => {
    setStatus('generating')
    setCurrentOutput(null)
    setErrorMsg('')
    try {
      const res = await generateBlog({
        item_path: itemPath,
        type: postType,
        format,
        brand,
        audience,
        keyword,
        tone,
        cta_url: ctaUrl,
        niche,
        thesis,
        extra_context: extraContext,
      })
      setCurrentOutput(res.content)
      setStatus('idle')
    } catch (e) {
      setErrorMsg(String(e))
      setStatus('error')
    }
  }, [itemPath, postType, format, brand, audience, keyword, tone, ctaUrl, niche, thesis, extraContext, setCurrentOutput])

  return (
    <div className="flex gap-6 min-h-[520px]">
      {/* ── Left: form ──────────────────────────────────────────────── */}
      <div className="w-72 flex-shrink-0 space-y-4">
        {/* Type selector */}
        <div className="flex rounded-xl overflow-hidden border border-slate-700">
          {(['blog', 'linkedin'] as const).map(t => (
            <button
              key={t}
              onClick={() => setPostType(t)}
              className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-sm font-medium transition-colors ${
                postType === t
                  ? 'bg-amber-500/20 text-amber-400'
                  : 'bg-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              {t === 'blog' ? <FileText size={13} /> : <Linkedin size={13} />}
              {t === 'blog' ? 'Blog Post' : 'LinkedIn'}
            </button>
          ))}
        </div>

        {/* Format selector — blog only */}
        {postType === 'blog' && (
          <div>
            <label className="text-xs text-slate-500 uppercase tracking-widest font-semibold mb-1.5 block">
              Length
            </label>
            <div className="flex gap-1.5">
              {(['short', 'medium', 'long'] as Format[]).map(f => (
                <button
                  key={f}
                  onClick={() => setFormat(f)}
                  className={`flex-1 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                    format === f
                      ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                      : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {f.charAt(0).toUpperCase() + f.slice(1)}
                </button>
              ))}
            </div>
            <p className="text-slate-600 text-xs mt-1">{FORMAT_LABELS[format]}</p>
          </div>
        )}

        {/* Blog-specific fields */}
        {postType === 'blog' && (
          <>
            <Field label="Brand / Author" value={brand} onChange={setBrand} placeholder="e.g. Acme Inc." />
            <Field label="Primary Keyword" value={keyword} onChange={setKeyword} placeholder={title} />
            <Field label="CTA URL" value={ctaUrl} onChange={setCtaUrl} placeholder="https://..." />
          </>
        )}

        {/* LinkedIn-specific fields */}
        {postType === 'linkedin' && (
          <>
            <Field label="Niche / Industry" value={niche} onChange={setNiche} placeholder={title} />
            <LongField label="Core Thesis" value={thesis} onChange={setThesis} placeholder="Your contrarian belief or unique angle…" rows={3} />
          </>
        )}

        {/* Shared fields */}
        <Field label="Target Audience" value={audience} onChange={setAudience} placeholder="e.g. startup founders, developers…" />

        <div>
          <label className="text-xs text-slate-500 uppercase tracking-widest font-semibold mb-1.5 block">Tone</label>
          <select
            value={tone}
            onChange={e => setTone(e.target.value)}
            className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 outline-none focus:border-amber-500/40"
          >
            {TONES.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>

        {/* Extra context — patterns, specific angles, additional info */}
        <LongField
          label="Extra context / patterns"
          value={extraContext}
          onChange={setExtraContext}
          placeholder="Specific patterns, examples, or angles to focus on… (e.g. 'focus on the retry pattern and circuit breaker comparison')"
          rows={3}
        />

        <button
          onClick={generate}
          disabled={status === 'generating'}
          className="w-full py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 disabled:cursor-not-allowed text-black font-bold text-sm transition-colors flex items-center justify-center gap-2"
        >
          {status === 'generating' ? (
            <><Loader2 size={14} className="animate-spin" /> Writing…</>
          ) : (
            `Generate ${postType === 'blog' ? `${format.charAt(0).toUpperCase() + format.slice(1)} Post` : 'LinkedIn Post'}`
          )}
        </button>

        {status === 'generating' && (
          <p className="text-xs text-slate-500 text-center">~30–60 seconds…</p>
        )}
      </div>

      {/* ── Right: output ───────────────────────────────────────────── */}
      <div className="flex-1 min-w-0 flex flex-col">

        {/* Auto-generating notice — shown only when no output yet */}
        {!currentOutput && autoBlog?.status === 'loading' && status === 'idle' && (
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center">
              <div className="w-10 h-10 rounded-full border-4 border-amber-500/15 border-t-amber-500/60 animate-spin mx-auto mb-3" />
              <p className="text-slate-500 text-sm font-medium">Auto-generating blog & LinkedIn post…</p>
              <p className="text-slate-600 text-xs mt-1">Will be ready when you open this tab</p>
            </div>
          </div>
        )}

        {/* Empty state when nothing is generating */}
        {!currentOutput && autoBlog?.status !== 'loading' && status === 'idle' && (
          <div className="flex-1 flex items-center justify-center text-center">
            <p className="text-slate-600 text-sm max-w-xs">
              {postType === 'blog'
                ? 'Customize the form and click Generate, or wait for the auto-generated medium post to appear.'
                : 'Customize the form and click Generate, or wait for the auto-generated LinkedIn post to appear.'}
            </p>
          </div>
        )}

        {/* Manually generating */}
        {status === 'generating' && (
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center">
              <div className="w-10 h-10 rounded-full border-4 border-amber-500/20 border-t-amber-500 animate-spin mx-auto mb-3" />
              <p className="text-slate-400 text-sm">
                {postType === 'blog' ? 'Writing your blog post…' : 'Crafting your LinkedIn post…'}
              </p>
            </div>
          </div>
        )}

        {status === 'error' && (
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center">
              <p className="text-red-400 text-sm mb-3">{errorMsg}</p>
              <button onClick={generate} className="px-4 py-2 rounded-lg bg-slate-700 hover:bg-slate-600 text-sm transition-colors">
                <RefreshCw size={13} className="inline mr-1.5" />Retry
              </button>
            </div>
          </div>
        )}

        {currentOutput && (
          <div className="flex-1 flex flex-col min-h-0">
            {/* Output toolbar */}
            <div className="flex items-center justify-between mb-3 flex-shrink-0">
              <div className="flex items-center gap-2">
                <div className="flex gap-1 bg-slate-800 rounded-lg p-0.5">
                  {(['preview', 'raw'] as const).map(m => (
                    <button
                      key={m}
                      onClick={() => setViewMode(m)}
                      className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                        viewMode === m ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {m === 'preview' ? 'Preview' : 'Markdown'}
                    </button>
                  ))}
                </div>
                {/* Show badge when displaying auto-generated default */}
                {currentOutput === (postType === 'blog' ? autoBlog?.blog : autoBlog?.linkedin) && (
                  <span className="text-xs text-slate-500 bg-slate-800 px-2 py-0.5 rounded-full">
                    auto · medium · conversational
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <CopyButton text={currentOutput} />
                <button
                  onClick={generate}
                  disabled={status === 'generating'}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-sm text-slate-300 hover:text-white transition-colors"
                >
                  <RefreshCw size={12} /> Regenerate
                </button>
              </div>
            </div>

            {/* Content */}
            <div className="flex-1 overflow-y-auto bg-slate-800/50 border border-slate-700/60 rounded-xl p-5">
              {viewMode === 'preview' ? (
                postType === 'linkedin' ? (
                  <LinkedInPreview content={currentOutput} />
                ) : (
                  <MarkdownPreview content={currentOutput} />
                )
              ) : (
                <pre className="text-slate-300 text-sm font-mono leading-relaxed whitespace-pre-wrap break-words">
                  {currentOutput}
                </pre>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

// ── LinkedIn card preview ────────────────────────────────────────────────────
function LinkedInPreview({ content }: { content: string }) {
  const lines = content.split('\n')
  return (
    <div className="bg-slate-900 border border-slate-700 rounded-xl p-5 max-w-lg">
      {/* Fake profile row */}
      <div className="flex items-center gap-3 mb-4">
        <div className="w-10 h-10 rounded-full bg-gradient-to-br from-amber-400 to-amber-600 flex items-center justify-center text-black font-bold text-sm">
          Y
        </div>
        <div>
          <p className="text-white text-sm font-semibold">You</p>
          <p className="text-slate-500 text-xs">LinkedIn · Just now</p>
        </div>
      </div>
      <div className="space-y-2">
        {lines.map((line, i) =>
          line === '' ? (
            <div key={i} className="h-2" />
          ) : (
            <p key={i} className="text-slate-300 text-sm leading-relaxed">
              {inlineParse(line)}
            </p>
          )
        )}
      </div>
      <p className="text-slate-600 text-xs mt-4 text-right">
        {content.length} chars
      </p>
    </div>
  )
}

// ── Tiny form helpers ────────────────────────────────────────────────────────
function Field({
  label, value, onChange, placeholder,
}: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string
}) {
  return (
    <div>
      <label className="text-xs text-slate-500 uppercase tracking-widest font-semibold mb-1.5 block">
        {label}
      </label>
      <input
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-600 outline-none focus:border-amber-500/40 transition-colors"
      />
    </div>
  )
}

function LongField({
  label, value, onChange, placeholder, rows,
}: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string; rows?: number
}) {
  return (
    <div>
      <label className="text-xs text-slate-500 uppercase tracking-widest font-semibold mb-1.5 block">
        {label}
      </label>
      <textarea
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        rows={rows ?? 3}
        className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-600 outline-none focus:border-amber-500/40 resize-none transition-colors leading-relaxed"
      />
    </div>
  )
}
