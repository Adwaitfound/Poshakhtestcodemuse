'use client'

import React, { createContext, useContext, useState, useEffect, type ReactNode } from 'react'
import { logLogin } from '@/lib/notificationLogger'
import { setOperationsDataAccess } from '@/lib/supabase'
import { usesOfflineDataBroker } from '@/lib/team-access'

interface UserProfile {
  name: string
  role: 'admin' | 'staff' | 'fc'
  teamRole?: 'manager' | 'staff'
  storeId?: 'fc' | 'br' | 'both'
  teamMemberId?: string
  username?: string
}

interface AuthContextValue {
  userProfile: UserProfile | null
  loading: boolean
  login: (name: string, pin?: string) => Promise<{ ok: boolean; message?: string }>
  logout: () => Promise<void>
  isTransitioning: boolean
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}

/** Logged-in staff name, or undefined outside the provider. */
export function useStaffName(): string | undefined {
  return useContext(AuthContext)?.userProfile?.name || undefined
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null)
  const [loading, setLoading] = useState(true)
  const [isTransitioning, setIsTransitioning] = useState(false)

  useEffect(() => {
    const saved = localStorage.getItem('poshakh-user')
    if (!saved) { setLoading(false); return }
    try {
      const remembered = JSON.parse(saved) as UserProfile
      const signOut = () => {
        setUserProfile(null)
        setOperationsDataAccess(false)
        localStorage.removeItem('poshakh-user')
      }
      // Only an explicit 401 signs the device out. Network or server hiccups keep the
      // remembered login (the server still checks every request), so reopening the app
      // during a blip never throws staff out of an order in progress.
      const keepRemembered = () => {
        if (!remembered?.name || !remembered?.role) { signOut(); return }
        setOperationsDataAccess(usesOfflineDataBroker(remembered))
        setUserProfile(remembered)
      }
      fetch('/api/auth/session', { credentials: 'include', cache: 'no-store' })
        .then(async response => {
          if (response.status === 401) { signOut(); return }
          if (!response.ok) { keepRemembered(); return }
          const data = await response.json() as { user?: UserProfile }
          if (!data.user) { signOut(); return }
          setOperationsDataAccess(usesOfflineDataBroker(data.user))
          setUserProfile(data.user)
          localStorage.setItem('poshakh-user', JSON.stringify(data.user))
        })
        .catch(keepRemembered)
        .finally(() => setLoading(false))
    } catch {
      localStorage.removeItem('poshakh-user')
      setLoading(false)
    }
  }, [])

  // Long-open tabs renew the remembered login; only an explicit 401 signs the device out.
  useEffect(() => {
    if (!userProfile) return
    let lastCheck = Date.now()
    const renew = () => {
      if (Date.now() - lastCheck < 30 * 60 * 1000) return
      lastCheck = Date.now()
      fetch('/api/auth/session', { credentials: 'include', cache: 'no-store' })
        .then(response => {
          if (response.status !== 401) return
          setUserProfile(null)
          setOperationsDataAccess(false)
          localStorage.removeItem('poshakh-user')
        })
        .catch(() => { /* offline: keep the current session */ })
    }
    const timer = window.setInterval(renew, 6 * 60 * 60 * 1000)
    const onVisible = () => { if (document.visibilityState === 'visible') renew() }
    document.addEventListener('visibilitychange', onVisible)
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible) }
  }, [userProfile])

  const login = async (name: string, pin?: string): Promise<{ ok: boolean; message?: string }> => {
    setIsTransitioning(true)
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), pin: pin?.trim() ?? '' }),
      })
      const data = await res.json() as { ok: boolean; message?: string; user?: UserProfile }

      if (!data.ok) {
        return { ok: false, message: data.message || 'Login failed' }
      }

      const user = data.user as UserProfile
      setOperationsDataAccess(usesOfflineDataBroker(user))
      setUserProfile(user)
      localStorage.setItem('poshakh-user', JSON.stringify(user))
      try { await logLogin(user.name) } catch { /* non-critical */ }
      return { ok: true }
    } catch {
      return { ok: false, message: 'Network error. Please try again.' }
    } finally {
      setIsTransitioning(false)
    }
  }

  const logout = async (): Promise<void> => {
    setIsTransitioning(true)
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' })
      setUserProfile(null)
      setOperationsDataAccess(false)
      localStorage.removeItem('poshakh-user')
    } finally {
      setIsTransitioning(false)
    }
  }

  return (
    <AuthContext.Provider value={{ userProfile, loading, login, logout, isTransitioning }}>
      {children}
    </AuthContext.Provider>
  )
}
