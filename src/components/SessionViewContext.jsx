'use client'

import { createContext, useContext, useEffect, useState } from 'react'
import { createSessionViewCache } from '@/lib/sessionViewCache'

const SessionViewContext = createContext(null)

export function SessionViewProvider({ children }) {
  const [cache] = useState(createSessionViewCache)
  useEffect(() => () => cache.clear(), [cache])
  return <SessionViewContext.Provider value={cache}>{children}</SessionViewContext.Provider>
}

export function useSessionViewCache() {
  return useContext(SessionViewContext)
}
