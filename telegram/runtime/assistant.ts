import { createHmac, randomBytes } from 'node:crypto'
import {
  redactTelegramTranscript,
  telegramConversationIngestPath,
} from '../../shared/telegram-conversations'

const version = 'wartaq-help-v2'
export function createAssistant(transcript?: { origin: string; secret: string }) {
  const log = (message: string, fields: Record<string, unknown> & { outcome?: string }) => {
    const level = fields.outcome && !['ok', 'sent'].includes(fields.outcome) ? 'warn' : 'info'
    console.info(JSON.stringify({ message, level, promptVersion: version, ...fields }))
  }
  const deliver = async (
    chat: string,
    question: string,
    lang: 'en' | 'ar',
    say: (chat: string, text: string) => Promise<void>,
  ) => {
    const trace = randomBytes(9).toString('base64url')
    const start = performance.now()
    const fields = { trace, model: 'unconfigured', source: 'telegram', language: lang }
    log('assistant_start', fields)
    log('assistant_completion', {
      ...fields,
      elapsedMs: Math.round(performance.now() - start),
      outcome: 'unconfigured',
      finishReason: null,
    })
    const reply =
      lang === 'ar'
        ? 'المساعد غير متاح حالياً. حاول لاحقاً أو اسأل معلّمك.'
        : 'The assistant is unavailable. Try later or ask your teacher.'
    let delivery: 'sent' | 'failed' = 'sent'
    try {
      await say(chat, reply)
    } catch {
      delivery = 'failed'
    }
    log('assistant_fallback', {
      ...fields,
      elapsedMs: Math.round(performance.now() - start),
      outcome: delivery,
    })
    if (transcript) {
      try {
        const response = await fetch(new URL(telegramConversationIngestPath, transcript.origin), {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(3000),
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${transcript.secret}`,
          },
          body: JSON.stringify({
            trace,
            conversationId: createHmac('sha256', transcript.secret)
              .update('wartaqi-telegram-conversation-v1\0')
              .update(chat)
              .digest('hex'),
            question: redactTelegramTranscript(question, 1000),
            reply: redactTelegramTranscript(reply, 3000),
            delivery,
            outcome: 'unconfigured',
            promptVersion: version,
            model: fields.model,
            elapsedMs: Math.round(performance.now() - start),
          }),
        })
        if (!response.ok) throw new Error('transcript rejected')
      } catch {
        log('assistant_transcript', { trace, outcome: 'failed' })
      }
    }
  }
  const reject = (reason: string) => log('assistant_rejection', { reason })
  return { deliver, reject }
}
