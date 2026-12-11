import { useState, useRef, useEffect, useCallback } from 'react'
import { Send, Loader2, Bot, Trash2, Mic, MicOff, Volume2, VolumeX, Square } from 'lucide-react'
import { askAI, getAskHistory, clearAskHistory } from '../../api'
import type { ChatMessage } from '../../api'

interface Props {
  itemPath: string
  title: string
}

// ── Kokoro TTS (browser-side, via kokoro-js / transformers.js WASM) ───────────

type KokoroTTSInstance = {
  generate: (text: string, opts: { voice: string }) => Promise<{ toBlob: () => Blob }>
  list_voices: () => string[]
}

let _tts: KokoroTTSInstance | null = null
let _ttsLoading = false
let _ttsError = false
let _ttsReadyCbs: Array<() => void> = []

async function loadKokoro(): Promise<KokoroTTSInstance | null> {
  if (_tts) return _tts
  if (_ttsError) return null
  if (_ttsLoading) {
    return new Promise(resolve => {
      _ttsReadyCbs.push(() => resolve(_tts))
    })
  }
  _ttsLoading = true
  try {
    const { KokoroTTS } = await import('kokoro-js')
    const inst = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', {
      dtype: 'q8',
      device: 'wasm',
    })
    _tts = inst as unknown as KokoroTTSInstance
    _ttsReadyCbs.forEach(cb => cb())
    _ttsReadyCbs = []
    return _tts
  } catch (e) {
    console.error('[kokoro]', e)
    _ttsError = true
    _ttsLoading = false
    _ttsReadyCbs.forEach(cb => cb())
    _ttsReadyCbs = []
    return null
  }
}

function cleanForTTS(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, '')
    .replace(/#{1,6}\s/g, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

let _currentAudio: HTMLAudioElement | null = null

function stopCurrentAudio() {
  if (_currentAudio) {
    _currentAudio.pause()
    _currentAudio.src = ''
    _currentAudio = null
  }
}

async function speakKokoro(
  text: string,
  voice: string,
  onEnd: () => void,
  onError: () => void,
) {
  stopCurrentAudio()
  const clean = cleanForTTS(text)
  if (!clean) { onEnd(); return }
  const tts = await loadKokoro()
  if (!tts) { onError(); return }
  try {
    const audio = await tts.generate(clean, { voice })
    const blob = audio.toBlob()
    const url = URL.createObjectURL(blob)
    const el = new Audio(url)
    _currentAudio = el
    el.onended = () => { URL.revokeObjectURL(url); _currentAudio = null; onEnd() }
    el.onerror = () => { URL.revokeObjectURL(url); _currentAudio = null; onError() }
    await el.play()
  } catch {
    onError()
  }
}

// ── Main component ────────────────────────────────────────────────────────────

const VOICES = [
  'af_heart', 'af_bella', 'af_nicole', 'af_sarah', 'af_sky',
  'am_adam', 'am_michael', 'bf_emma', 'bf_isabella', 'bm_george', 'bm_lewis',
]

export function AskAITab({ itemPath, title }: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [loadingHistory, setLoadingHistory] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Voice state
  const [voiceEnabled, setVoiceEnabled] = useState(() =>
    localStorage.getItem('studybot-voice') !== 'off'
  )
  const [selectedVoice, setSelectedVoice] = useState(() =>
    localStorage.getItem('studybot-voice-name') ?? 'af_heart'
  )
  const [ttsStatus, setTtsStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [speaking, setSpeaking] = useState(false)
  const [listening, setListening] = useState(false)

  const bottomRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recognitionRef = useRef<any>(null)

  // Pre-load Kokoro when voice is enabled
  useEffect(() => {
    if (!voiceEnabled) return
    if (_tts) { setTtsStatus('ready'); return }
    if (_ttsError) { setTtsStatus('error'); return }
    setTtsStatus('loading')
    loadKokoro().then(inst => {
      setTtsStatus(inst ? 'ready' : 'error')
    })
  }, [voiceEnabled])

  // Stop speech when switching notes
  useEffect(() => {
    stopCurrentAudio()
    setSpeaking(false)
    setListening(false)
    recognitionRef.current?.abort()
  }, [itemPath])

  // Load saved conversation when note changes
  useEffect(() => {
    setLoadingHistory(true)
    setMessages([])
    setError(null)
    getAskHistory(itemPath)
      .then(history => { setMessages(history); setLoadingHistory(false) })
      .catch(() => setLoadingHistory(false))
  }, [itemPath])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, loading])

  const toggleVoice = () => {
    const next = !voiceEnabled
    setVoiceEnabled(next)
    localStorage.setItem('studybot-voice', next ? 'on' : 'off')
    if (!next) { stopCurrentAudio(); setSpeaking(false) }
    else if (!_tts && !_ttsLoading) {
      setTtsStatus('loading')
      loadKokoro().then(inst => setTtsStatus(inst ? 'ready' : 'error'))
    }
  }

  const stopSpeaking = () => {
    stopCurrentAudio()
    setSpeaking(false)
  }

  const speakMessage = useCallback((text: string) => {
    if (!voiceEnabled) return
    setSpeaking(true)
    speakKokoro(text, selectedVoice, () => setSpeaking(false), () => setSpeaking(false))
  }, [voiceEnabled, selectedVoice])

  const send = async (overrideInput?: string) => {
    const q = (overrideInput ?? input).trim()
    if (!q || loading) return
    setInput('')
    setError(null)
    const newHistory: ChatMessage[] = [...messages, { role: 'user', content: q }]
    setMessages(newHistory)
    setLoading(true)
    try {
      const answer = await askAI(itemPath, q, messages)
      setMessages([...newHistory, { role: 'assistant', content: answer }])
      if (voiceEnabled) speakMessage(answer)
    } catch (e) {
      setError(String(e))
    } finally {
      setLoading(false)
      textareaRef.current?.focus()
    }
  }

  const handleClear = async () => {
    stopCurrentAudio()
    setSpeaking(false)
    await clearAskHistory(itemPath)
    setMessages([])
    setError(null)
  }

  const handleKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() }
  }

  // ── Speech recognition ───────────────────────────────────────────────────
  const startListening = () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any
    const SR = w.SpeechRecognition ?? w.webkitSpeechRecognition
    if (!SR) return

    stopCurrentAudio()
    setSpeaking(false)

    const rec = new SR()
    rec.continuous = false
    rec.interimResults = true
    rec.lang = 'en-US'
    recognitionRef.current = rec

    rec.onstart = () => setListening(true)
    rec.onend = () => setListening(false)
    rec.onerror = () => setListening(false)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    rec.onresult = (e: any) => {
      const transcript = Array.from(e.results as any[])
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .map((r: any) => r[0].transcript)
        .join('')
      setInput(transcript)
      if (e.results[e.results.length - 1].isFinal) {
        setInput('')
        send(transcript)
      }
    }
    rec.start()
  }

  const stopListening = () => {
    recognitionRef.current?.stop()
    setListening(false)
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const w = window as any
  const hasSR = !!(w.SpeechRecognition ?? w.webkitSpeechRecognition)

  return (
    <div className="flex flex-col h-full min-h-[500px]">

      {/* Voice toolbar */}
      <div className="flex items-center gap-2 pb-2 mb-2 border-b border-slate-800/60">
        {voiceEnabled && (
          <select
            value={selectedVoice}
            onChange={e => { setSelectedVoice(e.target.value); localStorage.setItem('studybot-voice-name', e.target.value) }}
            className="text-xs bg-slate-800 border border-slate-700 rounded-lg px-2 py-1 text-slate-400 outline-none focus:border-amber-500/50">
            {VOICES.map(v => <option key={v} value={v}>{v}</option>)}
          </select>
        )}
        {voiceEnabled && ttsStatus === 'loading' && (
          <span className="text-xs text-slate-600 flex items-center gap-1">
            <Loader2 size={10} className="animate-spin" /> Loading Kokoro...
          </span>
        )}
        {voiceEnabled && ttsStatus === 'error' && (
          <span className="text-xs text-red-500/70">TTS failed to load</span>
        )}
        {voiceEnabled && ttsStatus === 'ready' && (
          <span className="text-xs text-emerald-600/60">Kokoro ready</span>
        )}

        <div className="ml-auto flex items-center gap-2">
          {speaking && (
            <button onClick={stopSpeaking}
              className="flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-500/15 text-amber-400 text-xs hover:bg-amber-500/25 transition-colors">
              <Square size={10} className="fill-current" /> Stop
            </button>
          )}
          <button onClick={toggleVoice} title={voiceEnabled ? 'Mute voice' : 'Enable voice'}
            className={`p-1.5 rounded-lg transition-colors ${voiceEnabled ? 'text-amber-400 bg-amber-500/10 hover:bg-amber-500/20' : 'text-slate-600 hover:text-slate-400 hover:bg-slate-800'}`}>
            {voiceEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />}
          </button>
        </div>
      </div>

      {/* Conversation */}
      <div className="flex-1 overflow-y-auto space-y-4 pb-4">

        {loadingHistory && (
          <div className="flex justify-center pt-16">
            <Loader2 size={18} className="animate-spin text-slate-600" />
          </div>
        )}

        {!loadingHistory && messages.length === 0 && (
          <div className="flex flex-col items-center justify-center h-64 text-center px-8">
            <Bot className="text-amber-400/50 mb-4" size={40} />
            <p className="text-slate-300 font-medium mb-1">Ask anything about <span className="text-amber-400">{title}</span></p>
            <p className="text-slate-600 text-sm max-w-sm">
              I have access to all the content - flashcards, quiz, story, memory palace, visual map, mnemonics, and the cheat sheet.
              {voiceEnabled && ttsStatus === 'ready' && hasSR && <span className="block mt-1 text-amber-500/60">Tap the mic to speak your question.</span>}
            </p>
            <div className="mt-5 grid grid-cols-1 gap-2 w-full max-w-sm">
              {[
                'Summarize the key differences',
                'Quiz me on the hardest concepts',
                'Explain the memory palace rooms',
                'What are the most important numbers to remember?',
              ].map(q => (
                <button key={q} onClick={() => { setInput(q); textareaRef.current?.focus() }}
                  className="text-left px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-200 text-sm transition-colors">
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m, i) => (
          <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            {m.role === 'assistant' && (
              <div className="flex-shrink-0 w-7 h-7 rounded-full bg-amber-500/20 flex items-center justify-center mr-2 mt-0.5">
                <Bot size={14} className="text-amber-400" />
              </div>
            )}
            <div className={`max-w-[80%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
              m.role === 'user'
                ? 'bg-amber-500/15 border border-amber-500/20 text-amber-100 rounded-br-sm'
                : 'bg-slate-800 border border-slate-700 text-slate-200 rounded-bl-sm'
            }`}>
              {m.role === 'assistant' ? <MarkdownText text={m.content} /> : m.content}
              {m.role === 'assistant' && voiceEnabled && ttsStatus === 'ready' && (
                <button onClick={() => speakMessage(m.content)}
                  className="mt-2 flex items-center gap-1 text-xs text-slate-600 hover:text-amber-400 transition-colors"
                  title="Read aloud">
                  <Volume2 size={11} /> Read aloud
                </button>
              )}
            </div>
          </div>
        ))}

        {loading && (
          <div className="flex justify-start">
            <div className="flex-shrink-0 w-7 h-7 rounded-full bg-amber-500/20 flex items-center justify-center mr-2 mt-0.5">
              <Bot size={14} className="text-amber-400" />
            </div>
            <div className="bg-slate-800 border border-slate-700 rounded-2xl rounded-bl-sm px-4 py-3">
              <Loader2 size={16} className="animate-spin text-amber-400" />
            </div>
          </div>
        )}

        {error && <p className="text-red-400 text-xs text-center">{error}</p>}
        <div ref={bottomRef} />
      </div>

      {/* Input */}
      <div className="pt-4 border-t border-slate-800 flex gap-2 items-end">
        {hasSR && (
          <button onClick={listening ? stopListening : startListening}
            title={listening ? 'Stop listening' : 'Speak your question'}
            className={`flex-shrink-0 w-10 h-10 rounded-xl flex items-center justify-center transition-colors ${
              listening
                ? 'bg-red-500/20 text-red-400 animate-pulse'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-500 hover:text-amber-400'
            }`}>
            {listening ? <MicOff size={16} /> : <Mic size={16} />}
          </button>
        )}
        <textarea
          ref={textareaRef}
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={handleKey}
          placeholder={listening ? 'Listening...' : 'Ask anything... (Enter to send, Shift+Enter for new line)'}
          rows={2}
          className="flex-1 bg-slate-800 border border-slate-700 rounded-xl px-4 py-3 text-sm text-slate-200 placeholder-slate-600 outline-none focus:border-amber-500/50 resize-none transition-colors"
        />
        <button onClick={() => send()}
          disabled={!input.trim() || loading}
          className="flex-shrink-0 w-10 h-10 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center transition-colors">
          <Send size={16} className="text-black" />
        </button>
        {messages.length > 0 && !loading && (
          <button onClick={handleClear} title="Clear conversation"
            className="flex-shrink-0 w-10 h-10 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-500 hover:text-red-400 flex items-center justify-center transition-colors">
            <Trash2 size={15} />
          </button>
        )}
      </div>
    </div>
  )
}

// ── Markdown renderer ─────────────────────────────────────────────────────────
function MarkdownText({ text }: { text: string }) {
  const lines = text.split('\n')
  return (
    <div className="space-y-1">
      {lines.map((line, i) => {
        if (line.startsWith('- ') || line.startsWith('* '))
          return <div key={i} className="flex gap-2"><span className="text-amber-400 flex-shrink-0">•</span><span>{renderInline(line.slice(2))}</span></div>
        if (line.startsWith('### ')) return <p key={i} className="font-bold text-white mt-2">{renderInline(line.slice(4))}</p>
        if (line.startsWith('## '))  return <p key={i} className="font-bold text-white text-base mt-2">{renderInline(line.slice(3))}</p>
        if (line.startsWith('# '))   return <p key={i} className="font-bold text-white text-lg mt-2">{renderInline(line.slice(2))}</p>
        if (line === '') return <div key={i} className="h-1" />
        return <p key={i}>{renderInline(line)}</p>
      })}
    </div>
  )
}

function renderInline(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={i} className="text-white font-semibold">{part.slice(2, -2)}</strong>
    if (part.startsWith('`') && part.endsWith('`')) return <code key={i} className="bg-slate-700 text-amber-300 px-1 rounded text-xs">{part.slice(1, -1)}</code>
    return part
  })
}
