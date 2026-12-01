import Link from 'next/link'

export const metadata = {
  title: 'Page introuvable — Factura',
  description: 'Cette adresse n’existe pas ou la page a été déplacée.',
}

export default function NotFound() {
  return (
    <main style={{
      minHeight: '100vh',
      display: 'grid',
      placeItems: 'center',
      padding: '32px 20px',
      background: '#0D1B3E',
      color: '#FFFFFF',
      textAlign: 'center',
      fontFamily: "'Inter', sans-serif",
    }}>
      <div style={{ maxWidth: 460, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 18 }}>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
          <span style={{
            width: 36, height: 36, borderRadius: 8, background: '#FFCC00', color: '#0D1B3E',
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M7 3h7l5 5v13H7z" />
              <path d="M10 14l2 2 3.5-4" />
            </svg>
          </span>
          <span style={{ fontFamily: "'Outfit', sans-serif", fontWeight: 800, fontSize: 22 }}>Factura</span>
        </div>

        <span style={{
          fontSize: 12, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase',
          color: '#FFCC00',
        }}>
          Erreur 404
        </span>

        <h1 style={{ margin: 0, fontFamily: "'Outfit', sans-serif", fontWeight: 800, fontSize: 34, lineHeight: 1.15 }}>
          Page introuvable
        </h1>

        <p style={{ margin: 0, color: '#C9D2EA', fontSize: 16, lineHeight: 1.6 }}>
          Cette adresse n&apos;existe pas ou la page a été déplacée.
        </p>

        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', justifyContent: 'center', marginTop: 8 }}>
          <Link href="/" style={{
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            height: 48, padding: '0 24px', borderRadius: 8,
            background: '#FFCC00', color: '#0D1B3E', fontWeight: 700, fontSize: 15, textDecoration: 'none',
          }}>
            Retour à l&apos;accueil
          </Link>
          <Link href="/dashboard" style={{
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            height: 48, padding: '0 24px', borderRadius: 8,
            border: '2px solid #FFFFFF', color: '#FFFFFF', fontWeight: 600, fontSize: 15, textDecoration: 'none',
          }}>
            Tableau de bord
          </Link>
        </div>
      </div>
    </main>
  )
}
