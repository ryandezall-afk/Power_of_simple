import { getEcosystemClient, requireEcosystemClient } from './client';
import type {
  MusicFavorite,
  MusicPlaylist,
  NocturneBookmark,
  NocturneProgress,
} from './types';

// ============================================================================
// Nocturne (Books / Manga / Audiobooks) Cloud Sync Helpers
// ============================================================================

export async function listNocturneProgress(): Promise<NocturneProgress[]> {
  const supabase = getEcosystemClient();
  if (!supabase) return [];
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user?.id;
  if (!userId) return [];

  const { data, error } = await supabase
    .from('nocturne_progress')
    .select('id, user_id, item_key, media_type, format, percent_complete, current_location, updated_at')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false });

  if (error) throw new Error(error.message);
  return (data as NocturneProgress[]) ?? [];
}

export async function upsertNocturneProgress(input: {
  item_key: string;
  media_type: string;
  format?: string | null;
  percent_complete: number;
  current_location?: string | null;
}): Promise<NocturneProgress | null> {
  const supabase = getEcosystemClient();
  if (!supabase) return null;
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user?.id;
  if (!userId) return null;

  const { data, error } = await supabase
    .from('nocturne_progress')
    .upsert(
      {
        user_id: userId,
        item_key: input.item_key,
        media_type: input.media_type,
        format: input.format ?? null,
        percent_complete: Math.max(0, Math.min(100, input.percent_complete)),
        current_location: input.current_location ?? null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,item_key' }
    )
    .select('id, user_id, item_key, media_type, format, percent_complete, current_location, updated_at')
    .single();

  if (error) throw new Error(error.message);
  return data as NocturneProgress;
}

export async function listNocturneBookmarks(itemKey?: string): Promise<NocturneBookmark[]> {
  const supabase = getEcosystemClient();
  if (!supabase) return [];
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user?.id;
  if (!userId) return [];

  let query = supabase
    .from('nocturne_bookmarks')
    .select('id, user_id, item_key, location, note, created_at')
    .eq('user_id', userId);
  if (itemKey) {
    query = query.eq('item_key', itemKey);
  }
  const { data, error } = await query.order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  return (data as NocturneBookmark[]) ?? [];
}

export async function addNocturneBookmark(input: {
  item_key: string;
  location: string;
  note?: string | null;
}): Promise<NocturneBookmark> {
  const supabase = requireEcosystemClient();
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user?.id;
  if (!userId) throw new Error('Sign in to sync bookmarks.');

  const { data, error } = await supabase
    .from('nocturne_bookmarks')
    .insert({
      user_id: userId,
      item_key: input.item_key,
      location: input.location,
      note: input.note ?? null,
    })
    .select('id, user_id, item_key, location, note, created_at')
    .single();

  if (error || !data) throw new Error(error?.message || 'Failed to add bookmark.');
  return data as NocturneBookmark;
}

export async function deleteNocturneBookmark(bookmarkId: string): Promise<void> {
  const supabase = requireEcosystemClient();
  const { error } = await supabase.from('nocturne_bookmarks').delete().eq('id', bookmarkId);
  if (error) throw new Error(error.message);
}

// ============================================================================
// Music App Cloud Sync Helpers
// ============================================================================

export async function listMusicPlaylists(): Promise<MusicPlaylist[]> {
  const supabase = getEcosystemClient();
  if (!supabase) return [];
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user?.id;
  if (!userId) return [];

  const { data, error } = await supabase
    .from('music_playlists')
    .select('id, user_id, name, track_ids, updated_at')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false });

  if (error) throw new Error(error.message);
  return (data as MusicPlaylist[]) ?? [];
}

export async function upsertMusicPlaylist(input: {
  id?: string;
  name: string;
  track_ids: string[];
}): Promise<MusicPlaylist> {
  const supabase = requireEcosystemClient();
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user?.id;
  if (!userId) throw new Error('Sign in to sync playlists.');

  const payload = {
    ...(input.id ? { id: input.id } : {}),
    user_id: userId,
    name: input.name.trim(),
    track_ids: input.track_ids,
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await supabase
    .from('music_playlists')
    .upsert(payload)
    .select('id, user_id, name, track_ids, updated_at')
    .single();

  if (error || !data) throw new Error(error?.message || 'Failed to save playlist.');
  return data as MusicPlaylist;
}

export async function deleteMusicPlaylist(playlistId: string): Promise<void> {
  const supabase = requireEcosystemClient();
  const { error } = await supabase.from('music_playlists').delete().eq('id', playlistId);
  if (error) throw new Error(error.message);
}

export async function listMusicFavorites(): Promise<MusicFavorite[]> {
  const supabase = getEcosystemClient();
  if (!supabase) return [];
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user?.id;
  if (!userId) return [];

  const { data, error } = await supabase
    .from('music_favorites')
    .select('id, user_id, track_id, created_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: false });

  if (error) throw new Error(error.message);
  return (data as MusicFavorite[]) ?? [];
}

export async function toggleMusicFavorite(trackId: string, favorite: boolean): Promise<void> {
  const supabase = requireEcosystemClient();
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user?.id;
  if (!userId) throw new Error('Sign in to sync favorites.');

  if (favorite) {
    const { error } = await supabase
      .from('music_favorites')
      .upsert({ user_id: userId, track_id: trackId }, { onConflict: 'user_id,track_id' });
    if (error) throw new Error(error.message);
  } else {
    const { error } = await supabase
      .from('music_favorites')
      .delete()
      .eq('user_id', userId)
      .eq('track_id', trackId);
    if (error) throw new Error(error.message);
  }
}
