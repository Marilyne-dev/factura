"use client"

import { useState, useEffect } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import './dashboard.css'

const NAV_ITEMS = [
  {
    href: '/dashboard',
    label: 'Tableau de bord',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M5 20v-7" /><path d="M11 20V5" /><path d="M17 20v-10" /><path d="M3 21h18" />
      </svg>
    ),
  },
  {
    href: '/clients',
    label: 'Clients',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="9" cy="8" r="3.5" /><path d="M3 20c0-3.5 3-5.5 6-5.5s6 2 6 5.5" /><path d="M16 11a3 3 0 1 0 0-6" /><path d="M21 20c0-2.8-1.8-4.6-4.2-5.2" />
      </svg>
    ),
  },
  {
    href: '/invoices',
    label: 'Factures',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M7 3h7l5 5v13H7z" /><path d="M14 3v5h5" /><path d="M10 13h6" /><path d="M10 17h6" />
      </svg>
    ),
  },
  {
    href: '/settings/profile',
    label: 'Profil entreprise',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="4" y="3" width="16" height="18" rx="2" /><path d="M9 8h2" /><path d="M13 8h2" /><path d="M9 12h2" /><path d="M13 12h2" /><path d="M10 21v-4h4v4" />
      </svg>
    ),
  },
  {
    href: '/settings/integrations',
    label: 'Intégrations',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 22v-5" /><path d="M9 8V2" /><path d="M15 8V2" /><path d="M18 8v5a6 6 0 0 1-12 0V8z" />
      </svg>
    ),
  },
]

export default function DashboardLayout({ children }) {
  const pathname = usePathname()
  const router = useRouter()
  const [user, setUser] = useState(null)
  const [checking, setChecking] = useState(true)
  const [menuOpen, setMenuOpen] = useState(false)

  useEffect(() => {
    let mounted = true

    const checkSession = async () => {
      const { data: { session } } = await supabase.auth.getSession()
      if (!mounted) return

      if (!session) {
        router.replace('/login')
        return
      }
      setUser(session.user)
      setChecking(false)
    }

    checkSession()

    // Redirection automatique si la session expire (US-002, règle métier)
    const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || !session) {
        router.replace('/login')
      }
    })

    return () => {
      mounted = false
      authListener?.subscription?.unsubscribe()
    }
  }, [router])

  const handleLogout = async () => {
    await supabase.auth.signOut()
    router.replace('/login')
  }

  if (checking) {
    return (
      <div className="dash-loading">
        <div className="dash-loading-mark">
          <span className="nf">F</span>actura
        </div>
      </div>
    )
  }

  const initials = (user?.email || '?').charAt(0).toUpperCase()

  return (
    <div className="dash-shell">
      {/* Overlay mobile */}
      {menuOpen && <div className="dash-overlay" onClick={() => setMenuOpen(false)} />}

      <aside className={`dash-sidebar ${menuOpen ? 'open' : ''}`}>
        <div className="dash-sidebar-top">
          <Link href="/dashboard" className="dash-logo">
            <span className="nf">F</span>actura
          </Link>
        </div>

        <nav className="dash-nav">
          {NAV_ITEMS.map((item) => {
            const active = pathname === item.href || pathname?.startsWith(item.href + '/')
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`dash-nav-item ${active ? 'active' : ''}`}
                onClick={() => setMenuOpen(false)}
              >
                <span className="dash-nav-icon">{item.icon}</span>
                <span>{item.label}</span>
              </Link>
            )
          })}
        </nav>

        <div className="dash-sidebar-bottom">
          <Link href="/invoices/new" className="dash-cta">
            + Nouvelle facture
          </Link>

          <div className="dash-user">
            <div className="dash-user-avatar">{initials}</div>
            <div className="dash-user-info">
              <div className="dash-user-email">{user?.email}</div>
              <button className="dash-logout" onClick={handleLogout}>Se déconnecter</button>
            </div>
          </div>
        </div>
      </aside>

      <div className="dash-main-wrap">
        <header className="dash-topbar">
          <button className="dash-burger" onClick={() => setMenuOpen(true)} aria-label="Ouvrir le menu">
            ☰
          </button>
          <Link href="/dashboard" className="dash-logo dash-logo-mobile">
            <span className="nf">F</span>actura
          </Link>
          <div className="dash-topbar-spacer" />
        </header>

        <main className="dash-main">
          {children}
        </main>
      </div>
    </div>
  )
}