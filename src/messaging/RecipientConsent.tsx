import { ChevronDown, ShieldCheck } from 'lucide-react'
import { useId, useState } from 'react'
import { purposes, type Contact, type OutreachReceipt, type Purpose } from './outreach'

type Props = {
  ar: boolean
  busy: boolean
  studentName: string
  target: Contact
  purpose: Purpose
  reasons: Record<Purpose, string>
  targetAllowed: boolean
  save: (fields: Record<string, unknown>) => Promise<OutreachReceipt | undefined>
}

export function RecipientConsent({
  ar,
  busy,
  studentName,
  target,
  purpose,
  reasons,
  targetAllowed,
  save,
}: Props) {
  const t = (en: string, arabic: string) => (ar ? arabic : en)
  const [source, setSource] = useState('')
  const [selected, setSelected] = useState(target.purposes)
  const [confirmed, setConfirmed] = useState(false)
  const helpId = useId()
  const canSave = Boolean(source && selected.length && confirmed)
  const saveHelp = !source
    ? t('Choose how you verified permission.', 'اختر طريقة التحقق من الموافقة.')
    : !selected.length
      ? t(
          'Enable at least one approved purpose.',
          'فعّل غرضاً واحداً على الأقل من الأغراض الموافق عليها.',
        )
      : !confirmed
        ? t(
            'Confirm that you verified the recipient and their permission.',
            'أكّد أنك تحققت من المستلم وموافقته.',
          )
        : ''

  return (
    <details className="wa-editor-card wa-consent-card" open={!targetAllowed}>
      <summary>
        <ShieldCheck size={20} aria-hidden="true" />
        <span>{t('Recipient permission', 'موافقة المستلم')}</span>
        <ChevronDown size={18} className="wa-consent-arrow" aria-hidden="true" />
      </summary>
      <form
        className="wa-consent"
        onSubmit={(event) => {
          event.preventDefault()
          if (busy || !canSave) return
          const form = new FormData(event.currentTarget)
          void save({
            source,
            language: form.get('language'),
            purposes: selected,
            previous: target.blocked ? 'renew' : '',
          }).then((result) => {
            if (result) setConfirmed(false)
          })
        }}
      >
        <small>
          {t('Choose the messages', 'حدّد الرسائل التي وافق')} <bdi>{studentName}</bdi>{' '}
          {t('agreed to receive at this WhatsApp number.', 'على تلقّيها عبر واتساب.')}{' '}
          <bdi dir="ltr">{target.phone}</bdi>
        </small>
        <label>
          {t('Verification method', 'طريقة التحقق')}
          <select
            name="source"
            required
            value={source}
            disabled={busy}
            onChange={(event) => setSource(event.target.value)}
          >
            <option value="">{t('Select a verification method', 'اختر طريقة التحقق')}</option>
            <option value="inPerson">{t('In person', 'شخصياً')}</option>
            <option value="phone">{t('Phone call', 'اتصال هاتفي')}</option>
            <option value="written">{t('Written permission', 'موافقة خطية')}</option>
          </select>
        </label>
        <label>
          {t('Preferred language', 'اللغة المفضلة')}
          <select
            name="language"
            disabled={busy}
            defaultValue={target.language || (ar ? 'ar' : 'en')}
          >
            <option value="ar" lang="ar">
              العربية
            </option>
            <option value="en" lang="en">
              English
            </option>
          </select>
        </label>
        <fieldset>
          <legend>{t('Allowed messages', 'الرسائل المسموح بها')}</legend>
          {purposes.map((item) => (
            <label key={item} className="wa-switch">
              <span>{reasons[item]}</span>
              <input
                type="checkbox"
                role="switch"
                name="purpose"
                value={item}
                checked={selected.includes(item)}
                disabled={busy}
                onChange={(event) => {
                  const checked = event.target.checked
                  setSelected((previous) =>
                    checked ? [...previous, item] : previous.filter((value) => value !== item),
                  )
                }}
              />
            </label>
          ))}
        </fieldset>
        {!selected.includes(purpose) && (
          <small>
            {t(
              `Enable “${reasons[purpose]}” only if the recipient agreed to it.`,
              `فعّل «${reasons[purpose]}» فقط إذا وافق المستلم عليه.`,
            )}
          </small>
        )}
        <label className="wa-switch wa-confirm-permission">
          <span>
            {t(
              'I verified the recipient and their permission for the selected purposes, including guardian approval where needed.',
              'تحققت من المستلم وموافقته على الأغراض المحددة وموافقة ولي الأمر عند الحاجة.',
            )}
          </span>
          <input
            type="checkbox"
            role="switch"
            required
            checked={confirmed}
            disabled={busy}
            onChange={(event) => setConfirmed(event.target.checked)}
          />
        </label>
        <button
          type="submit"
          disabled={busy || !canSave}
          className="primary"
          aria-describedby={saveHelp ? helpId : undefined}
        >
          {target.blocked
            ? t('Record fresh opt-in', 'تسجيل موافقة جديدة')
            : t('Save permission', 'حفظ الموافقة')}
        </button>
        {saveHelp && <small id={helpId}>{saveHelp}</small>}
      </form>
    </details>
  )
}
