/**
 * Competitions the signed-in administrator can see. Scoped roles must query with a competitionId
 * filter so Firestore rules can prove every returned document is inside their assignment.
 */
import { db } from '../core/firebase.js';
import { collection, query, where, orderBy, limit, getDocs } from '../../vendor/firebase.js';

export async function loadScopedCompetitions(session, { max = 300 } = {}) {
  const { admin } = session;
  let docs;
  if (admin.allCompetitions) {
    docs = (await getDocs(query(collection(db, 'competitions'), orderBy('createdAt', 'desc'), limit(max)))).docs;
  } else {
    const ids = (admin.competitionIds || []).slice(0, 30);
    if (!ids.length) return [];
    docs = (await getDocs(query(collection(db, 'competitions'), where('competitionId', 'in', ids)))).docs;
  }
  return docs.map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
}

/** Query constraints that keep a collection query inside the admin's competition scope. */
export function scopeConstraint(session, competitionId) {
  if (competitionId) return [where('competitionId', '==', competitionId)];
  if (session.admin.allCompetitions) return [];
  const ids = (session.admin.competitionIds || []).slice(0, 30);
  return [where('competitionId', 'in', ids.length ? ids : ['__none__'])];
}
