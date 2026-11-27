import { useEffect, useRef, useState, type RefObject } from 'react'

/**
 * 存不下时把焦点放回出问题的那一格。存不下去是在事件处理里判的，焦点要等重画以后才放，所以走副作用：
 * signal 每加一，就把焦点放进这个元素。返回元素的引用和 signal。
 */
export function useFocusSignal<T extends HTMLElement>(): [RefObject<T>, () => void] {
  const ref: RefObject<T> = useRef<T>(null)
  const [signal, setSignal] = useState(0)
  useEffect(() => { if (signal) ref.current?.focus() }, [signal])
  return [ref, () => { setSignal((count) => count + 1) }]
}
