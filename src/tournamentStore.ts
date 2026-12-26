import { decodeFields, digest, docName, patch, remove } from './accountLifecycle.ts';
import type { Store, StoredDocument, Write } from './accountLifecycle.ts';
import type { Competition } from './competition.ts';
import { withdraw, nextCallAction } from './competition.ts';

export async function tournamentMemberId(tournamentId:string,uid:string){return 'player-'+await digest(JSON.stringify(['tournament-member',tournamentId,uid]));}
export function tournamentLinkWrites(path:string, state:StoredDocument|null,id:string):Write[]{
  const data=decodeFields(state);
  if(data.deleting===true||data.tournamentWithdrawn===true)throw new Error('ACCOUNT_INACTIVE');
  return [patch(path,{lastTournamentLinkAt:new Date().toISOString(),linkVersion:crypto.randomUUID()},state),patch(path+'/tournamentLinks/'+id,{tournamentId:id})];
}
export function parseCompetition(doc:StoredDocument|null):Competition|null{
  if(!doc)return null;
  const data=decodeFields(doc);
  const state=JSON.parse(String(data.stateJson)) as Competition;
  if(!state.id||!Array.isArray(state.players)||!Array.isArray(state.matches)||!Array.isArray(state.admins))throw new Error('INVALID_TOURNAMENT_STATE');
  return state;
}
export function serializedCompetition(c:Competition){
  const nextActionAt=nextCallAction(c);
  const body=JSON.stringify(c);
  // Leave margin for Firestore's document metadata and encoding overhead.
  if(new TextEncoder().encode(body).length>800_000)throw new Error('TOURNAMENT_SIZE_LIMIT');
  return {title:c.title,status:c.status,createdAt:c.createdAt,stateJson:body,nextActionAt};
}
export async function cleanupTournamentLink(store:Store,path:string,uid:string,link:StoredDocument):Promise<boolean>{
  const id=String(decodeFields(link).tournamentId||'');
  const linkPath=path+'/tournamentLinks/'+id;
  if(!/^[a-zA-Z0-9_-]{1,128}$/.test(id)||link.name!==docName(linkPath))throw new Error('INVALID_TOURNAMENT_LINK');
  const tournamentPath='/tournaments/'+id;
  const stored=await store.get(tournamentPath);
  const c=parseCompetition(stored);
  const writes:Write[]=[];
  if(c&&stored){
    const playerId=await tournamentMemberId(id,uid);
    withdraw(c,playerId,true);
    if(c.ownerId===playerId)c.ownerId='';
    c.admins=c.admins.filter(x=>x!==playerId);
    const accounts=memberAccounts(stored);delete accounts[playerId];
    writes.push(patch(tournamentPath,{...serializedCompetition(c),memberAccountsJson:JSON.stringify(accounts)},stored));
  }
  writes.push(remove(linkPath,link));
  return store.commit(writes);
}

// Private server-only mapping; never included in the participant-facing state.
export function memberAccounts(doc:StoredDocument|null):Record<string,string>{
  const data=decodeFields(doc);return JSON.parse(String(data.memberAccountsJson||'{}'));
}
