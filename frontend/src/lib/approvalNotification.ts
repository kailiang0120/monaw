/**
 * Tell the user that Monaw is waiting while they work in another window.
 * The text never says what the action is: notifications can show on a locked screen.
 */
export function notifyApprovalNeeded(ticketId: string) {
  if (document.hasFocus() || !('Notification' in window) || Notification.permission !== 'granted') return
  const notification = new Notification('Monaw needs your approval', {
    body: 'Open Monaw to review the action.',
    tag: `approval-${ticketId}`,
  })
  notification.onclick = () => window.focus()
}
