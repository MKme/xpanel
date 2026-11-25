import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'

/** Apply a panel's record selection after its normal source has loaded. */
export function usePanelSourceSelection(select: (sourceType: string, sourceId: string) => boolean): void {
  const location = useLocation()
  const handled = useRef('')
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const sourceType = params.get('panelSource') || ''
    const sourceId = params.get('open') || ''
    if (!sourceType || !sourceId || sourceType.length > 64 || sourceId.length > 1200) return
    const request = `${location.key}:${sourceType}:${sourceId}`
    if (handled.current !== request && select(sourceType, sourceId)) handled.current = request
  }, [location.key, location.search, select])
}
