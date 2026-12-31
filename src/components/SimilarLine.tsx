import { AnswerButton } from '@/components/FullScreen'
import { similarLine, type SimilarFound } from '@/lib/wizard/similarSearch.js'
import { openSimilar, useSimilar } from '@/store/useSimilar'

/**
 * "A search for a person in the water was opened 4 min ago, 1.2 nm from yours":
 * one line with two answers, on the start screen and on an open search. It
 * stops nobody. Whoever shows it holds back a press that was meant for what was
 * there before (hooks/useSettled). `mine`: the search it is said on. `open`: that one runs already.
 */
export function SimilarLine({ mine, found, open = false }: { mine: string; found: SimilarFound; open?: boolean }) {
  return (
    <div
      role="status"
      aria-label="Could be the same search"
      className="flex items-center gap-1.5 rounded-xl border border-amber-400/50 bg-amber-950 py-1 pr-1 pl-2 sm:gap-2 sm:p-2"
    >
      <p className="min-w-0 flex-1 text-xs leading-4 text-amber-100 sm:text-sm sm:leading-5 [@media(max-height:760px)]:leading-[0.9rem]">{similarLine(found)}</p>
      <AnswerButton className="w-[4.75rem] shrink-0 px-1! text-xs! sm:w-auto sm:px-3! sm:text-sm!" onClick={() => openSimilar(found.id, open ? mine : null)}>
        Open that one
      </AnswerButton>
      <AnswerButton className="w-[5.25rem] shrink-0 px-1! text-xs! sm:w-auto sm:px-3! sm:text-sm!" onClick={() => useSimilar.getState().answerAnother(mine, found.id)}>
        This is another one
      </AnswerButton>
    </div>
  )
}
