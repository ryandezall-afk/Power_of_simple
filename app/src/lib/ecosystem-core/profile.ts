import { getEcosystemClient, requireEcosystemClient } from './client';
import type { EcosystemProfile, EcosystemProfilePatch } from './types';

export async function getProfile(): Promise<EcosystemProfile | null> {
  const supabase = getEcosystemClient();
  if (!supabase) return null;

  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user?.id;
  if (!userId) return null;

  const { data, error } = await supabase
    .from('profiles')
    .select('id, username, avatar_url, theme_preference, text_size, updated_at')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }
  return (data as EcosystemProfile | null) ?? null;
}

export async function updateProfile(patch: EcosystemProfilePatch): Promise<EcosystemProfile> {
  const supabase = requireEcosystemClient();
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user?.id;
  if (!userId) {
    throw new Error('Sign in to sync profile preferences.');
  }

  const { data, error } = await supabase
    .from('profiles')
    .upsert(
      {
        id: userId,
        ...patch,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'id' }
    )
    .select('id, username, avatar_url, theme_preference, text_size, updated_at')
    .single();

  if (error || !data) {
    throw new Error(error?.message || 'Failed to update profile.');
  }
  return data as EcosystemProfile;
}

/**
 * Convenience helper to push theme_preference and/or text_size to Supabase
 * only when the user is signed in. Safe to call in standalone mode (no-op).
 */
export async function syncPreferences(
  patch: Pick<EcosystemProfilePatch, 'theme_preference' | 'text_size'>
): Promise<EcosystemProfile | null> {
  const supabase = getEcosystemClient();
  if (!supabase) return null;
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session?.user?.id) return null;
  return updateProfile(patch);
}
