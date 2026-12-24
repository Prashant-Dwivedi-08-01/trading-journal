import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

/**
 * Optional local overrides for development without Cloudflare Pages Functions.
 * On Cloudflare Pages, set PUBLIC_SUPABASE_URL and PUBLIC_SUPABASE_ANON_KEY
 * in Pages Environment Variables; /api/config will serve them automatically.
 */
const DEFAULT_SUPABASE_URL = '';
const DEFAULT_SUPABASE_ANON_KEY = '';

let supabaseInstance = null;

/**
 * Initialize and return the singleton Supabase client.
 * @returns {Promise<import('@supabase/supabase-js').SupabaseClient>}
 */
export async function getSupabase() {
  if (supabaseInstance) return supabaseInstance;

  let url = DEFAULT_SUPABASE_URL || window.__SUPABASE_URL__ || '';
  let key = DEFAULT_SUPABASE_ANON_KEY || window.__SUPABASE_ANON_KEY__ || '';

  if (!url || !key) {
    try {
      const res = await fetch('/api/config', { cache: 'no-store' });
      if (res.ok) {
        const cfg = await res.json();
        url = cfg.supabaseUrl || url;
        key = cfg.supabaseAnonKey || key;
      }
    } catch {
      // Ignore if running statically without Functions
    }
  }

  if (!url || !key) {
    throw new Error(
      'Supabase configuration is missing. Set PUBLIC_SUPABASE_URL and PUBLIC_SUPABASE_ANON_KEY in Cloudflare Pages environment variables (or public/js/config.js).'
    );
  }

  supabaseInstance = createClient(url, key, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
    },
  });

  return supabaseInstance;
}
