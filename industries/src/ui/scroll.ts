/** Page-level keyboard shortcut helpers. */

export function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof Element
    && !!target.closest('input, textarea, select, [contenteditable="true"]');
}

function scrollElement(element: Element | null): void {
  if (!(element instanceof HTMLElement)) return;
  if (element.scrollHeight <= element.clientHeight) return;
  element.scrollTo({ top: 0, behavior: 'smooth' });
}

export function scrollPageToTop(): void {
  const modal = document.querySelector<HTMLElement>('.fs-body');
  if (modal) {
    modal.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  const drawer = document.querySelector<HTMLElement>('.drawer-body');
  if (drawer) {
    drawer.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  scrollElement(document.querySelector('.wl-main'));
  scrollElement(document.querySelector('.stocks-main'));
  scrollElement(document.querySelector('.content.wide'));
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
