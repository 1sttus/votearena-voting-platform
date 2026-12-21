/**
 * Public data access. The public can read only published competitions, the public_contestants
 * projection (vote totals/ranks present only when the competition's result visibility allows) and
 * public platform settings — enforced by firestore.rules. Every query filters isPublic == true.
 */
import { db } from '../core/firebase.js';
import {
  collection, query, where, orderBy, limit, startAfter, getDocs, getCountFromServer, getAggregateFromServer, sum,
} from '../../vendor/firebase.js';

const pub = (name) => collection(db, name);
const withId = (d) => ({ id: d.id, ...d.data() });

/** Published competitions, newest deadline first, in pages. */
export async function listCompetitions({ pageSize = 24, after = null } = {}) {
  const snap = await getDocs(query(pub('competitions'), where('isPublic', '==', true), orderBy('endDate', 'desc'),
    ...(after ? [startAfter(after)] : []), limit(pageSize + 1)));
  return { items: snap.docs.slice(0, pageSize).map(withId), last: snap.docs[Math.min(pageSize, snap.docs.length) - 1] || null, more: snap.docs.length > pageSize };
}

export async function competitionBySlug(slug) {
  const snap = await getDocs(query(pub('competitions'), where('isPublic', '==', true), where('slug', '==', slug), limit(1)));
  return snap.empty ? null : withId(snap.docs[0]);
}

export async function competitionById(id) {
  const snap = await getDocs(query(pub('competitions'), where('isPublic', '==', true), where('competitionId', '==', id), limit(1)));
  return snap.empty ? null : withId(snap.docs[0]);
}

export async function contestantsOf(competitionId) {
  const snap = await getDocs(query(pub('public_contestants'), where('competitionId', '==', competitionId), where('isPublic', '==', true), orderBy('contestantNumber'), limit(1000)));
  return snap.docs.map(withId);
}

export async function contestantBySlug(competitionSlug, slug) {
  const snap = await getDocs(query(pub('public_contestants'), where('isPublic', '==', true), where('competitionSlug', '==', competitionSlug), where('slug', '==', slug), limit(1)));
  return snap.empty ? null : withId(snap.docs[0]);
}

export async function featuredContestants(max = 8) {
  const snap = await getDocs(query(pub('public_contestants'), where('isPublic', '==', true), where('featured', '==', true), limit(max)));
  return snap.docs.map(withId);
}

/** Platform statistics shown on the homepage — only aggregates of already-public data. */
export async function platformStats() {
  const comps = query(pub('competitions'), where('isPublic', '==', true));
  const conts = query(pub('public_contestants'), where('isPublic', '==', true));
  const [c, k, v] = await Promise.all([
    getCountFromServer(comps).then((s) => s.data().count).catch(() => null),
    getCountFromServer(conts).then((s) => s.data().count).catch(() => null),
    getAggregateFromServer(conts, { v: sum('voteTotal') }).then((s) => s.data().v).catch(() => null),
  ]);
  return { competitions: c, contestants: k, votes: v };
}
