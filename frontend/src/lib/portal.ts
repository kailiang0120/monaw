/** Find the nearest active theme root so portaled overlays inherit theme CSS variables. */
export function getThemePortalContainer(anchor?: Element | null): HTMLElement {
  return (
    anchor?.closest<HTMLElement>('.theme-dark, .theme-light') ??
    document.querySelector<HTMLElement>('.theme-dark, .theme-light') ??
    document.body
  )
}
