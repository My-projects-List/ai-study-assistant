import { useState } from 'react'
import type { MemoryPalace } from '../../types'
import { MapPin, Eye, Sparkles } from 'lucide-react'

export function MemoryPalaceTab({ data }: { data: MemoryPalace }) {
  const [active, setActive] = useState(0)
  const room = data.rooms[active]

  return (
    <div className="max-w-3xl mx-auto">
      {/* Location banner */}
      <div className="bg-purple-500/10 border border-purple-500/20 rounded-xl p-4 mb-6 flex items-start gap-3">
        <MapPin className="text-purple-400 flex-shrink-0 mt-0.5" size={16} />
        <div>
          <p className="text-xs text-purple-400 uppercase tracking-widest font-semibold mb-1">
            Your Memory Palace
          </p>
          <p className="text-slate-300 leading-relaxed text-sm">{data.location}</p>
        </div>
      </div>

      {/* Room selector */}
      <div className="flex gap-2 mb-5 overflow-x-auto scrollbar-hide">
        {data.rooms.map((r, i) => (
          <button
            key={i}
            onClick={() => setActive(i)}
            className={`flex-shrink-0 px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              active === i
                ? 'bg-purple-500/15 text-purple-300 border border-purple-500/25'
                : 'bg-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            {i + 1}. {r.name}
          </button>
        ))}
      </div>

      {room && (
        <div className="space-y-4">
          <div className="bg-slate-800 rounded-xl p-5">
            <h3 className="font-bold text-white text-lg mb-4">{room.name}</h3>

            <div className="grid md:grid-cols-2 gap-4">
              {/* Sensory anchor */}
              <div className="bg-slate-700/50 rounded-lg p-4">
                <div className="flex items-center gap-2 mb-2">
                  <Eye className="text-blue-400" size={14} />
                  <span className="text-xs text-blue-400 uppercase tracking-widest font-semibold">
                    Sensory Anchor
                  </span>
                </div>
                <p className="text-slate-300 text-sm leading-relaxed">{room.anchor}</p>
              </div>

              {/* Absurd element */}
              <div className="bg-purple-500/10 border border-purple-500/15 rounded-lg p-4">
                <div className="flex items-center gap-2 mb-2">
                  <Sparkles className="text-purple-400" size={14} />
                  <span className="text-xs text-purple-400 uppercase tracking-widest font-semibold">
                    Remember This
                  </span>
                </div>
                <p className="text-purple-200 text-sm leading-relaxed">{room.absurd_element}</p>
              </div>
            </div>

            {/* Concepts */}
            <div className="mt-4">
              <p className="text-xs text-slate-500 uppercase tracking-widest font-semibold mb-2">
                Concepts Stored Here
              </p>
              <div className="flex flex-wrap gap-2">
                {room.concepts.map((c, i) => (
                  <span
                    key={i}
                    className="px-3 py-1 bg-amber-500/10 border border-amber-500/20 text-amber-300 text-sm rounded-full"
                  >
                    {c}
                  </span>
                ))}
              </div>
            </div>
          </div>

          {/* Walk path */}
          <div className="flex items-center justify-center gap-0">
            {data.rooms.map((_, i) => (
              <div key={i} className="flex items-center">
                <button
                  onClick={() => setActive(i)}
                  className={`w-8 h-8 rounded-full border-2 flex items-center justify-center text-xs font-bold transition-all ${
                    i === active
                      ? 'border-purple-400 bg-purple-400/20 text-purple-300'
                      : 'border-slate-600 text-slate-500 hover:border-slate-400'
                  }`}
                >
                  {i + 1}
                </button>
                {i < data.rooms.length - 1 && (
                  <div className="w-6 h-0.5 bg-slate-700" />
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
