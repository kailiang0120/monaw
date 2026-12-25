import { afterEach, expect, it, vi } from 'vitest'
import { notifyApprovalNeeded } from './approvalNotification'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('notifies only while another window has the focus, without naming the action', () => {
  const created = vi.fn()
  vi.stubGlobal('Notification', Object.assign(function (this: object, ...args: unknown[]) { created(...args) }, { permission: 'granted' }))
  const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  notifyApprovalNeeded('one')
  expect(created).not.toHaveBeenCalled()
  focused.mockReturnValue(false)
  notifyApprovalNeeded('one')
  expect(created).toHaveBeenCalledWith('Monaw needs your approval', { body: 'Open Monaw to review the action.', tag: 'approval-one' })
})
