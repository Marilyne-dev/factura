import { createHash } from 'node:crypto'
import { supabaseAdmin } from '@/lib/supabase-admin'

export async function consumeRateLimit(scope, identifier, maxRequests, windowSeconds) {
  if (!supabaseAdmin) throw new Error('Rate limiter database client is unavailable.')
  const keyHash = createHash('sha256').update(`${scope}:${identifier}`).digest('hex')
  const { data, error } = await supabaseAdmin.rpc('consume_api_rate_limit', {
    p_key_hash: keyHash,
    p_max_requests: maxRequests,
    p_window_seconds: windowSeconds,
  })
  if (error) throw new Error('Rate limiter database function is unavailable.')
  return data === true
}
