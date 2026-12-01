// iOS Safari zooms into editable controls whose computed font size is below
// 16px. Keep pinch zoom enabled and change only fields that need correction.
const selector = 'textarea, select, input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="range"]):not([type="hidden"])'

export function preventIosInputZoom(): void {
  if (typeof document === "undefined" || typeof navigator === "undefined") return
  const ios = /iPad|iPhone|iPod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  if (!ios || document.documentElement.dataset.yovibeInputZoomGuard === "true") return
  document.documentElement.dataset.yovibeInputZoomGuard = "true"

  const adjusted = new WeakMap<HTMLElement, { value: string; priority: string }>()
  const fix = (element: Element) => {
    if (!(element instanceof HTMLElement) || !element.matches(selector)) return
    const previous = adjusted.get(element)
    if (previous) {
      // Re-evaluate the current stylesheet on interaction, preserving sizes
      // increased by a responsive layout or user accessibility settings.
      if (element.style.getPropertyValue("font-size") === "16px" && element.style.getPropertyPriority("font-size") === "important") {
        if (previous.value) element.style.setProperty("font-size", previous.value, previous.priority)
        else element.style.removeProperty("font-size")
      }
      adjusted.delete(element)
    }
    const size = Number.parseFloat(window.getComputedStyle(element).fontSize)
    if (Number.isFinite(size) && size < 16) {
      adjusted.set(element, { value: element.style.getPropertyValue("font-size"), priority: element.style.getPropertyPriority("font-size") })
      element.style.setProperty("font-size", "16px", "important")
    }
  }
  const scan = (root: ParentNode) => {
    if (root instanceof Element) fix(root)
    root.querySelectorAll(selector).forEach(fix)
  }
  scan(document)
  // React Native Web creates and replaces controls as screens mount.
  const observer = new MutationObserver((records) => {
    for (const record of records) for (const node of Array.from(record.addedNodes)) {
      if (node instanceof Element) scan(node)
    }
  })
  observer.observe(document.documentElement, { childList: true, subtree: true })
  const beforeFocus = (event: Event) => { if (event.target instanceof Element) fix(event.target) }
  document.addEventListener("pointerdown", beforeFocus, true)
  document.addEventListener("touchstart", beforeFocus, { capture: true, passive: true })
  document.addEventListener("focusin", beforeFocus, true)
}
