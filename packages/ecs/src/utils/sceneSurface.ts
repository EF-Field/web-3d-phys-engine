/**
 * Boundary between 3D scene input and DOM UI overlays: camera gestures must originate on a
 * marked render surface, so panels stacked above the canvas never drive the camera. The
 * surface owner marks its element; input systems test event origins against the mark.
 */

export function markSceneSurface(element: HTMLElement): void {
  element.dataset.sceneSurface = 'true';
  // A touch on the surface is a camera gesture, never the page's scroll or pinch zoom
  element.style.touchAction = 'none';
}

// While the pointer is locked no overlay can be pointed at: every mouse event is the scene's
export function isSceneSurfaceEvent(event: Event): boolean {
  if (document.pointerLockElement) return true;
  return event.target instanceof HTMLElement && event.target.dataset.sceneSurface === 'true';
}

// A key typed into a widget belongs to the widget, never to scene input or a shortcut
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return /INPUT|SELECT|TEXTAREA/.test(target.tagName) || target.isContentEditable;
}
