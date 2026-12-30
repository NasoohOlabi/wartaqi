import { Pencil, Save } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { z } from 'zod'
import { teacherSaveInputSchema } from '../shared/invitations'
import type { neonAdminBoardSchema } from '../shared/neon'
import { TableHeader, TableToolbar } from './DataTable'
import { PhoneNumber } from './PhoneNumber'
import { PhoneOwnershipConfirmation } from './PersonAccountAccess'
import { useDataTable } from './useDataTable'
import { usePhoneDraft } from './usePhoneDraft'

type Teacher = z.infer<typeof neonAdminBoardSchema>['teacherDirectory'][number]

export function TeacherDirectory({
  teachers,
  open,
  ar,
  parent,
  actions,
}: {
  teachers: Teacher[]
  open: (teacherId: string) => void
  ar: boolean
  parent: ReactNode
  actions: ReactNode
}) {
  const nameLabel = ar ? 'الاسم' : 'Name'
  const phoneLabel = ar ? 'الهاتف' : 'Phone'
  const statusLabel = ar ? 'حالة المعلم' : 'Teacher status'
  const active = ar ? 'نشط' : 'Active'
  const inactive = ar ? 'غير نشط' : 'Inactive'
  const model = useDataTable('admin-teachers', teachers, [
    { id: 'name', label: nameLabel, value: (teacher) => teacher.name },
    { id: 'phone', label: phoneLabel, value: (teacher) => teacher.phone, filterable: false },
    {
      id: 'status',
      label: statusLabel,
      value: (teacher) => (teacher.active ? active : inactive),
      choices: [active, inactive],
    },
  ])
  return (
    <section className="panel role-section">
      <TableToolbar model={model} actions={actions}>
        <div className="flex min-w-0 items-center gap-2">
          {parent}
          <h1 className="title">{ar ? 'المعلمون' : 'Teachers'}</h1>
        </div>
      </TableToolbar>
      {model.rows.length ? (
        <table className="role-table mobile-record-table teacher-profiles-table">
          <TableHeader model={model} actions />
          <tbody>
            {model.rows.map((teacher) => {
              const edit = ar ? `تعديل معلم: ${teacher.name}` : `Edit teacher: ${teacher.name}`
              return (
                <tr key={teacher.teacherId}>
                  <td data-label={nameLabel}>
                    <bdi>{teacher.name}</bdi>
                  </td>
                  <td data-label={phoneLabel}>
                    {teacher.phone ? <PhoneNumber value={teacher.phone} part="dial" /> : '—'}
                  </td>
                  <td data-label={statusLabel}>{teacher.active ? active : inactive}</td>
                  <td className="teacher-profile-action" data-label={ar ? 'الإجراءات' : 'Actions'}>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={edit}
                      title={edit}
                      onClick={() => open(teacher.teacherId)}
                    >
                      <Pencil size={18} aria-hidden="true" />
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      ) : (
        <p>{ar ? 'لا يوجد معلمون مطابقون.' : 'No matching teachers.'}</p>
      )}
    </section>
  )
}

export function TeacherProfileForm({
  teacher,
  disabled,
  save,
  ar,
}: {
  teacher: Teacher
  disabled: boolean
  save: (path: string, input: unknown) => Promise<boolean>
  ar: boolean
}) {
  const [nameDraft, setNameDraft] = useState<string>()
  const [phone, setPhone] = usePhoneDraft(teacher.phone)
  const [confirmedPhone, setConfirmedPhone] = useState<string>()
  const [invalid, setInvalid] = useState(false)
  const name = nameDraft ?? teacher.name
  const confirmed = confirmedPhone === phone
  const phoneChanged = phone.trim() !== (teacher.phone ?? '').trim()
  const requiresConfirmation = phoneChanged && !!phone.trim()
  const saveLabel = ar ? 'حفظ ملف المعلم' : 'Save teacher profile'

  return (
    <section className="panel role-section">
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (disabled || (requiresConfirmation && !confirmed)) return
          const parsed = teacherSaveInputSchema.safeParse({
            id: teacher.teacherId,
            name,
            ...(phoneChanged ? { phone: phone.trim() || null } : {}),
            ...(requiresConfirmation ? { phoneConfirmed: true } : {}),
          })
          setInvalid(!parsed.success)
          if (parsed.success)
            void save('/api/admin/teachers/save', parsed.data).then((saved) => {
              if (!saved) return
              setNameDraft(undefined)
              setConfirmedPhone(undefined)
            })
        }}
      >
        <fieldset className="role-fields" disabled={disabled}>
          <label>
            {ar ? 'الاسم' : 'Name'}
            <input
              required
              maxLength={100}
              dir="auto"
              value={name}
              onChange={(event) => {
                setNameDraft(event.target.value)
                setInvalid(false)
              }}
            />
          </label>
          <label>
            {ar ? 'الهاتف' : 'Phone'}
            <input
              type="tel"
              dir="ltr"
              maxLength={40}
              value={phone}
              onChange={(event) => {
                setPhone(event.target.value)
                setConfirmedPhone(undefined)
                setInvalid(false)
              }}
            />
          </label>
          {requiresConfirmation && (
            <PhoneOwnershipConfirmation
              ar={ar}
              checked={confirmed}
              onChange={(checked) => setConfirmedPhone(checked ? phone : undefined)}
            />
          )}
          <button
            type="submit"
            className="primary icon-button"
            aria-label={saveLabel}
            title={saveLabel}
            disabled={!name.trim() || (requiresConfirmation && !confirmed)}
          >
            <Save size={18} aria-hidden="true" />
          </button>
        </fieldset>
        {invalid && (
          <p role="alert">
            {ar ? 'تحقّق من الاسم ورقم الهاتف.' : 'Check the name and phone number.'}
          </p>
        )}
      </form>
    </section>
  )
}
