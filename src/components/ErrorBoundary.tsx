'use client'

import React, { type ReactNode, type ErrorInfo } from 'react'

interface ErrorBoundaryProps {
  children: ReactNode
}

interface ErrorBoundaryState {
  hasError: boolean
  error: Error | null
  info: ErrorInfo | null
}

export default class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  private _onError?: (event: ErrorEvent) => void
  private _onRejection?: (event: PromiseRejectionEvent) => void

  constructor(props: ErrorBoundaryProps) {
    super(props)
    this.state = { hasError: false, error: null, info: null }
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { hasError: true, error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.setState({ info })
    try {
      console.error('App crashed:', error, info)
    } catch { /* noop */ }
  }

  componentDidMount() {
    this._onError = (event: ErrorEvent) => {
      const err = event?.error instanceof Error
        ? event.error
        : new Error(event?.message || String(event))
      const source = event?.filename || 'unknown'
      const lineno = event?.lineno || 0
      const colno = event?.colno || 0
      this.setState({
        hasError: true,
        error: err,
        info: { componentStack: `at ${source}:${lineno}:${colno}` } as ErrorInfo,
      })
    }
    this._onRejection = (event: PromiseRejectionEvent) => {
      const err = event.reason instanceof Error ? event.reason : new Error(String(event.reason))
      // The camera scanner library rejects video.play() when the camera is stopped mid-start; harmless, so don't crash the page.
      if (err.name === 'AbortError' || /play\(\) request was interrupted/i.test(err.message)) { event.preventDefault(); return }
      this.setState({
        hasError: true,
        error: err,
        info: { componentStack: 'Unhandled Promise rejection' } as ErrorInfo,
      })
    }
    window.addEventListener('error', this._onError)
    window.addEventListener('unhandledrejection', this._onRejection)
  }

  componentWillUnmount() {
    if (this._onError) window.removeEventListener('error', this._onError)
    if (this._onRejection) window.removeEventListener('unhandledrejection', this._onRejection)
  }

  render() {
    if (this.state.hasError) {
      const message = this.state.error?.message || 'Unexpected error'
      return (
        <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-emerald-pine via-emerald-800 to-emerald-900 p-6">
          <div className="w-full max-w-md bg-gray-900 rounded-3xl shadow-2xl p-6 border border-red-500/40">
            <h2 className="text-xl font-bold text-red-400 mb-2">Something went wrong</h2>
            <p className="text-sm text-red-200 mb-4 break-words">{message}</p>
            {this.state.error?.stack && (
              <pre className="text-xs text-gray-400 bg-black/30 p-3 rounded-xl overflow-auto max-h-40 mb-2">
                {this.state.error.stack}
              </pre>
            )}
            {this.state.info?.componentStack && (
              <pre className="text-xs text-gray-500 bg-black/20 p-3 rounded-xl overflow-auto max-h-40 mb-4">
                {this.state.info.componentStack}
              </pre>
            )}
            <div className="flex gap-2">
              <button
                className="flex-1 bg-lime-glow text-emerald-pine py-2 rounded-xl font-bold"
                onClick={() => window.location.reload()}
              >
                Retry
              </button>
              <button
                className="flex-1 bg-gray-800 text-white py-2 rounded-xl"
                onClick={() => {
                  try { localStorage.removeItem('poshakh-user') } catch { /* noop */ }
                  window.location.reload()
                }}
              >
                Clear User &amp; Reload
              </button>
            </div>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}
