import { useCallback, useEffect, useState } from 'react'
import { currentSessionUsername } from '../../domain/accounts'

/** Track same-tab logout/account swaps as well as cross-tab storage changes. */
export function useDailyKnowledgeAccount() {
  const [username, setUsername] = useState(() => currentSessionUsername())

  useEffect(() => {
    const sync = () => {
      const next = currentSessionUsername()
      setUsername((current) => current === next ? current : next)
    }
    const timer = window.setInterval(sync, 750)
    window.addEventListener('focus', sync)
    window.addEventListener('storage', sync)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', sync)
      window.removeEventListener('storage', sync)
    }
  }, [])

  const stillCurrent = useCallback(() => username === currentSessionUsername(), [username])
  return { username, stillCurrent, sessionMatches: stillCurrent() }
}
