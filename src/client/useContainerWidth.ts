import {useEffect, useRef, useState, type RefObject} from 'react'

interface WidthObserver {
  observe(el: Element): void
  disconnect(): void
}

type ObserverCallback = (entries: Array<{contentRect: {width: number}}>) => void

type ObserverCtor = new (callback: ObserverCallback) => WidthObserver

export function widthFlags(width: number): {compact: boolean; narrow: boolean} {
  return {compact: width < 1024, narrow: width < 768}
}

export function useContainerWidth(): {ref: RefObject<HTMLDivElement>; width: number; compact: boolean; narrow: boolean} {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(1280)
  useEffect(() => {
    const RO = (globalThis as {ResizeObserver?: ObserverCtor}).ResizeObserver
    if (typeof RO !== 'function') return
    const observer = new RO(entries => {
      const entry = Array.from(entries).at(0)
      const w = entry?.contentRect.width
      if (w !== undefined && w > 0) {
        setWidth(w)
      }
    })
    const el = ref.current
    if (el !== null) observer.observe(el)
    return () => {
      observer.disconnect()
    }
  }, [])
  return {ref, width, ...widthFlags(width)}
}
