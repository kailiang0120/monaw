/** Find the nearest active theme root inside body so portaled overlays inherit theme and font CSS. */
export function getThemePortalContainer(anchor?: Element | null): HTMLElement {
  const fromAnchor = anchor?.closest<HTMLElement>('.theme-dark, .theme-light, [data-theme]')
  if (fromAnchor && fromAnchor !== document.documentElement) return fromAnchor
  const inBody = document.body.querySelector<HTMLElement>('.theme-dark, .theme-light, [data-theme]')
  return inBody ?? document.body
}
