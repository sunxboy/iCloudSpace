import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { useReducedMotion } from '../../lib/motion'

/** Animate only explicit view changes. The fixed dialog itself never uses layout projection. */
export function ComposerSurface({ view, children }: { view: string; children: ReactNode }) {
  const surface = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null)
  const previous = useRef({ view, height: 0 }), animation = useRef<Animation | null>(null)
  const reduced = useReducedMotion()
  useLayoutEffect(() => {
    const outer = surface.current, inner = content.current
    if (!outer || !inner) return
    const padding = getComputedStyle(outer)
    const nextHeight = inner.getBoundingClientRect().height + parseFloat(padding.paddingTop) + parseFloat(padding.paddingBottom)
    const fromHeight = animation.current ? outer.getBoundingClientRect().height : previous.current.height
    animation.current?.cancel(); animation.current = null
    if (!reduced && previous.current.view !== view && fromHeight > 0 && Math.abs(fromHeight - nextHeight) > 1 && outer.animate) {
      const active = outer.animate([{ height: `${fromHeight}px` }, { height: `${nextHeight}px` }], { duration: 220, easing: 'cubic-bezier(.22,1,.36,1)' })
      animation.current = active
      active.onfinish = () => { if (animation.current === active) animation.current = null }
    }
    previous.current = { view, height: nextHeight }
  }, [view, reduced])
  useLayoutEffect(() => {
    if (!content.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      const padding = getComputedStyle(surface.current!)
      const height = entry.contentRect.height + parseFloat(padding.paddingTop) + parseFloat(padding.paddingBottom)
      // Resizing or revealing controls mid-transition should return to natural layout immediately.
      if (Math.abs(previous.current.height - height) > 1) { animation.current?.cancel(); animation.current = null }
      previous.current.height = height
    })
    observer.observe(content.current)
    return () => { observer.disconnect(); animation.current?.cancel() }
  }, [])
  return <div ref={surface} className="composer-surface"><div ref={content} className="composer">{children}</div></div>
}
