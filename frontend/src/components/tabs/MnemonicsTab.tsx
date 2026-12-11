import type { Mnemonic } from '../../types'

function AcronymCard({ m }: { m: Mnemonic }) {
  const words = m.expansion?.split(' ') ?? []
  const letters = (m.acronym ?? '').toUpperCase()

  return (
    <div className="bg-slate-800 border border-slate-700 rounded-xl p-6">
      <div className="text-5xl font-black text-amber-400 tracking-[0.15em] mb-5">
        {m.acronym}
      </div>
      <div className="text-slate-300 text-base leading-loose mb-4">
        {words.map((word, wi) => {
          const first = word[0] ?? ''
          const rest = word.slice(1)
          const isKey = letters.includes(first.toUpperCase())
          return (
            <span key={wi}>
              {wi > 0 && ' '}
              <span className={isKey ? 'text-amber-400 font-bold' : ''}>{first}</span>
              {rest}
            </span>
          )
        })}
      </div>
      <div className="text-xs text-slate-500 border-t border-slate-700 pt-3">
        Helps remember:{' '}
        <span className="text-slate-400">{m.for_concept}</span>
      </div>
    </div>
  )
}

function PhraseCard({ m }: { m: Mnemonic }) {
  return (
    <div className="bg-blue-500/10 border border-blue-500/20 rounded-xl p-6">
      <p className="text-blue-300 text-xl font-semibold italic mb-3">
        &ldquo;{m.phrase}&rdquo;
      </p>
      <div className="text-xs text-slate-500 border-t border-blue-500/10 pt-3">
        Helps remember:{' '}
        <span className="text-slate-400">{m.for_concept}</span>
      </div>
    </div>
  )
}

export function MnemonicsTab({ mnemonics }: { mnemonics: Mnemonic[] }) {
  const acronyms = mnemonics.filter(m => m.type === 'acronym')
  const phrases = mnemonics.filter(m => m.type === 'phrase')

  return (
    <div className="max-w-2xl mx-auto space-y-8">
      {acronyms.length > 0 && (
        <section>
          <h3 className="text-xs font-bold uppercase tracking-widest text-slate-500 mb-3">
            Acronyms
          </h3>
          <div className="space-y-4">
            {acronyms.map((m, i) => (
              <AcronymCard key={i} m={m} />
            ))}
          </div>
        </section>
      )}

      {phrases.length > 0 && (
        <section>
          <h3 className="text-xs font-bold uppercase tracking-widest text-slate-500 mb-3">
            Phrase Mnemonics
          </h3>
          <div className="space-y-4">
            {phrases.map((m, i) => (
              <PhraseCard key={i} m={m} />
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
