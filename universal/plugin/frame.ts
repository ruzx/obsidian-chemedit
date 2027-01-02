/**
 * Live preview puts every drawing into a frame (.cm-embed-block) that belongs to Obsidian and is as wide as the page.
 * A drawing on the left wants a frame as wide as itself. The class is set here, because the CSS way, :has(), is slow.
 * A new block is not on the page yet when it is drawn, so this looks again for about a second.
 */
export function markFrame(el: HTMLElement, left: boolean, tries = 60): void {
  const frame = el.closest(".cm-embed-block");
  if (frame) frame.classList.toggle("chemedit-frame-left", left);
  else if (tries > 0 && !el.isConnected) window.requestAnimationFrame(() => markFrame(el, left, tries - 1));
}
