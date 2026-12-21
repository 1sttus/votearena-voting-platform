'use strict';
/**
 * public_contestants — the only contestant data the public can read. Vote totals and ranks are included
 * strictly according to the competition's resultVisibility, because Firestore rules cannot hide fields.
 *
 *   LIVE_COUNTS       totals, no rank          LIVE_LEADERBOARD  totals and rank
 *   COUNTS_ONLY       totals, no rank          HIDDEN            neither
 */
const { COLLECTIONS, CONTESTANT_STATUS, RESULT_VISIBILITY: V } = require('./schema');
const logger = require('firebase-functions/logger');

const showsCounts = (visibility) => [V.LIVE_COUNTS, V.LIVE_LEADERBOARD, V.COUNTS_ONLY].includes(visibility);
const showsRank = (visibility) => visibility === V.LIVE_LEADERBOARD;

function competitionIsPublic(competition) {
  return competition && competition.isPublic === true;
}

/** Build the projection document (pure). */
function buildPublicContestant(contestantId, c, competition, rank, FieldValue) {
  const visibility = competition.resultVisibility;
  const doc = {
    contestantId,
    competitionId: c.competitionId,
    competitionSlug: competition.slug,
    competitionTitle: competition.title,
    contestantNumber: c.contestantNumber,
    fullName: c.fullName,
    slug: c.slug,
    biography: c.biography || '',
    photoUrl: c.photoUrl || null,
    category: c.category || '',
    socialLinks: c.socialLinks || {},
    featured: c.featured === true,
    isPublic: competitionIsPublic(competition) && c.status === CONTESTANT_STATUS.ACTIVE,
    resultVisibility: visibility,
    updatedAt: FieldValue.serverTimestamp(),
  };
  if (showsCounts(visibility)) doc.voteTotal = c.approvedVoteTotal || 0;
  if (showsRank(visibility) && rank) doc.rank = rank;
  return doc;
}

/**
 * Standard competition ranking ("1224") by approvedVoteTotal: ties share a rank and the next rank skips.
 * Equals "number of contestants with more votes + 1", which refreshContestantProjection computes with a
 * count query — both paths always agree. Input sorted descending.
 */
function competitionRanks(sortedTotals) {
  return sortedTotals.map((t, i) => (i > 0 && t === sortedTotals[i - 1] ? null : i + 1))
    .reduce((acc, r, i) => { acc.push(r === null ? acc[i - 1] : r); return acc; }, []);
}

/**
 * Rewrite every contestant projection of a competition (after visibility/publication/title changes and
 * after vote totals change). Reads contestants in pages, writes in batches of ≤ 400.
 */
async function refreshCompetitionProjections(db, FieldValue, competitionId) {
  const compSnap = await db.collection(COLLECTIONS.COMPETITIONS).doc(competitionId).get();
  if (!compSnap.exists) return 0;
  const competition = compSnap.data();
  const snap = await db.collection(COLLECTIONS.CONTESTANTS)
    .where('competitionId', '==', competitionId)
    .orderBy('approvedVoteTotal', 'desc')
    .get();
  const active = snap.docs.filter((d) => d.get('status') === CONTESTANT_STATUS.ACTIVE);
  const ranks = competitionRanks(active.map((d) => d.get('approvedVoteTotal') || 0));
  const rankById = new Map(active.map((d, i) => [d.id, ranks[i]]));
  let batch = db.batch();
  let n = 0;
  for (const d of snap.docs) {
    batch.set(db.collection(COLLECTIONS.PUBLIC_CONTESTANTS).doc(d.id),
      buildPublicContestant(d.id, d.data(), competition, rankById.get(d.id) || null, FieldValue));
    n += 1;
    if (n % 400 === 0) { await batch.commit(); batch = db.batch(); }
  }
  if (n % 400 !== 0) await batch.commit();
  return n;
}

/** Refresh the projection of one contestant; rank via an aggregate count (no full scan). */
async function refreshContestantProjection(db, FieldValue, contestantId) {
  try {
    const cSnap = await db.collection(COLLECTIONS.CONTESTANTS).doc(contestantId).get();
    if (!cSnap.exists) {
      await db.collection(COLLECTIONS.PUBLIC_CONTESTANTS).doc(contestantId).delete();
      return;
    }
    const c = cSnap.data();
    const compSnap = await db.collection(COLLECTIONS.COMPETITIONS).doc(c.competitionId).get();
    if (!compSnap.exists) return;
    let rank = null;
    if (showsRank(compSnap.get('resultVisibility')) && c.status === CONTESTANT_STATUS.ACTIVE) {
      const ahead = await db.collection(COLLECTIONS.CONTESTANTS)
        .where('competitionId', '==', c.competitionId)
        .where('status', '==', CONTESTANT_STATUS.ACTIVE)
        .where('approvedVoteTotal', '>', c.approvedVoteTotal || 0)
        .count().get();
      rank = ahead.data().count + 1;
    }
    await db.collection(COLLECTIONS.PUBLIC_CONTESTANTS).doc(contestantId)
      .set(buildPublicContestant(contestantId, c, compSnap.data(), rank, FieldValue));
  } catch (err) {
    // Projection is derived data; a failure must not fail the admin's write. It is rebuilt on the next refresh.
    logger.error('refreshContestantProjection failed', { contestantId, message: err.message });
  }
}

module.exports = {
  showsCounts, showsRank, buildPublicContestant, competitionRanks, refreshCompetitionProjections, refreshContestantProjection,
};
