import type { PanelBinding, PanelProfile } from './panelsModel'

/** Shared by the two applications' real record controls. Contains no helper or credentials. */
export function showOnDisplay(role: PanelProfile, binding: Omit<PanelBinding, 'role'>): void {
  window.dispatchEvent(new CustomEvent('xsuite:show-on-display', { detail: { role, binding: { ...binding, role } } }))
}
