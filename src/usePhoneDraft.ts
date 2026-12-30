import { useState } from 'react'

export function usePhoneDraft(phone: string | null | undefined) {
  const saved = phone ?? ''
  const [draft, setDraft] = useState({ saved, value: saved })
  if (draft.saved !== saved) setDraft({ saved, value: saved })
  return [
    draft.saved === saved ? draft.value : saved,
    (value: string) => setDraft({ saved, value }),
  ] as const
}
