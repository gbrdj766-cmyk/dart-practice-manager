// Pure, deterministic tournament logic; no browser or cloud dependencies.
export type Player = { id: string; name: string; deleted?: boolean; withdrawn?: boolean };
export type Robin = { id: string; players: string[]; boards: string[] };
export type Phase = 'robin' | 'winners' | 'losers' | 'final';
export type Source = { type:'player'; id:string|null } | { type:'winner'|'loser'; id:string };
export type Score = { a:number; b:number; statsA?:number; statsB?:number; forfeit?:boolean };
export type Notice = {at:number;sentA?:number;sentB?:number;attemptAt?:number};
export type CallNotice = Notice & {board:string};
export type Resend = {id:string;kind:'call'|'pre';noticeAt:number;board?:string;playerId:string;adminId:string;at:number;attemptAt?:number;sentAt?:number;outcome?:'accepted'|'failed'|'cancelled'};
export type Match = {
  id:string; phase:Phase; round:number; a:Source; b:Source; robinIds:string[];
  state:'waiting'|'called'|'playing'|'complete'|'bye'|'cancelled';
  result?:Score; winner?:string|null; loser?:string|null; board?:string;
  calledAt?:number; readyA?:boolean; readyB?:boolean; rescue?:'pending'|'accepted';
  callHistory?:CallNotice[];
  preNotice?:Notice;
  resends?:Resend[];
  confirmations?:{ [playerId:string]:Score };
};
export type Format = 'robin-tournament'|'tournament-only';
export type Elimination = 'single'|'double';
export type Settings = {
  format:Format; elimination:Elimination; boards:string[];
  robinWins:number; tournamentWins:number; autoDisqualifyMinutes:number;
  advancePerRobin:number; preNotice:boolean;
};
export type CorrectionSnapshot={matchId:string; phase:Phase; playerA:string|null; playerB:string|null; state:Match['state']; score?:Score};
export type CorrectionRecord={at:number;adminId:string;before:CorrectionSnapshot;after:Score;affected:CorrectionSnapshot[];redraw:boolean;previousEntrants?:string[]};
export type Competition = {
  id:string; title:string; ownerId:string; admins:string[]; status:'registration'|'draw'|'robin'|'tournament'|'finished';
  settings:Settings; players:Player[]; robins:Robin[]; matches:Match[];
  createdAt:number; startedAt?:number; champion?:string|null; tieOrder?:Record<string,number>; tournamentEntrants?:string[]; correctionRevision?:number; corrections?:CorrectionRecord[];
};
const src=(id:string|null):Source=>({type:'player',id});
const ref=(type:'winner'|'loser',id:string):Source=>({type,id});
const done=(m:Match)=>['complete','bye','cancelled'].includes(m.state);
export const isTerminal=done;
function fail(message:string):never{throw new Error(message);}
export function randomShuffle<T>(values:readonly T[], random=()=>{const u=new Uint32Array(1);crypto.getRandomValues(u);return u[0]/2**32;}):T[]{
  const result=[...values];
  for(let i=result.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[result[i],result[j]]=[result[j],result[i]];}
  return result;
}
function unique<T>(values:readonly T[]){return [...new Set(values)];}
export function makeCompetition(id:string,title:string,owner:Player,settings:Settings,now=Date.now()):Competition{
  if(!title.trim()||title.trim().length>80) fail('大会名は1〜80文字で入力してください。');
  validateSettings(settings);
  return {id,title:title.trim(),ownerId:owner.id,admins:[owner.id],status:'registration',settings:{...settings,boards:[...settings.boards]},players:[],robins:[],matches:[],createdAt:now};
}
export function validateSettings(s:Settings){
  if(!['robin-tournament','tournament-only'].includes(s.format)||!['single','double'].includes(s.elimination))fail('大会形式が不正です。');
  if(!Array.isArray(s.boards)||!s.boards.length||s.boards.length!==unique(s.boards).length||s.boards.some(b=>typeof b!=='string'||!b.trim()||b.length>24))fail('使用台を重複なく指定してください。');
  for(const value of [s.robinWins,s.tournamentWins])if(!Number.isInteger(value)||value<1||value>15)fail('先取Leg数を1〜15で指定してください。');
  if(!Number.isInteger(s.autoDisqualifyMinutes)||s.autoDisqualifyMinutes<1||s.autoDisqualifyMinutes>120)fail('自動失格までの時間（分）が不正です。');
  if(!Number.isInteger(s.advancePerRobin)||s.advancePerRobin<1)fail('通過人数が不正です。');
}
export function join(c:Competition,player:Player){
  if(c.status!=='registration')fail('受付は締め切られています。');
  if(c.players.some(p=>p.id===player.id))return c;
  if(!player.name.trim()||player.name.length>20)fail('表示名を設定してください。');
  c.players.push({id:player.id,name:player.name});return c;
}
export function closeRegistration(c:Competition){
  if(c.status!=='registration')fail('既に受付を締め切っています。');
  if(c.players.filter(p=>!p.deleted&&!p.withdrawn).length<2)fail('参加者が2名以上必要です。');
  c.status='draw';return c;
}
export function balancedSizes(count:number,groups:number):number[]{
  if(!Number.isInteger(count)||!Number.isInteger(groups)||groups<1||count<groups*2)fail('各ロビンに2人以上必要です。');
  return Array.from({length:groups},(_,i)=>Math.floor(count/groups)+(i>=groups-count%groups?1:0));
}
export function makeRobins(players:string[],sizes:number[],boards:string[]):Robin[]{
  if(sizes.some(n=>n<2||!Number.isInteger(n))||sizes.reduce((a,b)=>a+b,0)!==players.length||unique(players).length!==players.length)fail('ロビン人数と参加者が一致しません。');
  if(!boards.length)fail('使用台が必要です。');
  let start=0;
  return sizes.map((n,i)=>{
    const group={id:'R'+(i+1),players:players.slice(start,start+n),boards:[boards[i%boards.length]]};
    start+=n;return group;
  });
}
// Equal-degree schedules. Odd groups with odd game counts need one cross-group
// fixture each; paired odd groups provide exactly one such match per leftover.
export function robinSchedule(robins:Robin[],games:number):Match[]{
  if(!Number.isInteger(games)||games<1||games>Math.min(...robins.map(r=>r.players.length-1)))fail('全員の試合数を揃えられる範囲で指定してください。');
  const count=robins.reduce((n,r)=>n+r.players.length,0);
  if((count*games)%2)fail('全参加者の試合数の合計が奇数です。試合数を変更してください。');
  const all:Match[]=[];let serial=0;
  const carry:{p:string;r:string}[]=[];
  function add(a:string,b:string,groups:string[]){
    all.push({id:'R-M'+(++serial),phase:'robin',round:1,a:src(a),b:src(b),robinIds:groups,state:'waiting'});
  }
  for(const r of robins){
    const p=r.players,n=p.length,seen=new Set<string>();
    const addPair=(a:number,b:number)=>{const key=[a,b].sort((x,y)=>x-y).join(':');if(seen.has(key))return;seen.add(key);add(p[a],p[b],[r.id]);};
    for(let distance=1;distance<=Math.floor(games/2);distance++)for(let i=0;i<n;i++)addPair(i,(i+distance)%n);
    if(games%2===1){
      if(n%2===0){for(let i=0;i<n/2;i++)addPair(i,i+n/2);}
      else{
        const d=(n-1)/2;const order=Array.from({length:n},(_,i)=>(i*d)%n);
        for(let i=0;i+1<n;i+=2)addPair(order[i],order[i+1]);
        carry.push({p:p[order[n-1]],r:r.id});
      }
    }
  }
  if(carry.length%2)fail('クロス対戦を組めません。');
  for(let i=0;i<carry.length;i+=2)add(carry[i].p,carry[i+1].p,[carry[i].r,carry[i+1].r]);
  // Construct a deterministic fixture order, spreading games for each player.
  const ordered:Match[]=[];const counts=new Map<string,number>(),last=new Map<string,number>(),side=new Map<string,number>();
  while(all.length){
    const score=(m:Match)=>{const a=m.a.id!,b=m.b.id!;return ((counts.get(a)||0)+(counts.get(b)||0))*1000+((last.get(a)??-1)+(last.get(b)??-1))*2;};
    all.sort((a,b)=>score(a)-score(b));
    const m=all.shift()!,a=m.a.id!,b=m.b.id!;
    // Prefer the side opposite to each player's previous imbalances.
    if((side.get(a)||0)>(side.get(b)||0))[m.a,m.b]=[m.b,m.a];
    side.set(m.a.id!, (side.get(m.a.id!)||0)+1);side.set(m.b.id!, (side.get(m.b.id!)||0)-1);
    for(const p of [a,b]){counts.set(p,(counts.get(p)||0)+1);last.set(p,ordered.length);}
    m.round=Math.max(counts.get(a)!,counts.get(b)!);ordered.push(m);
  }
  if([...counts.values()].some(x=>x!==games)||counts.size!==count)fail('試合数の生成に失敗しました。');
  return ordered;
}
export function prepareRobins(c:Competition,sizes:number[],games:number,random?:()=>number){
  if(c.status!=='draw'||c.settings.format!=='robin-tournament')fail('ロビン抽選は受付締切後のみ可能です。');
  const ids=randomShuffle(c.players.filter(p=>!p.deleted&&!p.withdrawn).map(p=>p.id),random);
  c.robins=makeRobins(ids,sizes,c.settings.boards);c.matches=robinSchedule(c.robins,games);return c;
}
export function replaceRobinPlayer(c:Competition,firstId:string,secondId:string,games:number){
  if(c.status!=='draw')fail('抽選後の枠変更は開始前のみ可能です。');
  if(firstId===secondId)return c;
  if(!c.robins.some(r=>r.players.includes(firstId))||!c.robins.some(r=>r.players.includes(secondId)))fail('参加者が見つかりません。');
  for(const r of c.robins)r.players=r.players.map(p=>p===firstId?secondId:p===secondId?firstId:p);
  c.matches=robinSchedule(c.robins,games);return c;
}
// Replace all draw slots in one atomic operation, preserving the assigned
// boards and group sizes. Validate the complete draft before changing state.
export function setRobinDraw(c:Competition,ids:string[]){
  if(c.status!=='draw'||!c.robins.length)fail('ロビン開始前のみ変更できます。');
  const previous=c.robins.flatMap(r=>r.players);
  if(!Array.isArray(ids)||ids.length!==previous.length||unique(ids).length!==ids.length)fail('参加者が重複しているか、枠数が一致しません。');
  const playerIds=new Set(c.players.map(p=>p.id));
  const active=c.players.filter(p=>!p.deleted&&!p.withdrawn).map(p=>p.id);
  if(ids.some(id=>!playerIds.has(id))||active.some(id=>!ids.includes(id))||ids.some(id=>!active.includes(id)&&!previous.includes(id)))fail('登録済み参加者をすべて割り当ててください。');
  const games=c.matches.filter(m=>m.phase==='robin'&&(m.a.id===previous[0]||m.b.id===previous[0])).length;
  let offset=0;
  const robins=c.robins.map(r=>{const players=ids.slice(offset,offset+r.players.length);offset+=r.players.length;return {...r,players};});
  const matches=robinSchedule(robins,games);
  c.robins=robins;c.matches=matches;return c;
}
export function resolveSource(source:Source,matches:Match[]):{ready:boolean;id:string|null}{
  if(source.type==='player')return {ready:true,id:source.id};
  const m=matches.find(m=>m.id===source.id);
  if(!m||!done(m))return {ready:false,id:null};
  return {ready:true,id:(source.type==='winner'?m.winner:m.loser)??null};
}
export function sides(m:Match,matches:Match[]){return [resolveSource(m.a,matches),resolveSource(m.b,matches)] as const;}
function seedOrder(size:number):number[]{
  let order=[1,2];while(order.length<size){const next=order.length*2+1;order=order.flatMap(x=>[x,next-x]);}return order;
}
export function tournamentSchedule(entrants:string[],elimination:Elimination):Match[]{
  if(entrants.length<2||unique(entrants).length!==entrants.length)fail('本戦出場者が2名以上必要です。');
  let size=2;while(size<entrants.length)size*=2;
  const rounds=Math.log2(size),seed=seedOrder(size).map(i=>src(entrants[i-1]??null));
  const all:Match[]=[];
  function add(id:string,phase:Phase,round:number,a:Source,b:Source){all.push({id,phase,round,a,b,robinIds:[],state:'waiting'});return id;}
  const wb:string[][]=[];
  for(let r=0;r<rounds;r++){
    wb[r]=[];
    for(let i=0;i<size/2**(r+1);i++)wb[r].push(add('W'+(r+1)+'-'+(i+1),'winners',r+1,
      r===0?seed[2*i]:ref('winner',wb[r-1][2*i]),r===0?seed[2*i+1]:ref('winner',wb[r-1][2*i+1])));
  }
  if(elimination==='single')return all;
  let lower:string[]=[];
  if(rounds>1){
    for(let i=0;i<size/4;i++)lower.push(add('L1-'+(i+1),'losers',1,ref('loser',wb[0][2*i]),ref('loser',wb[0][2*i+1])));
    let lRound=2;
    for(let r=1;r<rounds;r++){
      const losers=wb[r];
      // Cross the WB drop-ins inside the round to minimize immediate rematches.
      const inserted=losers.map((_,i)=>add('L'+lRound+'-'+(i+1),'losers',lRound,ref('winner',lower[i]),ref('loser',losers[losers.length-1-i])));
      lRound++;lower=inserted;
      if(r<rounds-1){const next:string[]=[];for(let i=0;i<lower.length/2;i++)next.push(add('L'+lRound+'-'+(i+1),'losers',lRound,ref('winner',lower[2*i]),ref('winner',lower[2*i+1])));lower=next;lRound++;}
    }
  }
  add('F1','final',1,ref('winner',wb[rounds-1][0]),rounds===1?ref('loser',wb[0][0]):ref('winner',lower[0]));
  return all;
}
export function prepareTournament(c:Competition,random?:()=>number){
  if(!(c.status==='draw'&&c.settings.format==='tournament-only')&&!(c.status==='robin'&&c.matches.filter(m=>m.phase==='robin').every(done)))fail('本戦抽選は受付締切またはロビン終了後に行ってください。');
  const eligible=c.status==='robin'?qualifying(c):c.players.filter(p=>!p.deleted&&!p.withdrawn).map(p=>p.id);
  if(eligible.length<2)fail('本戦出場者が2名以上必要です。');
  c.tournamentEntrants=randomShuffle(eligible,random);
  return c;
}
export function swapTournamentSeed(c:Competition,first:string,second:string){
  if(c.status!=='draw'&&c.status!=='robin')fail('本戦開始前のみ変更できます。');
  if(!c.tournamentEntrants?.includes(first)||!c.tournamentEntrants.includes(second))fail('抽選枠の選手を指定してください。');
  c.tournamentEntrants=c.tournamentEntrants.map(id=>id===first?second:id===second?first:id);return c;
}
export function changeTournamentSeed(c:Competition,index:number,replacement:string){
  if(c.status!=='draw'&&c.status!=='robin')fail('本戦開始前のみ変更できます。');
  if(!c.tournamentEntrants||!Number.isInteger(index)||index<0||index>=c.tournamentEntrants.length)fail('変更する抽選枠がありません。');
  if(!c.players.some(p=>p.id===replacement&&!p.deleted&&!p.withdrawn))fail('有効な参加者を選択してください。');
  if(c.tournamentEntrants.some((id,i)=>id===replacement&&i!==index))fail('参加者が重複しています。');
  c.tournamentEntrants[index]=replacement;return c;
}
export function setTournamentDraw(c:Competition,ids:string[]){
  if(!((c.status==='draw'&&c.settings.format==='tournament-only')||(c.status==='robin'&&c.matches.filter(m=>m.phase==='robin').every(done))))fail('本戦開始前のみ変更できます。');
  const previous=c.tournamentEntrants;
  if(!previous||!Array.isArray(ids)||ids.length!==previous.length||unique(ids).length!==ids.length)fail('参加者が重複しているか、枠数が一致しません。');
  const eligible=c.players.filter(p=>!p.deleted&&!p.withdrawn).map(p=>p.id);
  if(ids.some(id=>!eligible.includes(id)&&!previous.includes(id)))fail('登録済み参加者を選択してください。');
  c.tournamentEntrants=[...ids];return c;
}
export function startTournament(c:Competition,orderedEntrants:string[]){
  if(!(c.status==='draw'&&c.settings.format==='tournament-only')&&!(c.status==='robin'&&c.matches.filter(m=>m.phase==='robin').every(done)))fail('本戦を開始できません。');
  const registered=new Set(c.players.map(p=>p.id));
  if(orderedEntrants.some(id=>!registered.has(id)))fail('登録されていない選手が含まれています。');
  c.matches=[...c.matches.filter(m=>m.phase==='robin'),...tournamentSchedule(orderedEntrants,c.settings.elimination)];
  c.tournamentEntrants=[...orderedEntrants];c.status='tournament';c.startedAt??=Date.now();settle(c);return c;
}
export function startRobin(c:Competition){
  if(c.status!=='draw'||!c.robins.length||!c.matches.length)fail('ロビンの抽選を先に行ってください。');
  c.status='robin';c.startedAt=Date.now();settle(c);return c;
}
const inactive=(c:Competition,id:string|null)=>id!==null&&!!c.players.find(p=>p.id===id&&(p.deleted||p.withdrawn));
function mark(m:Match,state:Match['state'],winner:string|null,loser:string|null,score?:Score){
  m.state=state;m.winner=winner;m.loser=loser;if(score)m.result=score;delete m.board;delete m.calledAt;delete m.rescue;delete m.confirmations;
}
function requiredWins(c:Competition,m:Match){return m.phase==='robin'?c.settings.robinWins:c.settings.tournamentWins;}
function settleMatch(c:Competition,m:Match){
  if(done(m))return false;
  const [a,b]=sides(m,c.matches);if(!a.ready||!b.ready)return false;
  if(a.id===null||b.id===null){mark(m,a.id||b.id?'bye':'cancelled',a.id||b.id,null);return true;}
  const ia=inactive(c,a.id),ib=inactive(c,b.id);
  if(ia||ib){
    const w=requiredWins(c,m);
    if(ia&&ib)mark(m,'cancelled',null,null);
    else mark(m,'complete',ia?b.id:a.id,ia?a.id:b.id,{a:ia?0:w,b:ib?0:w,forfeit:true});
    return true;
  }
  return false;
}
export function settle(c:Competition){
  let changed=true;
  while(changed){
    changed=false;
    for(const m of c.matches)if(settleMatch(c,m))changed=true;
  }
  if(c.status!=='tournament')return c;
  const eligible=c.matches.filter(m=>m.phase!=='robin');
  const final=eligible.find(m=>m.id==='F1');
  if(c.settings.elimination==='double'&&final&&done(final)){
    const [a,b]=sides(final,c.matches);
    if(final.winner&&final.winner===b.id&&a.id&&b.id&&!inactive(c,a.id)&&!inactive(c,b.id)&&!eligible.some(m=>m.id==='F2')){
      c.matches.push({id:'F2',phase:'final',round:2,a:src(a.id),b:src(b.id),robinIds:[],state:'waiting'});
    }
  }
  const active=c.matches.filter(m=>m.phase!=='robin');
  if(active.length&&active.every(done)){
    const last=active.find(m=>m.id==='F2')??active.find(m=>m.id==='F1')??active.filter(m=>m.phase==='winners').at(-1);
    c.champion=last?.winner??null;c.status='finished';
  }
  return c;
}
export function readyMatches(c:Competition){
  const busy=new Set<string>();
  for(const m of c.matches.filter(m=>m.state==='called'||m.state==='playing'))for(const side of sides(m,c.matches))if(side.id)busy.add(side.id);
  return c.matches.filter(m=>{
    if(m.state!=='waiting'||(c.status==='robin'?m.phase!=='robin':c.status==='tournament'?m.phase==='robin':true))return false;
    const [a,b]=sides(m,c.matches);return a.ready&&b.ready&&!!a.id&&!!b.id&&!busy.has(a.id)&&!busy.has(b.id)&&!inactive(c,a.id)&&!inactive(c,b.id);
  });
}
export function robinFinished(c:Competition,id:string){
  const matches=c.matches.filter(m=>m.phase==='robin'&&m.robinIds.includes(id));
  return matches.length>0&&matches.every(done);
}
export function currentCall(m:Match):CallNotice|undefined{
  const notice=m.callHistory?.at(-1);return m.state==='called'&&notice?.board===m.board?notice:undefined;
}
export function ensureCall(m:Match,now=Date.now()){
  if(m.state!=='called'||!m.board)return undefined;
  const old=currentCall(m);if(old)return old;
  const notice:CallNotice={at:m.calledAt??now,board:m.board};(m.callHistory??=[]).push(notice);return notice;
}
export function callDeadline(c:Competition,m:Match){
  const n=currentCall(m);if(!n||m.rescue||n.sentA===undefined||n.sentB===undefined)return undefined;
  return Math.max(n.sentA,n.sentB)+c.settings.autoDisqualifyMinutes*60_000;
}
// Preview the next ready match for each occupied board. Do not announce
// speculative opponents or steal a board belonging to another active robin.
export function preNoticeCandidates(c:Competition):Match[]{
  if(!c.settings.preNotice||!['robin','tournament'].includes(c.status))return [];
  const occupied=new Set(c.matches.filter(m=>m.state==='called'||m.state==='playing').map(m=>m.board));
  const ready=readyMatches(c),result:Match[]=[],selected=new Set<string>();
  for(const board of c.settings.boards){
    if(!occupied.has(board))continue;
    const owners=c.robins.filter(r=>r.boards.includes(board));
    const canBorrow=owners.length>0&&owners.every(r=>robinFinished(c,r.id));
    const next=ready.find(m=>{
      if(result.includes(m)||sides(m,c.matches).some(s=>s.id&&selected.has(s.id)))return false;
      return c.status==='tournament'||canBorrow||m.robinIds.some(id=>owners.some(r=>r.id===id&&!robinFinished(c,id)));
    });
    if(!next)continue;
    result.push(next);for(const side of sides(next,c.matches))if(side.id)selected.add(side.id);
  }
  return result;
}
export function resendNotice(c:Competition,m:Match,r:Resend):Notice|undefined{
  if(!c.players.some(p=>p.id===r.playerId&&!p.withdrawn&&!p.deleted)||!sides(m,c.matches).some(s=>s.id===r.playerId))return undefined;
  const n=r.kind==='call'?currentCall(m):preNoticeCandidates(c).includes(m)?m.preNotice:undefined;
  return n&&n.at===r.noticeAt&&(r.kind==='pre'||(n as CallNotice).board===r.board)?n:undefined;
}
export function queueResend(c:Competition,matchId:string,kind:unknown,playerId:string,adminId:string,now=Date.now()){
  const m=c.matches.find(x=>x.id===matchId);
  if(!m|| (kind!=='call'&&kind!=='pre'))fail('通知を選択してください。');
  const n=kind==='call'?currentCall(m):m.preNotice;
  if(!n)fail('再送できる通知がありません。');
  const r:Resend={id:crypto.randomUUID(),kind,noticeAt:n.at,...(kind==='call'?{board:(n as CallNotice).board}:{}),playerId,adminId,at:now};
  if(!resendNotice(c,m,r))fail('現在の呼出・事前通知の対象者を選んでください。');
  if(m.resends?.some(x=>x.playerId===playerId&&x.noticeAt===n.at&&x.kind===kind&&now-x.at<30_000))fail('同じ選手への再送は30秒以上あけてください。');
  (m.resends??=[]).push(r);
  return c;
}
export function nextCallAction(c:Competition,now=Date.now()){
  const times:number[]=[];
  for(const m of c.matches)for(const r of m.resends??[]){
    if(r.attemptAt!==undefined||r.outcome)continue;
    if(!resendNotice(c,m,r))r.outcome='cancelled';else times.push(r.at);
  }
  if(!['robin','tournament'].includes(c.status))return undefined;
  for(const m of c.matches){if(m.state!=='called')continue;const n=ensureCall(m,now);if(!n)continue;
    if(n.sentA===undefined||n.sentB===undefined)times.push(n.attemptAt===undefined?n.at:n.attemptAt+60_000);
    else {const deadline=callDeadline(c,m);if(deadline!==undefined)times.push(deadline);}
  }
  if(preNoticeCandidates(c).some(m=>!m.preNotice))times.push(now);
  return times.length?Math.min(...times):undefined;
}
export function allocate(c:Competition,now=Date.now()){
  settle(c);
  if(!['robin','tournament'].includes(c.status))return c;
  const used=new Set(c.matches.filter(m=>m.state==='called'||m.state==='playing').map(m=>m.board));
  // First pass: every board is reserved for its active owning robins.
  // The second pass can borrow only after ALL owners of a shared board end.
  function assign(board:string,match:Match){match.board=board;match.state='called';match.calledAt=now;match.readyA=false;match.readyB=false;ensureCall(match,now);used.add(board);}
  for(const board of c.settings.boards){
    if(used.has(board))continue;
    const ready=readyMatches(c);
    if(c.status==='tournament'){if(ready[0])assign(board,ready[0]);continue;}
    const owners=c.robins.filter(r=>r.boards.includes(board));
    if(!owners.length)continue;
    const own=ready.find(m=>m.robinIds.some(id=>owners.some(r=>r.id===id&&!robinFinished(c,id))));
    if(own)assign(board,own);
  }
  if(c.status==='robin'){
    for(const board of c.settings.boards){
      if(used.has(board))continue;
      const owners=c.robins.filter(r=>r.boards.includes(board));
      if(!owners.length||!owners.every(r=>robinFinished(c,r.id)))continue;
      const ready=readyMatches(c);if(ready[0])assign(board,ready[0]);
    }
  }
  return c;
}
export function moveMatch(c:Competition,matchId:string,board:string,now=Date.now()){
  const m=c.matches.find(m=>m.id===matchId);if(!m||done(m))fail('変更できない試合です。');
  if(!c.settings.boards.includes(board))fail('未設定の台です。');
  if(c.matches.some(x=>x.id!==matchId&&['called','playing'].includes(x.state)&&x.board===board))fail('使用中の台です。');
  if(m.state==='waiting'){
    if(!readyMatches(c).some(x=>x.id===m.id))fail('まだ呼び出せない試合です。');
    m.state='called';m.calledAt=now;m.readyA=false;m.readyB=false;
  }
  if(m.state==='called'&&m.board!==board){m.calledAt=now;m.readyA=false;m.readyB=false;}
  m.board=board;ensureCall(m,now);return c;
}
export function arrive(c:Competition,matchId:string,playerId:string){
  const m=c.matches.find(m=>m.id===matchId);if(!m||!['called','playing'].includes(m.state))fail('呼び出し中の試合ではありません。');
  const [a,b]=sides(m,c.matches);if(a.id===playerId)m.readyA=true;else if(b.id===playerId)m.readyB=true;else fail('自分の試合ではありません。');
  if(m.readyA&&m.readyB)m.state='playing';return c;
}
export function requestRescue(c:Competition,matchId:string,playerId:string){
  const m=c.matches.find(m=>m.id===matchId);if(!m||m.state!=='called'||m.rescue==='accepted')fail('救済申請できません。');
  if(!sides(m,c.matches).some(s=>s.id===playerId))fail('自分の試合ではありません。');
  m.rescue='pending';return c;
}
export function resolveRescue(c:Competition,matchId:string,accept:boolean){
  const m=c.matches.find(m=>m.id===matchId);if(!m||m.rescue!=='pending')fail('救済申請がありません。');
  if(accept)m.rescue='accepted';else delete m.rescue;return c;
}
export function expireCalls(c:Competition,now=Date.now()){
  if(!['robin','tournament'].includes(c.status))return c;
  for(const m of c.matches){
    const deadline=callDeadline(c,m);
    if(deadline===undefined||now<deadline)continue;
    const [a,b]=sides(m,c.matches),w=requiredWins(c,m);
    if(m.readyA&&!m.readyB)mark(m,'complete',a.id,b.id,{a:w,b:0,forfeit:true});
    else if(m.readyB&&!m.readyA)mark(m,'complete',b.id,a.id,{a:0,b:w,forfeit:true});
    else if(!m.readyA&&!m.readyB)mark(m,'cancelled',null,null);
  }
  return allocate(c,now);
}
function validateScore(c:Competition,m:Match,score:Score){
  const win=requiredWins(c,m);
  if(!Number.isInteger(score.a)||!Number.isInteger(score.b)||score.a<0||score.b<0||!((score.a===win&&score.b<win)||(score.b===win&&score.a<win)))fail('規定のLeg先取を満たす結果を入力してください。');
  for(const value of [score.statsA,score.statsB])if(value!==undefined&&(!Number.isFinite(value)||value<0))fail('スタッツは0以上の数値です。');
}
export function submitResult(c:Competition,matchId:string,playerId:string,score:Score,admin=false,now=Date.now()){
  const m=c.matches.find(m=>m.id===matchId);if(!m||!['called','playing'].includes(m.state))fail('結果を入力できない試合です。');
  if(!admin&&m.state!=='playing')fail('両者が試合開始を確認してください。');
  const [a,b]=sides(m,c.matches);if(!a.id||!b.id)fail('対戦が決まっていません。');
  validateScore(c,m,score);
  const normalized:Score={a:score.a,b:score.b,...(score.statsA!==undefined?{statsA:score.statsA}:{}),...(score.statsB!==undefined?{statsB:score.statsB}:{})};
  const winner=score.a>score.b?a.id:b.id,loser=score.a>score.b?b.id:a.id;
  if(!admin){
    if(playerId!==a.id&&playerId!==b.id)fail('自分の試合ではありません。');
    if(m.phase==='robin'){
      m.confirmations??={};
      m.confirmations[playerId]={a:score.a,b:score.b,...(playerId===a.id&&score.statsA!==undefined?{statsA:score.statsA}:{}),...(playerId===b.id&&score.statsB!==undefined?{statsB:score.statsB}:{})};
      const sa=m.confirmations[a.id],sb=m.confirmations[b.id];
      if(!sa||!sb||sa.a!==sb.a||sa.b!==sb.b)return c;
      normalized.statsA=sa.statsA;normalized.statsB=sb.statsB;
    }else{
      if(playerId!==winner)fail('トーナメントの結果は勝者が入力してください。');
      if(playerId!==a.id)delete normalized.statsA;
      if(playerId!==b.id)delete normalized.statsB;
    }
  }
  mark(m,'complete',winner,loser,normalized);return allocate(c,now);
}
export function withdraw(c:Competition,id:string,deleted=false){
  const p=c.players.find(p=>p.id===id);if(!p)return c;
  p.withdrawn=true;if(deleted){p.deleted=true;p.name='削除されたユーザー';}
  if(c.status==='registration'){if(!deleted)c.players=c.players.filter(x=>x.id!==id);return c;}
  return allocate(c);
}
export type Rank={id:string;name:string;wins:number;losses:number;legDiff:number;legsWon:number;legsLost:number;stats:number;rank:number;withdrawn:boolean};
export function standings(c:Competition,robinId:string):Rank[]{
  const r=c.robins.find(r=>r.id===robinId);if(!r)return [];
  const rows=r.players.map(id=>{
    const p=c.players.find(p=>p.id===id)!;let wins=0,losses=0,legsWon=0,legsLost=0;const stats:number[]=[];
    for(const m of c.matches.filter(m=>m.phase==='robin'&&m.state==='complete'&&m.result)){
      const [a,b]=sides(m,c.matches),s=m.result!;
      if(a.id!==id&&b.id!==id)continue;
      if(m.winner===id)wins++;else if(m.loser===id)losses++;
      const isA=a.id===id;legsWon+=isA?s.a:s.b;legsLost+=isA?s.b:s.a;
      const value=isA?s.statsA:s.statsB;if(value!==undefined)stats.push(value);
    }
    return {id,name:p.name,wins,losses,legDiff:legsWon-legsLost,legsWon,legsLost,stats:stats.length?stats.reduce((s,x)=>s+x,0)/stats.length:0,rank:0,withdrawn:!!(p.withdrawn||p.deleted)};
  });
  function compare(a:Rank,b:Rank){return Number(a.withdrawn)-Number(b.withdrawn)||b.wins-a.wins||a.losses-b.losses||b.legDiff-a.legDiff||b.legsWon-a.legsWon||b.stats-a.stats||((c.tieOrder?.[a.id]??0)-(c.tieOrder?.[b.id]??0));}
  rows.sort(compare);rows.forEach((r,i)=>r.rank=i&&compare(rows[i-1],r)===0?rows[i-1].rank:i+1);return rows;
}
export function qualifying(c:Competition):string[]{
  if(!c.robins.every(r=>robinFinished(c,r.id)))fail('すべてのロビンを終了してください。');
  const lists=c.robins.map(r=>standings(c,r.id).filter(x=>!x.withdrawn));
  for(const list of lists){const n=c.settings.advancePerRobin;if(list[n]&&list[n-1]?.rank===list[n].rank)fail('通過枠の同率順位を管理者が決定してください。');}
  const result:string[]=[];
  for(let rank=0;rank<c.settings.advancePerRobin;rank++)for(const list of lists)if(list[rank])result.push(list[rank].id);
  return result;
}

// Corrections run against a clone. A changed matchup invalidates old calls,
// readiness and scores, but unaffected branches retain their results.
function snapshot(c:Competition,m:Match):CorrectionSnapshot{
  const [a,b]=sides(m,c.matches);
  return {matchId:m.id,phase:m.phase,playerA:a.id,playerB:b.id,state:m.state,...(m.result?{score:{...m.result}}:{})};
}
function qualificationKey(c:Competition){
  try{return JSON.stringify(qualifying(c).sort());}catch{return null;}
}
export function planCorrection(c:Competition,matchId:string,score:Score){
  const original=c.matches.find(m=>m.id===matchId);
  if(!original||original.state!=='complete'||!original.result)fail('確定済みの結果を選択してください。');
  const [a,b]=sides(original,c.matches);
  if(!a.ready||!b.ready||!a.id||!b.id)fail('対戦相手が確定していません。');
  if(!score||typeof score!=='object')fail('結果を入力してください。');
  validateScore(c,original,score);
  if(score.forfeit!==undefined&&typeof score.forfeit!=='boolean')fail('不戦勝の指定が不正です。');
  if(score.forfeit&&Math.min(score.a,score.b)!==0)fail('不戦勝・不戦敗は負けLeg数を0にしてください。');
  const normalized:Score={a:score.a,b:score.b,...(score.statsA!==undefined?{statsA:score.statsA}:{}),...(score.statsB!==undefined?{statsB:score.statsB}:{}),...(score.forfeit?{forfeit:true}:{})};
  const next=structuredClone(c),m=next.matches.find(x=>x.id===matchId)!;
  const winner=score.a>score.b?a.id:b.id,loser=score.a>score.b?b.id:a.id;
  if(original.result.forfeit&&winner!==original.winner&&inactive(next,winner))fail('棄権・削除済み選手を不戦勝から勝者へ変更できません。');
  mark(m,'complete',winner,loser,normalized);
  const affected:CorrectionSnapshot[]=[];
  const invalidated:Match[]=[];
  const archive=(old:Match)=>{affected.push(snapshot(c,old));invalidated.push(old);};
  let redraw=false;
  if(m.phase==='robin'&&c.tournamentEntrants?.length){
    const before=qualificationKey(c),after=qualificationKey(next);
    // If the cutoff cannot be resolved, require a fresh qualification decision.
    if(before!==after||after===null){
      redraw=true;for(const old of c.matches.filter(x=>x.phase!=='robin'))archive(old);
      next.matches=next.matches.filter(x=>x.phase==='robin');
      delete next.tournamentEntrants;delete next.champion;next.status='robin';
    }
  }else if(m.phase!=='robin'&&winner!==original.winner){
    // Schedule arrays are topological: WB, LB, then final.
    for(let i=0;i<next.matches.length;i++){
      const x=next.matches[i];
      if(x.phase==='robin'||x.id===matchId||x.id==='F2')continue;
      const old=c.matches.find(v=>v.id===x.id)!;
      if(JSON.stringify(sides(old,c.matches))===JSON.stringify(sides(x,next.matches)))continue;
      archive(old);
      next.matches[i]={id:x.id,phase:x.phase,round:x.round,a:x.a,b:x.b,robinIds:x.robinIds,state:'waiting'};
      settleMatch(next,next.matches[i]);
    }
    const oldReset=c.matches.find(x=>x.id==='F2');
    if(oldReset&&m.id!=='F2'){
      const f=next.matches.find(x=>x.id==='F1')!;
      const [fa,fb]=sides(f,next.matches);
      const stillRequired=done(f)&&f.winner===fb.id&&fa.id&&fb.id&&!inactive(next,fa.id)&&!inactive(next,fb.id);
      if(!stillRequired||oldReset.a.id!==fa.id||oldReset.b.id!==fb.id){
        archive(oldReset);next.matches=next.matches.filter(x=>x.id!=='F2');
      }
    }
  }
  // A correction to a final (including a reset final) can reopen or finish
  // an event. The engine recomputes champion and calls after confirmation.
  if(m.phase!=='robin'){next.status='tournament';delete next.champion;}
  const signature=JSON.stringify({revision:c.correctionRevision??0,status:c.status,original,score:normalized,redraw,entrants:c.tournamentEntrants,invalidated,players:c.players.map(p=>[p.id,!!p.withdrawn,!!p.deleted]),settings:c.settings});
  return {next,affected,redraw,signature,before:snapshot(c,original),after:normalized};
}
export function correctResult(c:Competition,matchId:string,score:Score,adminId:string,signature:unknown,now=Date.now()){
  const plan=planCorrection(c,matchId,score);
  if(signature!==plan.signature)fail('RETRY_OPERATION');
  const next=plan.next;
  next.correctionRevision=(c.correctionRevision??0)+1;
  (next.corrections??=[]).push({at:now,adminId,before:plan.before,after:plan.after,affected:plan.affected,redraw:plan.redraw,...(plan.redraw?{previousEntrants:[...c.tournamentEntrants!]}:{})});
  allocate(next,now);
  // Delete absent optional fields too, not just copy existing keys.
  for(const key of Object.keys(c) as (keyof Competition)[])if(!(key in next))delete c[key];
  Object.assign(c,next);
  return c;
}
