'use client'

import React, { type ReactNode } from 'react'

interface TabBoundaryProps {
  label: string
  children: ReactNode
}

interface TabBoundaryState {
  hasError: boolean
  error: Error | null
}

export default class TabBoundary extends React.Component<TabBoundaryProps, TabBoundaryState> {
  constructor(props: TabBoundaryProps) {
    super(props)
    this.state = { hasError: false, error: null }
  }

  static getDerivedStateFromError(error: Error): TabBoundaryState {
    return { hasError: true, error }
  }

  componentDidCatch(error: Error) {
    try { console.error(`Tab '${this.props.label}' crashed:`, error) } catch { /* noop */ }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="p-4 rounded-xl bg-red-900/30 border border-red-500/40 text-red-200">
          <div className="font-bold mb-1">{this.props.label} failed</div>
          <div className="text-xs break-words">{this.state.error?.message || 'Unknown error'}</div>
        </div>
      )
    }
    return this.props.children
  }
}
