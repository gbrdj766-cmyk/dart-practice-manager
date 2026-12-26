// Shared Firebase account lifecycle with tournament cleanup integration.
import { cleanupTournamentLink } from './tournamentStore.ts';

export const DELETED_NAME = '削除されたユーザー';
export type StoredDocument = {
  name?: string;
  updateTime?: string;
  fields?: Record<string, Record<string, unknown>>;
};
export type Write = Record<string, unknown>;
export type Store = {
  get(path: string): Promise<StoredDocument | null>;
  page(path: string, size: number, pageToken?: string): Promise<{ documents: StoredDocument[]; nextPageToken?: string }>;
  commit(writes: Write[]): Promise<boolean>; // false only for optimistic conflicts
  auth(action: 'lookup' | 'update' | 'delete', body: Record<string, unknown>): Promise<Response>;
};
export type AccountState = 'active' | 'withdrawn' | 'deleting';
const dbName = 'projects/dart-01-8cea6/databases/(default)/documents';
export function docName(path: string) { return dbName + path; }
export function encodeFields(values: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    if (typeof value === 'string') result[key] = { stringValue: value };
    else if (typeof value === 'boolean') result[key] = { booleanValue: value };
    else if (typeof value === 'number' && Number.isFinite(value)) result[key] = Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  return result;
}
export function decodeFields(document: StoredDocument | null): Record<string, unknown> {
  return Object.fromEntries(Object.entries(document?.fields || {}).map(([key, value]) => [key, value.stringValue ?? value.integerValue ?? value.doubleValue ?? value.booleanValue ?? null]));
}
export function precondition(document: StoredDocument | null): Record<string, unknown> {
  if (!document) return { exists: false };
  if (!document.updateTime) throw new Error('DOCUMENT_VERSION_MISSING');
  return { updateTime: document.updateTime };
}
// undefined fields in the explicit update mask are removed from Firestore.
export function patch(path: string, values: Record<string, unknown>, document?: StoredDocument | null): Write {
  return {
    update: { name: docName(path), fields: encodeFields(values) },
    updateMask: { fieldPaths: Object.keys(values) },
    ...(document !== undefined ? { currentDocument: precondition(document) } : {}),
  };
}
export function create(path: string, values: Record<string, unknown>): Write {
  return { update: { name: docName(path), fields: encodeFields(values) }, currentDocument: { exists: false } };
}
export function remove(path: string, document: StoredDocument): Write {
  return { delete: docName(path), currentDocument: precondition(document) };
}
export async function digest(value: string): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), b => b.toString(16).padStart(2, '0')).join('');
}
export async function statePath(uid: string) { return '/sharedAccountStates/' + await digest(JSON.stringify(['shared-account', uid])); }
export async function linkedParticipantId(meetingId: string, uid: string) {
  return 'member-' + await digest(JSON.stringify([meetingId, uid]));
}
export function accountState(document: StoredDocument | null): AccountState {
  const data = decodeFields(document);
  if (data.deleting === true) return 'deleting';
  return data.practiceWithdrawn === true ? 'withdrawn' : 'active';
}
// Versioned clear before Auth revocation. A registration authenticated before
// this cutoff cannot restore a device even if the request was already in flight.
export async function revokeAllSessions(store:Store,path:string,state:StoredDocument|null,uid:string){
  const since=Math.floor(Date.now()/1000);
  if(!await store.commit([patch(path,{tournamentPushDevicesJson:undefined,notificationLogoutAt:since},state)]))return 'RETRY_OPERATION';
  const response=await store.auth('update',{localId:uid,validSince:String(since)});
  return response.ok?'ok':'AUTH_REVOKE_FAILED';
}
export function commonAccountUsable(document: StoredDocument | null) { return decodeFields(document).deleting !== true; }

// Use these writes in the SAME commit as every new account-linked record.
// The account state precondition prevents creation of new links after deletion
// or withdrawal begins, including requests that were already in flight.
export function practiceLinkWrites(accountPath: string, state: StoredDocument | null, meetingId: string): Write[] {
  if (accountState(state) !== 'active') throw new Error('ACCOUNT_INACTIVE');
  return [
    patch(accountPath, { lastPracticeLinkAt: new Date().toISOString(), linkVersion: crypto.randomUUID() }, state),
    patch(accountPath + '/practiceLinks/' + meetingId, { meetingId }),
  ];
}

export async function withdrawPractice(store: Store, path: string, state: StoredDocument | null): Promise<boolean> {
  if (accountState(state) === 'deleting') return false;
  if (accountState(state) === 'withdrawn') return true;
  return store.commit([patch(path, { practiceWithdrawn: true }, state)]);
}

function array(value: unknown, fallback: unknown[] = []): unknown[] {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed: unknown = JSON.parse(String(value));
  if (!Array.isArray(parsed)) throw new Error('INVALID_HISTORICAL_RECORD');
  return parsed;
}

// Identify the exact participant by ID rather than replacing matching text.
// Scores, Leg counts, awards and all opponent identities remain unmodified.
export function anonymizeMatch(data: Record<string, unknown>, participantId: string): Record<string, unknown> {
  const update: Record<string, unknown> = {};
  for (const side of ['A', 'B']) {
    if (data[`player${side}Id`] === participantId && data[`player${side}Name`] !== DELETED_NAME) update[`player${side}Name`] = DELETED_NAME;
    const ids = array(data[`team${side}IdsJson`]);
    if (!ids.includes(participantId)) continue;
    const names = array(data[`team${side}NamesJson`]);
    if (names.length !== ids.length) throw new Error('INVALID_HISTORICAL_RECORD');
    const next = names.map((name, index) => ids[index] === participantId ? DELETED_NAME : name);
    if (next.some((name, index) => name !== names[index])) update[`team${side}NamesJson`] = JSON.stringify(next);
  }
  return update;
}

export function anonymizeMeeting(data: Record<string, unknown>, participantId: string, uid: string): Record<string, unknown> {
  const update: Record<string, unknown> = {};
  if (data.ownerUid === uid) update.ownerUid = undefined;
  const groups = array(data.tieGroupsJson) as { ids: string[]; names: string[]; [key: string]: unknown }[];
  let changed = false;
  const next = groups.map(group => {
    if (!Array.isArray(group.ids) || !Array.isArray(group.names) || group.ids.length !== group.names.length) throw new Error('INVALID_HISTORICAL_RECORD');
    if (!group.ids.includes(participantId)) return group;
    const names = group.names.map((name, i) => group.ids[i] === participantId ? DELETED_NAME : name);
    changed ||= names.some((name, i) => name !== group.names[i]);
    return { ...group, names };
  });
  if (changed) {
    update.tieGroupsJson = JSON.stringify(next);
    // This notice is generated solely from the tie group names in the practice app.
    const namesText = next.map(group => group.names.join('・')).join('、');
    update.tournamentNotice = `${namesText}は各試合のスタッツを入力してください。同率順で終了する場合は未記入で完了してください。未入力は0として扱います。`;
  }
  const rankings = array(data.finalRankingJson) as { id: string; name: string; [key: string]: unknown }[];
  if (rankings.some(row => row.id === participantId && row.name !== DELETED_NAME)) {
    update.finalRankingJson = JSON.stringify(rankings.map(row => row.id === participantId ? { ...row, name: DELETED_NAME } : row));
  }
  return update;
}

export type DeleteStep = { done: boolean; retry?: boolean; stage: 'locked' | 'records' | 'complete' };

// One bounded, idempotent step per HTTP request. Persist the cursor and
// perform it with a version precondition, so interrupted sessions can resume.
export async function deleteAccountStep(store: Store, path: string, state: StoredDocument | null, uid: string): Promise<DeleteStep> {
  if (accountState(state) !== 'deleting') {
    const locked = await store.commit([patch(path, { deleting: true, tournamentPushDevicesJson: undefined }, state)]);
    return { done: false, retry: !locked, stage: 'locked' };
  }

  const tournamentLinks = await store.page(path + '/tournamentLinks', 1);
  if (tournamentLinks.documents.length) {
    const saved = await cleanupTournamentLink(store,path,uid,tournamentLinks.documents[0]);
    return {done:false,retry:!saved,stage:'records'};
  }
  if (tournamentLinks.nextPageToken) throw new Error('ACCOUNT_LINK_LIST_INCOMPLETE');
  const links = await store.page(path + '/practiceLinks', 1);
  if (!links.documents.length) {
    if (links.nextPageToken) throw new Error('ACCOUNT_LINK_LIST_INCOMPLETE');
    // Recheck before deleting Auth. Never delete the login while another
    // app's records have not been anonymized.
    const tournament = await store.page(path + '/tournamentLinks', 1);
    if (tournament.documents.length || tournament.nextPageToken) throw new Error('TOURNAMENT_CLEANUP_REQUIRED');
    const deleted = await store.auth('delete', { localId: uid });
    if (!deleted.ok) {
      const payload = await deleted.json().catch(() => ({})) as { error?: { message?: string } };
      if (payload.error?.message !== 'USER_NOT_FOUND') throw new Error('AUTH_DELETE_FAILED');
    }
    // If this last cleanup fails the hashed, nameless tombstone remains
    // locked; the deleted Firebase UID cannot be used to sign in again.
    if (state) await store.commit([remove(path, state)]).catch(() => false);
    return { done: true, stage: 'complete' };
  }

  const link = links.documents[0];
  const linkData = decodeFields(link);
  const meetingId = String(linkData.meetingId || '');
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(meetingId) || link.name !== docName(path + '/practiceLinks/' + meetingId)) throw new Error('INVALID_ACCOUNT_LINK');
  const linkPath = path + '/practiceLinks/' + meetingId;
  const meetingPath = '/meetings/' + meetingId;
  const participantId = await linkedParticipantId(meetingId, uid);
  const participantPath = meetingPath + '/participants/' + participantId;

  if (linkData.started !== true) {
    const [meeting, participant] = await Promise.all([store.get(meetingPath), store.get(participantPath)]);
    if (!meeting) {
      // Normally master deletion already removed this meeting's subcollections.
      // Still scan its matches and any orphan participant before dropping the link.
      const writes: Write[] = [];
      if (participant) {
        const data = decodeFields(participant);
        if (data.accountUid !== uid && data.accountDeleted !== true) throw new Error('ACCOUNT_LINK_MISMATCH');
        writes.push(patch(participantPath, { name: DELETED_NAME, accountUid: undefined, accountDeleted: true }, participant));
      }
      writes.push(patch(linkPath, { started: true }, link));
      return { done: false, retry: !await store.commit(writes), stage: 'records' };
    }
    const updates = anonymizeMeeting(decodeFields(meeting), participantId, uid);
    const writes: Write[] = [
      // Bump the same meeting version which match creation/finalization uses.
      // No in-flight match can reintroduce the previous display name.
      patch(meetingPath, { ...updates, privacyVersion: crypto.randomUUID() }, meeting),
      patch(linkPath, { started: true }, link),
    ];
    if (participant) {
      const data = decodeFields(participant);
      if (data.accountUid !== uid && data.accountDeleted !== true) throw new Error('ACCOUNT_LINK_MISMATCH');
      writes.push(patch(participantPath, { name: DELETED_NAME, accountUid: undefined, accountDeleted: true }, participant));
    }
    return { done: false, retry: !await store.commit(writes), stage: 'records' };
  }

  let page;
  try {
    page = await store.page(meetingPath + '/matches', 20, typeof linkData.cursor === 'string' ? linkData.cursor : undefined);
  } catch (error) {
    // Firestore page tokens may expire. Restarting is safe; already redacted
    // documents are skipped, and the previous progress is not rolled back.
    if (linkData.cursor && error instanceof Error && error.message === 'INVALID_PAGE_TOKEN') {
      return { done: false, retry: !await store.commit([patch(linkPath, { cursor: undefined }, link)]), stage: 'records' };
    }
    throw error;
  }
  const writes: Write[] = [];
  for (const match of page.documents) {
    const id = match.name?.split('/').pop();
    if (!id || match.name !== docName(meetingPath + '/matches/' + id)) throw new Error('INVALID_MATCH_PATH');
    const updated = anonymizeMatch(decodeFields(match), participantId);
    if (Object.keys(updated).length) writes.push(patch(meetingPath + '/matches/' + id, updated, match));
  }
  if (page.nextPageToken) writes.push(patch(linkPath, { cursor: page.nextPageToken }, link));
  else writes.push(remove(linkPath, link));
  return { done: false, retry: !await store.commit(writes), stage: 'records' };
}
