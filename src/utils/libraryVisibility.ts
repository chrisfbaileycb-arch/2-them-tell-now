export type LibraryVisibility = 'private' | 'public';
export type LibraryVisibilityFilter = 'all' | 'private' | 'public';

export interface VisibilityCounts {
  total: number;
  privateCount: number;
  publicCount: number;
}

export interface VisibilityMetadata {
  label: 'Private' | 'Public';
  sublabel: string;
  notice: string;
}

export function countLibraryVisibility<T extends { visibility: LibraryVisibility }>(
  tracks: readonly T[],
): VisibilityCounts {
  let privateCount = 0;
  let publicCount = 0;
  for (const track of tracks) {
    if (track.visibility === 'public') {
      publicCount += 1;
    } else {
      privateCount += 1;
    }
  }
  return {
    total: tracks.length,
    privateCount,
    publicCount,
  };
}

export function filterLibraryTracks<
  T extends { visibility: LibraryVisibility; genre: string; kind: string },
>(
  tracks: readonly T[],
  options: {
    visibilityFilter: LibraryVisibilityFilter;
    categoryFilter: string;
  },
): T[] {
  const { visibilityFilter, categoryFilter } = options;
  return tracks.filter((track) => {
    const matchesVisibility =
      visibilityFilter === 'all' || track.visibility === visibilityFilter;
    const matchesCategory =
      categoryFilter === 'All' ||
      track.genre === categoryFilter ||
      track.kind === categoryFilter;
    return matchesVisibility && matchesCategory;
  });
}

export function applyVisibilityChange<
  T extends { visibility: LibraryVisibility; remixAllowed: boolean },
>(track: T, nextVisibility: LibraryVisibility): T {
  return {
    ...track,
    visibility: nextVisibility,
    remixAllowed: nextVisibility === 'public' ? track.remixAllowed : false,
  };
}

export function describeVisibility(visibility: LibraryVisibility): VisibilityMetadata {
  if (visibility === 'public') {
    return {
      label: 'Public',
      sublabel: 'On Showcase',
      notice: 'Switched to Public — now listed on Showcase / Library.',
    };
  }
  return {
    label: 'Private',
    sublabel: 'Only you',
    notice: 'Switched to Private — kept only in your personal library.',
  };
}
