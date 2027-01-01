/**
 * Canonical public URLs for the UseAgendeAI application.
 * Tenant portals are routed by slug under the application origin.
 */
export const PUBLIC_APP_URL = "https://useagendeai.vercel.app";

export function getPublicTenantUrl(slug: string): string {
  const normalizedSlug = slug.trim().replace(/^\/+|\/+$/g, "");
  return normalizedSlug
    ? `${PUBLIC_APP_URL}/${encodeURIComponent(normalizedSlug)}`
    : PUBLIC_APP_URL;
}
