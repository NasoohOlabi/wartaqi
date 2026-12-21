import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { Pencil, Trash2, UserRound } from 'lucide-react'
import { useLanguage } from './useLanguage'
import { returnToParent } from './queryState'
import type { Profile } from './ProfileMenu'
import { WorkspaceNavigation } from './WorkspaceNavigation'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import { InitialPasswordForm, InvitationProfileForm } from './InvitationProfile'
import { ProfilePhotoEditor } from './ProfilePhotoEditor'
import {
  decodeCurrentProfilePhoto,
  decodeProfilePhotoFile,
  profilePhotoTypes,
} from './profilePhotoCrop'
import './profileSettings.css'

export function ProfileSettings({
  profile,
  signOut,
  role,
}: {
  profile: Profile
  signOut: () => void
  role: 'administrator' | 'teacher' | 'student'
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const temporaryPasswordLogin = profile.temporaryPasswordLogin
  const setInitialPassword = temporaryPasswordLogin?.changePassword ?? profile.setPassword
  const [name, setName] = useState(profile.name)
  const [image, setImage] = useState(profile.image)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [passwordChanged, setPasswordChanged] = useState(false)
  const [busy, setBusy] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [failedImage, setFailedImage] = useState<string | null>(null)
  const [editor, setEditor] = useState<{ bitmap: ImageBitmap; trigger: HTMLElement } | null>(null)
  const photoRequest = useRef<AbortController | null>(null)
  const photoSource = useRef<ImageBitmap | null>(null)
  useEffect(
    () => () => {
      photoRequest.current?.abort()
      photoSource.current?.close()
    },
    [],
  )
  function closeEditor() {
    photoSource.current?.close()
    photoSource.current = null
    setEditor(null)
  }
  async function openEditor(source: File | string, trigger: HTMLElement) {
    photoRequest.current?.abort()
    const request = new AbortController()
    photoRequest.current = request
    setError('')
    setPreparing(true)
    try {
      const bitmap =
        typeof source === 'string'
          ? await decodeCurrentProfilePhoto(source, request.signal)
          : await decodeProfilePhotoFile(source)
      if (request.signal.aborted) {
        bitmap.close()
        return
      }
      photoSource.current = bitmap
      setEditor({ bitmap, trigger })
    } catch {
      if (!request.signal.aborted) {
        setSaved(false)
        setError(
          typeof source === 'string'
            ? ar
              ? 'تعذر تعديل هذه الصورة. اختر صورة جديدة أو التقطها.'
              : 'This photo could not be edited. Choose or take a new photo.'
            : ar
              ? 'اختر صورة PNG أو JPEG أو WebP بحجم لا يتجاوز ٨ ميغابايت.'
              : 'Choose a PNG, JPEG or WebP image up to 8 MB.',
        )
      }
    } finally {
      if (!request.signal.aborted) {
        photoRequest.current = null
        setPreparing(false)
      }
    }
  }
  function selectImage({ currentTarget }: ChangeEvent<HTMLInputElement>) {
    const file = currentTarget.files?.[0]
    currentTarget.value = ''
    if (file && !busy && !editor) void openEditor(file, currentTarget)
  }
  const editLabel = ar ? 'تعديل الصورة' : 'Edit photo'
  const removeLabel = ar ? 'إزالة الصورة' : 'Remove photo'
  const form = (
    <div className="profile-settings">
      {setInitialPassword && (
        <InitialPasswordForm
          phone={temporaryPasswordLogin?.phone ?? profile.invitation?.verifiedPhone ?? null}
          mode={temporaryPasswordLogin ? 'replace' : 'create'}
          changePassword={async (password) => {
            await setInitialPassword(password)
            setPasswordChanged(true)
          }}
        />
      )}
      {passwordChanged && <p role="status">{ar ? 'تم تغيير كلمة المرور.' : 'Password changed.'}</p>}
      <form
        className="panel"
        aria-labelledby="profile-appearance-title"
        onSubmit={async (event) => {
          event.preventDefault()
          if (busy || preparing || editor) return
          setBusy(true)
          setError('')
          setSaved(false)
          try {
            await profile.update(name.trim(), image === profile.image ? undefined : image)
            setSaved(true)
          } catch {
            setError(
              ar
                ? 'تعذر حفظ الملف الشخصي. حاول مرة أخرى.'
                : 'Could not save your profile. Please try again.',
            )
          } finally {
            setBusy(false)
          }
        }}
      >
        <h2 id="profile-appearance-title">{ar ? 'الاسم والصورة' : 'Name and photo'}</h2>
        <div className="profile-photo-row">
          <div className="profile-photo">
            {image && image !== failedImage ? (
              <img src={image} alt="" onError={() => setFailedImage(image)} />
            ) : (
              <UserRound size={36} aria-hidden="true" />
            )}
          </div>
          <div>
            <label className="secondary profile-upload">
              {ar ? 'اختيار صورة' : 'Choose photo'}
              <input
                disabled={busy}
                type="file"
                accept={profilePhotoTypes}
                onChange={selectImage}
              />
            </label>
            <label className="secondary profile-upload">
              {ar ? 'التقاط صورة' : 'Take photo'}
              <input
                disabled={busy}
                type="file"
                accept="image/*"
                capture="user"
                onChange={selectImage}
              />
            </label>
            {image && (
              <button
                type="button"
                className="secondary profile-photo-action"
                disabled={busy}
                aria-label={editLabel}
                title={editLabel}
                onClick={(event) => void openEditor(image, event.currentTarget)}
              >
                <Pencil size={18} aria-hidden="true" />
              </button>
            )}
            {(image || preparing) && (
              <button
                type="button"
                className="secondary profile-photo-action"
                disabled={busy}
                aria-label={removeLabel}
                title={removeLabel}
                onClick={() => {
                  photoRequest.current?.abort()
                  photoRequest.current = null
                  setPreparing(false)
                  setImage(null)
                  setError('')
                  setSaved(false)
                }}
              >
                <Trash2 size={18} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        <label>
          {t('Name')}
          <input
            disabled={busy}
            required
            maxLength={120}
            autoComplete="name"
            dir="auto"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              setSaved(false)
            }}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        {saved && <p role="status">{ar ? 'تم حفظ الملف الشخصي.' : 'Profile saved.'}</p>}
        <button
          type="submit"
          className="primary"
          disabled={busy || preparing || !!editor || !name.trim()}
        >
          {busy || preparing ? t('Please wait…') : t('Save changes')}
        </button>
      </form>
      {profile.invitation && profile.updateInvitation && !profile.setPassword && (
        <InvitationProfileForm
          invitation={profile.invitation}
          update={profile.updateInvitation}
          canChangePassword={!temporaryPasswordLogin}
        />
      )}
    </div>
  )
  const back = {
    label:
      role === 'student'
        ? ar
          ? 'العودة إلى حضوري'
          : 'Back to my attendance'
        : ar
          ? 'العودة إلى مساحة العمل'
          : 'Back to workspace',
    onClick: () => returnToParent({ view: 'notebook' }),
  }
  return (
    <div className="workspace">
      <WorkspaceNavigation
        administrator={role === 'administrator'}
        student={role === 'student'}
        profile={profile}
        leave={signOut}
        back={back}
      />
      <main id="main-content" tabIndex={-1} className="workspace-main">
        <WorkspacePageHeader
          title={ar ? 'إعدادات الملف الشخصي' : 'Profile settings'}
          parent={
            <button type="button" className="secondary workspace-page-back" onClick={back.onClick}>
              {back.label}
            </button>
          }
        />
        {form}
        {editor && (
          <ProfilePhotoEditor
            photo={editor.bitmap}
            trigger={editor.trigger}
            ar={ar}
            title={editLabel}
            onCancel={closeEditor}
            onApply={(crop) => {
              setImage(crop)
              setSaved(false)
              closeEditor()
            }}
          />
        )}
      </main>
    </div>
  )
}
