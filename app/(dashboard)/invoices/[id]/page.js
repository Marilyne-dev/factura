"use client"

import { useState, useEffect, useCallback } from 'react'
import { useParams, useRouter } from 'next/navigation'
import Link from 'next/link'
import { supabase } from '@/lib/supabase'
import { formatInvoiceDate, getInvoiceStatus, toDateInputValue } from '@/lib/invoice-utils.mjs'

const PAYMENT_METHODS = [
  'Orange Money',
  'Wave',
  'MTN MoMo',
  'Moov Money',
  'Carte bancaire',
  'Virement bancaire',
  'Espèces',
]

const WA_SEQUENCE = [
  {
    key: 'j3',
    label: 'J+3 · Rappel courtois',
    build: (firstName, num, amount, url) =>
      `Bonjour ${firstName}, j'espère que vous allez bien. Petit rappel concernant la facture ${num} d'un montant de ${amount}. Vous pouvez la consulter et la régler ici : ${url}\n\nMerci et bonne journée.`,
  },
  {
    key: 'j7',
    label: 'J+7 · Relance standard',
    build: (firstName, num, amount, url) =>
      `Bonjour ${firstName}, sauf erreur de ma part, la facture ${num} (${amount}) reste en attente de règlement depuis 7 jours. Lien direct de paiement : ${url}\n\nMerci de me tenir informé.`,
  },
  {
    key: 'j14',
    label: 'J+14 · Relance ferme',
    build: (firstName, num, amount, url) =>
      `Bonjour ${firstName}, la facture ${num} d'un montant de ${amount} accuse maintenant 14 jours de retard. Merci d'effectuer le règlement dès que possible via ce lien : ${url}`,
  },
  {
    key: 'j30',
    label: 'J+30 · Dernier rappel',
    build: (firstName, num, amount, url) =>
      `Bonjour ${firstName}, malgré nos précédents messages, la facture ${num} (${amount}) est toujours impayée après 30 jours. Merci de procéder au règlement sous 48h via : ${url}`,
  },
]

const formatXOF = (amount) =>
  new Intl.NumberFormat('fr-FR').format(Math.round(amount || 0)) + ' XOF'

const STATUS_LABELS = {
  draft: 'Brouillon',
  sent: 'Envoyée',
  overdue: 'En retard',
  paid: 'Payée',
  cancelled: 'Annulée',
}

const STATUS_CLASS = {
  draft: 'st-draft',
  sent: 'st-sent',
  overdue: 'st-overdue',
  paid: 'st-paid',
  cancelled: 'st-cancelled',
}

export default function InvoiceDetailPage() {
  const { id } = useParams()
  const router = useRouter()

  const [invoice, setInvoice] = useState(null)
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [error, setError] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [company, setCompany] = useState(null)
  const [generatingPdf, setGeneratingPdf] = useState(false)
  const [sendingEmail, setSendingEmail] = useState(false)
  const [emailSuccess, setEmailSuccess] = useState(false)
  const [payFormOpen, setPayFormOpen] = useState(false)
  const [paidDate, setPaidDate] = useState(() => toDateInputValue())
  const [paymentMethod, setPaymentMethod] = useState(PAYMENT_METHODS[0])
  const [waOpen, setWaOpen] = useState(false)
  const [waStep, setWaStep] = useState('j3')
  const [waLogged, setWaLogged] = useState(false)

  const load = useCallback(async () => {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) {
      setLoading(false)
      setNotFound(true)
      return
    }

    const [{ data: inv, error: invError }, { data: companyData }] = await Promise.all([
      supabase
        .from('invoices')
        .select('id, invoice_number, status, subtotal, tax_rate, tax_amount, total_amount, issue_date, due_date, notes, sent_at, paid_at, created_at, client_id, payment_token, clients(full_name, company_name, email, whatsapp_number)')
        .eq('id', id)
        .eq('user_id', user.id)
        .maybeSingle(),
      supabase
        .from('companies')
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle(),
    ])

    if (invError || !inv) {
      setNotFound(true)
      setLoading(false)
      return
    }

    const { data: lineItems } = await supabase
      .from('invoice_items')
      .select('id, description, quantity, unit_price, position')
      .eq('invoice_id', id)
      .order('position', { ascending: true })

    setInvoice(inv)
    setCompany(companyData || null)
    setItems(lineItems || [])
    setLoading(false)
  }, [id])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Loads the selected invoice after its route ID is available.
    if (id) void load()
  }, [id, load])

  const updateStatus = async (newStatus, extraPayload = {}) => {
    if (newStatus === 'cancelled' && !window.confirm('Confirmez-vous l’annulation de cette facture ?')) return

    setUpdating(true)
    setError('')

    const payload = { status: newStatus, ...extraPayload }
    if (newStatus === 'sent' && !invoice.sent_at) {
      payload.sent_at = new Date().toISOString()
    }

    let { error: updError } = await supabase
      .from('invoices')
      .update(payload)
      .eq('id', id)

    if (updError && 'payment_method' in payload) {
      const { payment_method: _ignored, ...fallbackPayload } = payload
      ;({ error: updError } = await supabase
        .from('invoices')
        .update(fallbackPayload)
        .eq('id', id))
    }

    if (updError) {
      setError("Impossible de mettre à jour le statut.")
      setUpdating(false)
      return
    }

    setInvoice((prev) => ({ ...prev, ...payload }))
    setPayFormOpen(false)
    setUpdating(false)
  }

  const handleConfirmPayment = async (e) => {
    e.preventDefault()
    if (!paidDate) {
      setError('Sélectionnez une date de paiement.')
      return
    }
    await updateStatus('paid', {
      paid_at: paidDate,
      payment_method: paymentMethod,
    })

    const { data: { user } } = await supabase.auth.getUser()
    if (user) {
      await supabase.from('reminders_log').insert({
        user_id: user.id,
        client_id: invoice.client_id,
        type: 'payment_received',
        status: paymentMethod,
        client_name: invoice.clients?.full_name || 'Client',
        invoice_number: invoice.invoice_number,
        amount: invoice.total_amount,
      })
    }
  }

  const handleCancelPayment = async () => {
    if (!window.confirm('Annuler l’enregistrement du paiement et repasser cette facture en attente ?')) return
    await updateStatus('sent', { paid_at: null, payment_method: null })
  }

  const handleDownloadPdf = async () => {
    setGeneratingPdf(true)
    setError('')
    try {
      const { pdf } = await import('@react-pdf/renderer')
      const { default: InvoicePDF } = await import('@/components/InvoicePDF')

      const blob = await pdf(
        <InvoicePDF
          company={company}
          invoice={invoice}
          client={invoice.clients}
          items={items}
        />
      ).toBlob()

      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${invoice.invoice_number}.pdf`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    } catch (error) {
      console.error(error)
      setError('Impossible de générer le PDF. Réessayez.')
    }
    setGeneratingPdf(false)
  }

  const handleSendEmail = async () => {
    if (!invoice.clients?.email) {
      setError("Ce client n'a pas d'adresse email enregistrée.")
      return
    }

    setSendingEmail(true)
    setError('')
    setEmailSuccess(false)

    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) throw new Error('Votre session a expiré. Reconnectez-vous.')

      const res = await fetch('/api/send-invoice', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          invoiceId: invoice.id,
        }),
      })

      const result = await res.json()

      if (!res.ok) {
        setError(result.error || "Échec de l'envoi de l'email.")
        setSendingEmail(false)
        return
      }

      if (invoice.status === 'draft') {
        const payload = { status: 'sent', sent_at: new Date().toISOString() }
        await supabase.from('invoices').update(payload).eq('id', id)
        setInvoice((prev) => ({ ...prev, ...payload }))
      }

      const { data: { user } } = await supabase.auth.getUser()
      await supabase.from('reminders_log').insert({
        user_id: user.id,
        invoice_id: invoice.id,
        client_id: invoice.client_id,
        type: 'email_sent',
        client_name: invoice.clients.full_name,
        invoice_number: invoice.invoice_number,
        amount: invoice.total_amount,
      })

      setEmailSuccess(true)
      setTimeout(() => setEmailSuccess(false), 4000)
    } catch {
      setError("Une erreur est survenue lors de l'envoi.")
    }

    setSendingEmail(false)
  }

  const getWhatsAppPreview = () => {
    if (!invoice) return ''
    const firstName = invoice.clients?.full_name?.trim().split(/\s+/)[0] || 'Bonjour'
    const paymentUrl = invoice.payment_token && typeof window !== 'undefined'
      ? new URL(`/pay/${encodeURIComponent(invoice.payment_token)}`, window.location.origin).toString()
      : ''
    const step = WA_SEQUENCE.find((s) => s.key === waStep) || WA_SEQUENCE[0]
    return step.build(firstName, invoice.invoice_number, formatXOF(invoice.total_amount), paymentUrl)
  }

  const handleWhatsAppReminder = async () => {
    const phone = String(invoice.clients?.whatsapp_number || '').replace(/\D/g, '').replace(/^00/, '')
    if (!phone) {
      setError('Ajoutez un numéro WhatsApp au format international dans la fiche client.')
      return
    }
    if (!invoice.payment_token) {
      setError('Cette facture ne possède pas de lien de paiement public.')
      return
    }

    const message = getWhatsAppPreview()
    const whatsappUrl = `https://wa.me/${phone}?text=${encodeURIComponent(message)}`
    window.open(whatsappUrl, '_blank', 'noopener,noreferrer')

    const { data: { user } } = await supabase.auth.getUser()
    if (user) {
      await supabase.from('reminders_log').insert({
        user_id: user.id,
        client_id: invoice.client_id,
        type: 'whatsapp_sent',
        status: waStep.toUpperCase(),
        client_name: invoice.clients?.full_name || 'Client',
        invoice_number: invoice.invoice_number,
        amount: invoice.total_amount,
      })
      setWaLogged(true)
      setTimeout(() => setWaLogged(false), 3500)
    }
  }

  const handleDelete = async () => {
    setUpdating(true)
    await supabase.from('invoice_items').delete().eq('invoice_id', id)
    const { error: delError } = await supabase.from('invoices').delete().eq('id', id)

    if (delError) {
      setError("Impossible de supprimer la facture.")
      setUpdating(false)
      return
    }

    router.push('/invoices')
  }

  if (loading) return <div className="ivd-loading">Chargement...</div>

  if (notFound) {
    return (
      <div className="ivd-notfound">
        <style>{INVOICE_DETAIL_CSS}</style>
        <div className="ivd-empty-icon" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="11" cy="11" r="7" />
            <path d="M21 21l-4.35-4.35" />
          </svg>
        </div>
        <h2 className="ivd-notfound-title">Facture introuvable</h2>
        <p className="ivd-notfound-text">Elle a peut-être été supprimée, ou vous n&apos;y avez pas accès.</p>
        <Link href="/invoices" className="ivd-btn-primary">Retour aux factures</Link>
      </div>
    )
  }

  const displayStatus = getInvoiceStatus(invoice)

  return (
    <div className="ivd">
      <style>{INVOICE_DETAIL_CSS}</style>

      <div className="ivd-topbar">
        <Link href="/invoices" className="ivd-back">← Toutes les factures</Link>
      </div>

      <div className="ivd-header">
        <div>
          <div className="ivd-header-top">
            <h1 className="ivd-title">{invoice.invoice_number}</h1>
            <span className={`ivd-badge ${STATUS_CLASS[displayStatus]}`}>
              {STATUS_LABELS[displayStatus] || displayStatus}
            </span>
          </div>
          <p className="ivd-subtitle">
            {invoice.clients?.full_name || <span className="ivd-muted">Client supprimé</span>}
            {invoice.clients?.company_name ? ` — ${invoice.clients.company_name}` : ''}
          </p>
        </div>

        <div className="ivd-actions">
          <button className="ivd-btn-ghost" onClick={handleDownloadPdf} disabled={generatingPdf}>
            {generatingPdf ? 'Génération...' : 'Télécharger PDF'}
          </button>
        </div>
      </div>

      {error && <div className="ivd-error">{error}</div>}
      {emailSuccess && <div className="ivd-success">✓ Email envoyé avec succès à {invoice.clients?.email}</div>}

      <div className="ivd-panel">
        <div className="ivd-panel-title">Émetteur</div>
        {company?.name ? (
          <div className="ivd-issuer">
            <strong>{company.name}</strong>
            {company.address && <span>{company.address}</span>}
            {(company.phone || company.country) && (
              <span>{[company.phone, company.country].filter(Boolean).join(' · ')}</span>
            )}
          </div>
        ) : (
          <div className="ivd-issuer-missing">
            <span>Votre profil entreprise est incomplet et n&apos;apparaît pas encore sur la facture.</span>
            <Link href="/settings/profile" className="ivd-issuer-link">Compléter mon profil →</Link>
          </div>
        )}
      </div>

      <div className="ivd-panel">
        <div className="ivd-meta-grid">
          <div>
            <div className="ivd-meta-label">Date d&apos;émission</div>
            <div className="ivd-meta-value">
              {formatInvoiceDate(invoice.issue_date) || '—'}
            </div>
          </div>
          <div>
            <div className="ivd-meta-label">Date d&apos;échéance</div>
            <div className="ivd-meta-value">
              {formatInvoiceDate(invoice.due_date) || '—'}
            </div>
          </div>
          <div>
            <div className="ivd-meta-label">Créée le</div>
            <div className="ivd-meta-value">
              {new Date(invoice.created_at).toLocaleDateString('fr-FR')}
            </div>
          </div>
          {invoice.sent_at && (
            <div>
              <div className="ivd-meta-label">Envoyée le</div>
              <div className="ivd-meta-value">
                {new Date(invoice.sent_at).toLocaleDateString('fr-FR')}
              </div>
            </div>
          )}
          {invoice.paid_at && (
            <div>
              <div className="ivd-meta-label">Payée le</div>
              <div className="ivd-meta-value">
                {formatInvoiceDate(invoice.paid_at) || '—'}
                {invoice.payment_method ? ` (${invoice.payment_method})` : ''}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="ivd-panel">
        <div className="ivd-panel-title">Lignes d&apos;articles</div>

        <div className="ivd-lines-head">
          <div>Description</div>
          <div>Qté</div>
          <div>Prix unitaire</div>
          <div>Sous-total</div>
        </div>

        {items.length === 0 ? (
          <div className="ivd-no-items">Aucune ligne enregistrée pour cette facture.</div>
        ) : (
          items.map((line) => (
            <div className="ivd-line" key={line.id}>
              <div className="ivd-line-desc">{line.description}</div>
              <div className="ivd-line-num">{line.quantity}</div>
              <div className="ivd-line-num">{formatXOF(line.unit_price)}</div>
              <div className="ivd-line-total">{formatXOF(line.quantity * line.unit_price)}</div>
            </div>
          ))
        )}

        <div className="ivd-totals">
          <div className="ivd-totals-row">
            <span>Sous-total HT</span>
            <span>{formatXOF(invoice.subtotal)}</span>
          </div>
          <div className="ivd-totals-row">
            <span>Taxe ({invoice.tax_rate || 0}%)</span>
            <span>{formatXOF(invoice.tax_amount)}</span>
          </div>
          <div className="ivd-totals-row ivd-totals-final">
            <span>Total TTC</span>
            <span>{formatXOF(invoice.total_amount)}</span>
          </div>
        </div>
      </div>

      {invoice.notes && (
        <div className="ivd-panel">
          <div className="ivd-panel-title">Note</div>
          <p className="ivd-notes">{invoice.notes}</p>
        </div>
      )}

      <div className="ivd-panel">
        <div className="ivd-panel-title">Actions</div>
        <div className="ivd-status-actions">
          <button
            className="ivd-btn-primary"
            disabled={sendingEmail || !invoice.clients?.email}
            onClick={handleSendEmail}
            title={!invoice.clients?.email ? "Ce client n'a pas d'email enregistré" : ''}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="5" width="18" height="14" rx="2" />
              <path d="m3 7 9 6 9-6" />
            </svg>
            {sendingEmail ? 'Envoi...' : 'Envoyer par email'}
          </button>

          {invoice.status === 'draft' && (
            <>
              <a className="ivd-btn-ghost" href={`/invoices/${invoice.id}/edit`}>Modifier le brouillon</a>
              <button className="ivd-btn-ghost" disabled={updating} onClick={() => updateStatus('sent')}>
                Marquer comme envoyée (sans email)
              </button>
            </>
          )}
          {(displayStatus === 'sent' || displayStatus === 'overdue') && (
            <>
              <button
                className="ivd-btn-whatsapp"
                disabled={!invoice.clients?.whatsapp_number || !invoice.payment_token}
                onClick={() => setWaOpen((v) => !v)}
                title={!invoice.clients?.whatsapp_number ? 'Ajoutez un numéro WhatsApp au client' : ''}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 5h16v11H10l-6 4z" />
                  <path d="M8 9.5h8" />
                  <path d="M8 12.5h5" />
                </svg>
                {waOpen ? 'Masquer relances WhatsApp' : 'Relances WhatsApp'}
              </button>
              <button className="ivd-btn-primary" disabled={updating} onClick={() => setPayFormOpen((v) => !v)}>
                Marquer comme payée
              </button>
            </>
          )}
          {displayStatus === 'paid' && (
            <button className="ivd-btn-ghost" disabled={updating} onClick={handleCancelPayment}>
              Annuler le paiement
            </button>
          )}
          {displayStatus !== 'cancelled' && displayStatus !== 'paid' && (
            <button className="ivd-btn-ghost" disabled={updating} onClick={() => updateStatus('cancelled')}>
              Annuler la facture
            </button>
          )}

          {!confirmDelete ? (
            <button className="ivd-btn-danger" disabled={updating} onClick={() => setConfirmDelete(true)}>
              Supprimer
            </button>
          ) : (
            <div className="ivd-confirm-delete">
              <span>Supprimer définitivement ?</span>
              <button className="ivd-btn-danger" disabled={updating} onClick={handleDelete}>
                {updating ? 'Suppression...' : 'Confirmer'}
              </button>
              <button className="ivd-btn-ghost" disabled={updating} onClick={() => setConfirmDelete(false)}>
                Annuler
              </button>
            </div>
          )}
        </div>

        {payFormOpen && (displayStatus === 'sent' || displayStatus === 'overdue') && (
          <form className="ivd-subpanel" onSubmit={handleConfirmPayment}>
            <div className="ivd-subpanel-title">Enregistrer le paiement</div>
            <div className="ivd-pay-grid">
              <label className="ivd-field">
                <span>Date de paiement</span>
                <input
                  type="date"
                  value={paidDate}
                  onChange={(e) => setPaidDate(e.target.value)}
                  required
                />
              </label>
              <label className="ivd-field">
                <span>Moyen de paiement</span>
                <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
                  {PAYMENT_METHODS.map((method) => (
                    <option key={method} value={method}>{method}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="ivd-subpanel-actions">
              <button type="submit" className="ivd-btn-primary" disabled={updating}>
                {updating ? 'Enregistrement...' : 'Confirmer le paiement'}
              </button>
              <button type="button" className="ivd-btn-ghost" onClick={() => setPayFormOpen(false)}>
                Annuler
              </button>
            </div>
          </form>
        )}

        {displayStatus === 'paid' && (
          <p className="ivd-paid-stop">
            Arrêt automatique : cette facture est payée, aucune relance WhatsApp ne sera envoyée.
          </p>
        )}

        {waOpen && (displayStatus === 'sent' || displayStatus === 'overdue') && (
          <div className="ivd-subpanel">
            <div className="ivd-subpanel-title">Séquence de relance WhatsApp</div>
            <div className="ivd-wa-tabs">
              {WA_SEQUENCE.map((step) => (
                <button
                  type="button"
                  key={step.key}
                  className={`ivd-wa-tab ${waStep === step.key ? 'active' : ''}`}
                  onClick={() => setWaStep(step.key)}
                >
                  {step.label}
                </button>
              ))}
            </div>
            <pre className="ivd-wa-preview">{getWhatsAppPreview()}</pre>
            <div className="ivd-subpanel-actions">
              <button type="button" className="ivd-btn-whatsapp" onClick={handleWhatsAppReminder}>
                Ouvrir dans WhatsApp et journaliser
              </button>
              {waLogged && <span className="ivd-wa-logged">Relance enregistrée dans le journal.</span>}
            </div>
          </div>
        )}

        <p className="ivd-hint">
          WhatsApp s&apos;ouvre avec un message prérempli et le lien de paiement. Vérifiez-le puis envoyez-le depuis WhatsApp.
        </p>
      </div>
    </div>
  )
}

const INVOICE_DETAIL_CSS = `
.ivd-loading { color: var(--pierre); font-size: 14px; padding: 40px 0; }

.ivd-topbar { margin-bottom: 16px; }
.ivd-back { font-size: 13px; color: var(--pierre); font-weight: 600; }
.ivd-back:hover { color: var(--forest); }

.ivd-btn-whatsapp {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  border: 1px solid oklch(0.86 0.08 145); border-radius: 10px;
  background: oklch(0.95 0.045 145); color: oklch(0.38 0.12 145);
  padding: 11px 16px; font: 600 13px var(--fb); cursor: pointer;
  transition: background .15s ease, border-color .15s ease;
}
.ivd-btn-whatsapp:hover:not(:disabled) { background: oklch(0.91 0.07 145); border-color: oklch(0.75 0.12 145); }
.ivd-btn-whatsapp:disabled { cursor: not-allowed; opacity: .55; }

.ivd-header {
  display: flex; align-items: flex-start; justify-content: space-between;
  gap: 16px; flex-wrap: wrap; margin-bottom: 24px;
}
.ivd-header-top { display: flex; align-items: center; gap: 12px; margin-bottom: 6px; }
.ivd-title { font-family: var(--fd); font-size: 24px; font-weight: 800; color: var(--nuit); }
.ivd-subtitle { font-size: 14px; color: var(--pierre); }
.ivd-muted { color: var(--pierre); font-style: italic; }

.ivd-badge {
  display: inline-flex; align-items: center; font-size: 11.5px; font-weight: 700;
  padding: 4px 11px; border-radius: 100px;
}
.st-draft { background: var(--brume); color: var(--pierre); }
.st-sent { background: var(--savane); color: var(--forest); }
.st-overdue { background: var(--terra-lt); color: var(--terra); }
.st-paid { background: #DDF3E6; color: #1B7A45; }
.st-cancelled { background: var(--brume); color: var(--pierre); text-decoration: line-through; }

.ivd-actions { display: flex; gap: 10px; }

.ivd-error { background: var(--terra-lt); color: var(--terra); border-radius: 9px; padding: 12px 16px; font-size: 13.5px; margin-bottom: 20px; }
.ivd-success { background: var(--savane); color: var(--forest); border-radius: 9px; padding: 12px 16px; font-size: 13.5px; margin-bottom: 20px; }

.ivd-panel {
  background: var(--white); border: 1px solid var(--border); border-radius: 16px;
  padding: 24px; margin-bottom: 20px; max-width: 780px;
}
.ivd-panel-title { font-family: var(--fd); font-size: 14px; font-weight: 700; color: var(--nuit); margin-bottom: 16px; }

.ivd-meta-grid {
  display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px;
}
.ivd-meta-label { font-size: 11.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .03em; color: var(--pierre); margin-bottom: 4px; }
.ivd-meta-value { font-size: 13.5px; color: var(--nuit); font-family: var(--fm); }

.ivd-lines-head {
  display: grid; grid-template-columns: 1fr 70px 130px 120px; gap: 10px;
  font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .03em;
  color: var(--pierre); margin-bottom: 8px; padding: 0 2px;
}
.ivd-line {
  display: grid; grid-template-columns: 1fr 70px 130px 120px; gap: 10px;
  align-items: center; padding: 10px 0; border-bottom: 1px solid var(--border);
  font-size: 13.5px;
}
.ivd-line:last-of-type { border-bottom: none; }
.ivd-line-num { font-family: var(--fm); text-align: right; }
.ivd-line-total { font-family: var(--fm); font-weight: 600; text-align: right; color: var(--nuit); }
.ivd-no-items { font-size: 13.5px; color: var(--pierre); padding: 16px 0; text-align: center; }

.ivd-totals { margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--border); }
.ivd-totals-row { display: flex; justify-content: space-between; font-size: 13.5px; color: var(--pierre); padding: 6px 0; }
.ivd-totals-final {
  font-family: var(--fd); font-size: 16px; font-weight: 800; color: var(--nuit);
  border-top: 1px solid var(--border); margin-top: 6px; padding-top: 12px;
}

.ivd-notes { font-size: 13.5px; color: var(--nuit); line-height: 1.6; white-space: pre-wrap; }

.ivd-status-actions { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
.ivd-btn-primary {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  background: var(--forest); color: #fff; border: none;
  border-radius: 10px; padding: 11px 20px; font-size: 13px; font-weight: 700;
  cursor: pointer; font-family: var(--fb); transition: filter .15s;
}
.ivd-btn-primary:hover { filter: brightness(1.1); }
.ivd-btn-ghost {
  background: var(--white); border: 1.5px solid var(--border); color: var(--nuit);
  border-radius: 10px; padding: 11px 20px; font-size: 13px; font-weight: 700;
  cursor: pointer; font-family: var(--fb);
}
.ivd-btn-ghost:hover { border-color: var(--forest); color: var(--forest); }
.ivd-btn-danger {
  background: var(--white); border: 1.5px solid var(--terra); color: var(--terra);
  border-radius: 10px; padding: 11px 20px; font-size: 13px; font-weight: 700;
  cursor: pointer; font-family: var(--fb);
}
.ivd-btn-danger:hover { background: var(--terra-lt); }
button:disabled { opacity: .5; cursor: not-allowed; }

.ivd-confirm-delete { display: flex; align-items: center; gap: 10px; font-size: 13px; color: var(--pierre); }

.ivd-hint { font-size: 12px; color: var(--pierre); margin-top: 14px; line-height: 1.5; }

.ivd-notfound {
  max-width: 480px; margin: 60px auto; text-align: center;
}
.ivd-empty-icon {
  display: inline-flex; align-items: center; justify-content: center;
  width: 52px; height: 52px; border-radius: 12px;
  background: var(--white); border: 1px solid var(--border); color: var(--nuit);
  margin-bottom: 14px;
}
.ivd-issuer { display: flex; flex-direction: column; gap: 4px; font-size: 13.5px; color: var(--pierre); }
.ivd-issuer strong { color: var(--nuit); font-size: 14.5px; }
.ivd-issuer-missing { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; font-size: 13.5px; color: var(--pierre); }
.ivd-issuer-link { color: var(--forest); font-weight: 700; }

.ivd-subpanel {
  margin-top: 16px; padding: 18px; border-radius: 12px;
  background: var(--brume); border: 1px solid var(--border);
}
.ivd-subpanel-title { font-family: var(--fd); font-size: 13.5px; font-weight: 700; color: var(--nuit); margin-bottom: 12px; }
.ivd-pay-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 14px; }
.ivd-field { display: flex; flex-direction: column; gap: 6px; font-size: 12.5px; font-weight: 600; color: var(--nuit); }
.ivd-field input, .ivd-field select {
  padding: 9px 12px; border: 1px solid var(--border); border-radius: 8px;
  font-size: 13.5px; font-family: var(--fb); background: var(--white); color: var(--nuit);
}
.ivd-subpanel-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.ivd-paid-stop {
  margin-top: 14px; padding: 10px 14px; border-radius: 8px;
  background: #DDF3E6; color: #1B7A45; font-size: 13px; font-weight: 600;
}
.ivd-wa-tabs { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
.ivd-wa-tab {
  padding: 6px 12px; border-radius: 999px; border: 1px solid var(--border);
  background: var(--white); color: var(--pierre); font-size: 12px; font-weight: 600; cursor: pointer;
}
.ivd-wa-tab.active { background: var(--forest); color: var(--white); border-color: var(--forest); }
.ivd-wa-preview {
  margin: 0 0 12px; padding: 12px; border-radius: 8px;
  background: var(--white); border: 1px solid var(--border);
  font-family: var(--fb); font-size: 13px; line-height: 1.5; color: var(--nuit);
  white-space: pre-wrap;
}
.ivd-wa-logged { font-size: 12.5px; font-weight: 600; color: #1B7A45; }
.ivd-notfound-title { font-family: var(--fd); font-size: 18px; font-weight: 700; margin-bottom: 8px; }
.ivd-notfound-text { font-size: 13.5px; color: var(--pierre); margin-bottom: 22px; line-height: 1.6; }

@media (max-width: 640px) {
  .ivd-meta-grid { grid-template-columns: 1fr 1fr; }
  .ivd-lines-head { display: none; }
  .ivd-line { grid-template-columns: 1fr; gap: 4px; padding: 12px; background: var(--brume); border-radius: 10px; margin-bottom: 8px; border-bottom: none; }
  .ivd-line-num, .ivd-line-total { text-align: left; }
}
`
