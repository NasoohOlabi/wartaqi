import { ArrowLeft } from 'lucide-react'
import type { WorkspaceBack } from './WorkspaceNavigation'

export function WorkspaceBackButton({ label, onClick }: WorkspaceBack) {
  return (
    <button
      type="button"
      className="icon-button workspace-page-back workspace-page-back-icon"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <ArrowLeft className="icon-directional" size={20} aria-hidden="true" focusable="false" />
    </button>
  )
}
