/**
 * Cloudflare Pages Function: GET /api/config
 * Exposes public Supabase URL and Anon Key from Cloudflare Pages environment variables
 * so the static frontend works with zero build step.
 */
export async function onRequestGet(context) {
  const { env } = context;
  return new Response(
    JSON.stringify({
      supabaseUrl: env.PUBLIC_SUPABASE_URL || '',
      supabaseAnonKey: env.PUBLIC_SUPABASE_ANON_KEY || '',
    }),
    {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      },
    }
  );
}
