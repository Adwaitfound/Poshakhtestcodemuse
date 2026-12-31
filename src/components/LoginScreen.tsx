'use client'

import React, { useState } from 'react'
import { useAuth } from '@/context/AuthProvider'
import HardRefreshButton from './HardRefreshButton'

export default function LoginScreen() {
  const { login } = useAuth()
  const [name, setName] = useState('')
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      const result = await login(name, pin)
      if (!result.ok) {
        setError(result.message || 'Login failed')
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Login failed')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-emerald-pine via-emerald-800 to-emerald-900 p-4">
      <div className="w-full max-w-sm bg-gray-900 rounded-3xl shadow-2xl p-8">
        <div className="text-center mb-8">
          <div className="w-20 h-20 rounded-3xl mx-auto mb-4 shadow-lg overflow-hidden bg-white flex items-center justify-center">
            <img src="/poshakh-logo.png" alt="Poshakh" className="w-full h-full object-contain" />
          </div>
          <h1 className="text-3xl font-extrabold text-emerald-pine mb-2">Poshakh Manager</h1>
          <p className="text-gray-500 text-sm">Stock &amp; Production Tracking</p>
        </div>
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div className="bg-red-50 border-2 border-red-200 rounded-xl p-3 text-sm text-red-700">
              {error}
            </div>
          )}
          <div>
            <label className="text-xs font-bold text-gray-500 uppercase block mb-2">Name or Username</label>
            <input
              type="text"
              className="w-full px-4 py-3 border-2 border-gray-200 rounded-2xl focus:border-emerald-pine focus:ring-2 focus:ring-emerald-pine/20 focus:outline-none transition"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="Enter your name or username"
              required
            />
          </div>
            <div>
              <label htmlFor="login-secret" className="text-xs font-bold text-gray-500 uppercase block mb-2">PIN or Password</label>
              <input
                id="login-secret"
                type="password"
                autoComplete="current-password"
                className="w-full px-4 py-3 border-2 border-gray-200 rounded-2xl focus:border-emerald-pine focus:ring-2 focus:ring-emerald-pine/20 focus:outline-none transition tracking-widest text-center text-xl"
                value={pin}
                onChange={e => setPin(e.target.value)}
                placeholder="• • • •"
                maxLength={72}
                required
              />
            </div>
          <button
            type="submit"
            disabled={loading}
            className="w-full bg-gradient-to-r from-lime-glow to-green-tea text-emerald-pine font-bold py-3 rounded-2xl hover:shadow-xl hover:scale-[1.02] transition-all disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
          >
            {loading ? 'Please wait...' : 'Sign In'}
          </button>
        </form>
        <div className="mt-4 text-center">
          <HardRefreshButton className="w-full" />
          <p className="mt-2 text-[11px] text-gray-500">App looking old or stuck? Tap Hard Refresh to load the latest version.</p>
        </div>
      </div>
    </div>
  )
}
