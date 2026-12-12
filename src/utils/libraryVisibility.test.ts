import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyVisibilityChange,
  countLibraryVisibility,
  describeVisibility,
  filterLibraryTracks,
} from './libraryVisibility';

const sampleTracks = [
  { id: '1', title: 'Midnight Sketch', genre: 'Rock Band', kind: 'music', visibility: 'private' as const, remixAllowed: false },
  { id: '2', title: 'Morning Show Ep 1', genre: 'Podcast', kind: 'podcast', visibility: 'public' as const, remixAllowed: true },
  { id: '3', title: 'Acoustic Demo', genre: 'Acoustic', kind: 'music', visibility: 'private' as const, remixAllowed: false },
];

describe('libraryVisibility', () => {
  it('counts total, private, and public tracks accurately', () => {
    const counts = countLibraryVisibility(sampleTracks);
    assert.deepEqual(counts, { total: 3, privateCount: 2, publicCount: 1 });
  });

  it('filters tracks by visibility and category together', () => {
    assert.equal(
      filterLibraryTracks(sampleTracks, { visibilityFilter: 'all', categoryFilter: 'All' }).length,
      3,
    );
    assert.deepEqual(
      filterLibraryTracks(sampleTracks, { visibilityFilter: 'private', categoryFilter: 'All' }).map((t) => t.id),
      ['1', '3'],
    );
    assert.deepEqual(
      filterLibraryTracks(sampleTracks, { visibilityFilter: 'public', categoryFilter: 'podcast' }).map((t) => t.id),
      ['2'],
    );
    assert.deepEqual(
      filterLibraryTracks(sampleTracks, { visibilityFilter: 'private', categoryFilter: 'Rock Band' }).map((t) => t.id),
      ['1'],
    );
  });

  it('switches visibility between private and public and clears remixAllowed when made private', () => {
    const madePublic = applyVisibilityChange(sampleTracks[0], 'public');
    assert.equal(madePublic.visibility, 'public');
    assert.equal(madePublic.remixAllowed, false);

    const madePrivate = applyVisibilityChange(sampleTracks[1], 'private');
    assert.equal(madePrivate.visibility, 'private');
    assert.equal(madePrivate.remixAllowed, false);

    const keptPublic = applyVisibilityChange(sampleTracks[1], 'public');
    assert.equal(keptPublic.visibility, 'public');
    assert.equal(keptPublic.remixAllowed, true);
  });

  it('describes private and public visibility labels clearly', () => {
    assert.equal(describeVisibility('private').label, 'Private');
    assert.equal(describeVisibility('private').sublabel, 'Only you');
    assert.equal(describeVisibility('public').label, 'Public');
    assert.equal(describeVisibility('public').sublabel, 'On Showcase');
  });
});
