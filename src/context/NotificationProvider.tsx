'use client'

import React, { createContext, useContext, useState, useCallback, type ReactNode } from 'react'

type NotificationType = 'info' | 'success' | 'error' | 'warning'

interface Notification {
  id: number
  message: string
  type: NotificationType
}

interface NotificationContextValue {
  notifications: Notification[]
  addNotification: (message: string, type?: NotificationType, duration?: number) => number
  removeNotification: (id: number) => void
  notify: {
    success: (msg: string, duration?: number) => number
    error: (msg: string, duration?: number) => number
    info: (msg: string, duration?: number) => number
    warning: (msg: string, duration?: number) => number
  }
}

const NotificationContext = createContext<NotificationContextValue | null>(null)

export function useNotification(): NotificationContextValue {
  const ctx = useContext(NotificationContext)
  if (!ctx) throw new Error('useNotification must be used within NotificationProvider')
  return ctx
}

export function NotificationProvider({ children }: { children: ReactNode }) {
  const [notifications, setNotifications] = useState<Notification[]>([])

  const removeNotification = useCallback((id: number) => {
    setNotifications(prev => prev.filter(n => n.id !== id))
  }, [])

  const addNotification = useCallback((message: string, type: NotificationType = 'info', duration = 4000): number => {
    const id = Date.now()
    const notification: Notification = { id, message, type }
    setNotifications(prev => [...prev, notification])

    if (duration > 0) {
      setTimeout(() => {
        removeNotification(id)
      }, duration)
    }

    return id
  }, [removeNotification])

  const notify = {
    success: (msg: string, duration?: number) => addNotification(msg, 'success', duration),
    error: (msg: string, duration?: number) => addNotification(msg, 'error', duration),
    info: (msg: string, duration?: number) => addNotification(msg, 'info', duration),
    warning: (msg: string, duration?: number) => addNotification(msg, 'warning', duration),
  }

  return (
    <NotificationContext.Provider value={{ addNotification, removeNotification, notify, notifications }}>
      {children}
    </NotificationContext.Provider>
  )
}
