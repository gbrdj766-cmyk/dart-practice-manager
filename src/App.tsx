import { useEffect, useState } from 'react';
import { auth } from './firebase';

type Meeting = {
  id: string;
  title: string;
  createdAt: string;
  ownerUid?: string;
  selectedAwardsJson?: string;
};

type Participant = {
  id: string;
  name: string;
  isSelf?: boolean;
  accountDeleted?: boolean;
};

type CreatedAccess = {
  title: string;
  participantCode: string;
  adminCode: string;
};

type Leg = {
  gameType: string;
  winnerId: string;
  playerAStat: string;
  playerBStat: string;
  playerStats: Record<string, string>;
};

type Match = {
  id: string;
  playerAId: string;
  playerAName: string;
  playerBId: string;
  playerBName: string;
  matchType?: 'singles' | 'doubles';
  teamAIdsJson?: string;
  teamANamesJson?: string;
  teamBIdsJson?: string;
  teamBNamesJson?: string;
  handicap?: boolean;
  boardNumber?: number;
  completed: boolean;
  aLegWins: number;
  bLegWins: number;
  createdAt: string;
  updatedAt: string;
  awardsByPlayerJson?: string;
  selectedAwardsJson?: string;
  leg1PlayerAwardsJson?: string;
  leg2PlayerAwardsJson?: string;
  leg3PlayerAwardsJson?: string;
  [key: string]: unknown;
};

type AccessType = 'participant' | 'admin';

type TournamentTieGroup = { ids: string[]; names: string[]; legsWon: number; legRate: number };
type TournamentFinalRow = { id: string; name: string; rank: number; legsWon: number; legsLost: number; legRate: number; statScore: number | null; avg01: number | null; avgCricket: number | null };
type TournamentState = { status: 'open' | 'ended' | 'finalized'; tieGroups: TournamentTieGroup[]; notice: string; finalRanking: TournamentFinalRow[] };

const inputStyle = {
  boxSizing: 'border-box' as const,
  width: '100%',
  padding: 12,
  border: '1px solid #bbb',
  borderRadius: 8,
  fontSize: 16,
  marginBottom: 10,
};

const buttonStyle = {
  width: '100%',
  padding: 12,
  border: 0,
  borderRadius: 8,
  fontSize: 15,
  background: '#1769aa',
  color: 'white',
};

const games = ['501', '701', 'Cricket', 'Count Up'];
const awardOptions = ['LOW TON', 'HIGT TON', 'HIGH OUT', 'HAT TRICK', '3 IN A BED', 'TON 80', '3 IN THE BLACK', 'WHIT HORSE'];
const STORAGE_DAYS = 30;

function newLeg(): Leg {
  return {
    gameType: '501',
    winnerId: '',
    playerAStat: '',
    playerBStat: '',
    playerStats: {},
  };
}

function average(values: number[]): string {
  if (!values.length) return '—';
  return (
    values.reduce((sum, value) => sum + value, 0) / values.length
  ).toFixed(2);
}

function storageKey(accountUid: string, meetingId: string, type: AccessType): string {
  return `dart-access-${accountUid}-${meetingId}-${type}`;
}

function saveAccess(
  accountUid: string,
  meetingId: string,
  type: AccessType,
  code: string
) {
  try {
    localStorage.setItem(
      storageKey(accountUid, meetingId, type),
      JSON.stringify({
        code,
        expiresAt: Date.now() + STORAGE_DAYS * 24 * 60 * 60 * 1000,
      })
    );
  } catch {
    // 保存できない環境では、その場の認証だけで利用する
  }
}

function readAccess(
  accountUid: string,
  meetingId: string,
  type: AccessType
): string {
  try {
    const raw = localStorage.getItem(storageKey(accountUid, meetingId, type));
    if (!raw) return '';

    const saved = JSON.parse(raw) as {
      code?: string;
      expiresAt?: number;
    };

    if (
      !saved.code ||
      !saved.expiresAt ||
      saved.expiresAt < Date.now()
    ) {
      localStorage.removeItem(storageKey(accountUid, meetingId, type));
      return '';
    }

    return saved.code;
  } catch {
    return '';
  }
}

function clearAccess(accountUid: string, meetingId: string, type: AccessType) {
  try {
    localStorage.removeItem(storageKey(accountUid, meetingId, type));
  } catch {
    // 何もしない
  }
}

export default function App({ accountUid, displayName, idToken, onAccountBlocked }: { accountUid: string; displayName: string; idToken: string; onAccountBlocked: () => void }) {
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [title, setTitle] = useState('');
  const [createAwardOptions, setCreateAwardOptions] = useState<string[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [authStatus, setAuthStatus] = useState('認証を確認しています...');
  const [authError, setAuthError] = useState('');
  const [saving, setSaving] = useState(false);
  const [createdAccess, setCreatedAccess] = useState<CreatedAccess | null>(null);
  const [selectedMeeting, setSelectedMeeting] = useState<Meeting | null>(null);

  const [participantCode, setParticipantCode] = useState('');
  const [participantName, setParticipantName] = useState('');
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [participantStatus, setParticipantStatus] = useState('');
  const [participantAuthenticated, setParticipantAuthenticated] = useState(false);
  const [participantLoading, setParticipantLoading] = useState(false);

  const [adminCode, setAdminCode] = useState('');
  const [adminStatus, setAdminStatus] = useState('');
  const [adminAuthenticated, setAdminAuthenticated] = useState(false);
  const [adminLoading, setAdminLoading] = useState(false);

  const [activeAccessType, setActiveAccessType] =
    useState<AccessType>('participant');

  const [masterKey, setMasterKey] = useState('');
  const [masterMeetings, setMasterMeetings] = useState<Meeting[]>([]);
  const [masterStatus, setMasterStatus] = useState('');
  const [masterAuthenticated, setMasterAuthenticated] = useState(false);
  const [masterLoading, setMasterLoading] = useState(false);
  const [deletingMeetingId, setDeletingMeetingId] = useState('');

  const [playerAId, setPlayerAId] = useState('');
  const [playerBId, setPlayerBId] = useState('');
  const [matchType, setMatchType] = useState<'singles' | 'doubles'>('singles');
  const [teamAIds, setTeamAIds] = useState<string[]>(['', '']);
  const [teamBIds, setTeamBIds] = useState<string[]>(['', '']);
  const [boardNumber, setBoardNumber] = useState('');
  const [handicap, setHandicap] = useState(false);
  const [legs, setLegs] = useState<Leg[]>([
    newLeg(),
    newLeg(),
    newLeg(),
  ]);
  const [matchStatus, setMatchStatus] = useState('');
  const [matchSaving, setMatchSaving] = useState(false);
  const [matches, setMatches] = useState<Match[]>([]);
  const [matchesLoading, setMatchesLoading] = useState(false);
  const [matchesStatus, setMatchesStatus] = useState('');
  const [selectedAwardOptions, setSelectedAwardOptions] = useState<string[]>([]);
  const [newMatchAwards, setNewMatchAwards] = useState<Record<string, Record<string, Record<string, string>>>>({});
  const [recordDrafts, setRecordDrafts] = useState<Record<string, { stats: Record<string, Record<string, string>>; awards: Record<string, Record<string, Record<string, string>>> }>>({});
  const [recordSavingId, setRecordSavingId] = useState('');
  const [recordStatus, setRecordStatus] = useState<Record<string, string>>({});
  const [tournament, setTournament] = useState<TournamentState>({ status: 'open', tieGroups: [], notice: '', finalRanking: [] });
  const [tournamentBusy, setTournamentBusy] = useState(false);
  const [tournamentStatusMessage, setTournamentStatusMessage] = useState('');

  useEffect(() => {
    let active = true;

    async function connect() {
      try {
        const token = idToken;

        const response = await apiFetch('/api/session', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });

        const sessionResult = await response.json() as {
          authenticated?: boolean;
          error?: string;
        };

        if (!response.ok || !sessionResult.authenticated) {
          throw new Error(
            sessionResult.error || '認証確認に失敗しました'
          );
        }

        const meetingsResponse = await apiFetch('/api/meetings', {
          headers: { Authorization: `Bearer ${token}` },
        });

        const meetingsResult = await meetingsResponse.json() as {
          meetings?: Meeting[];
          error?: string;
        };

        if (!meetingsResponse.ok) {
          throw new Error(
            meetingsResult.error || '練習会一覧を取得できませんでした'
          );
        }

        if (active) {
          setMeetings(meetingsResult.meetings || []);
          setAuthStatus('認証済み・Firestore接続済み');
          setAuthError('');
        }
      } catch (error) {
        if (active) {
          setAuthStatus('接続できませんでした');
          setAuthError(
            error instanceof Error ? error.message : '不明なエラー'
          );
        }
      }
    }

    connect();

    return () => {
      active = false;
    };
  }, [accountUid]);

  // Firebase refreshes tokens as needed; never reuse a previous account's token.
  async function apiFetch(input: string, init: RequestInit = {}) {
    const user = auth.currentUser;
    if (!user || user.uid !== accountUid || user.isAnonymous || !user.emailVerified) {
      throw new Error('再ログインしてください。');
    }
    const token = await user.getIdToken();
    if (auth.currentUser?.uid !== accountUid) throw new Error('再ログインしてください。');
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    const response = await globalThis.fetch(input, { ...init, headers });
    if (response.status === 401 || response.status === 403) {
      const data = await response.clone().json().catch(() => ({})) as { error?: string };
      if (response.status === 401 || ['ACCOUNT_DELETING', 'PRACTICE_WITHDRAWN'].includes(data.error || '')) onAccountBlocked();
    }
    if (response.status === 409) {
      const data = await response.clone().json().catch(() => ({})) as { error?: string };
      if (data.error === 'RETRY_OPERATION') throw new Error('別の端末で操作がありました。もう一度お試しください。');
      if (data.error === 'PLAYER_ACCOUNT_DELETED') throw new Error('削除されたユーザーは新しい試合に登録できません。参加者一覧を更新してください。');
    }
    return response;
  }

  function accessHeaders(
    type: AccessType,
    code: string
  ): Record<string, string> {
    return type === 'admin'
      ? { 'X-Admin-Code': code }
      : { 'X-Participant-Code': code };
  }

  function currentCode(): string {
    return activeAccessType === 'admin'
      ? adminCode.trim().toUpperCase()
      : participantCode.trim().toUpperCase();
  }

  async function createMeeting() {
    const name = title.trim();

    if (!name) {
      alert('練習会名を入力してください。');
      return;
    }

    if (!idToken) {
      alert('認証が完了していません。');
      return;
    }

    setSaving(true);
    setAuthError('');

    try {
      const response = await apiFetch('/api/meetings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ title: name, selectedAwards: createAwardOptions }),
      });

      const result = await response.json() as {
        meeting?: Meeting;
        participantCode?: string;
        adminCode?: string;
        error?: string;
      };

      if (!response.ok || !result.meeting) {
        throw new Error(
          result.error || '練習会を作成できませんでした'
        );
      }

      setMeetings(current => [
        result.meeting!,
        ...current.filter(
          meeting => meeting.id !== result.meeting!.id
        ),
      ]);

      setCreatedAccess({
        title: result.meeting.title,
        participantCode: result.participantCode || '',
        adminCode: result.adminCode || '',
      });

      setTitle('');
      setCreateAwardOptions([]);
      setShowCreate(false);
    } catch (error) {
      setAuthError(
        error instanceof Error ? error.message : '不明なエラー'
      );
    } finally {
      setSaving(false);
    }
  }

  async function fetchParticipants(
    meeting: Meeting,
    token: string,
    type: AccessType,
    code: string
  ): Promise<Participant[]> {
    const response = await apiFetch(
      `/api/meetings/${encodeURIComponent(meeting.id)}/participants`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          ...accessHeaders(type, code),
        },
      }
    );

    const result = await response.json() as {
      participants?: Participant[];
      error?: string;
    };

    if (!response.ok) {
      throw new Error(
        result.error === 'INVALID_PARTICIPANT_CODE'
          ? 'コードが違います。'
          : result.error || '参加者一覧を取得できませんでした'
      );
    }

    return result.participants || [];
  }

  async function fetchMatches(
    meeting: Meeting,
    token: string,
    type: AccessType,
    code: string
  ): Promise<Match[]> {
    const response = await apiFetch(
      `/api/meetings/${encodeURIComponent(meeting.id)}/matches`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          ...accessHeaders(type, code),
        },
      }
    );

    const result = await response.json() as {
      matches?: Match[];
      tournamentStatus?: string;
      tieGroupsJson?: string;
      tournamentNotice?: string;
      finalRankingJson?: string;
      error?: string;
    };

    if (!response.ok) {
      throw new Error(
        result.error || '試合履歴を取得できませんでした'
      );
    }

    let tieGroups: TournamentTieGroup[] = [];
    let finalRanking: TournamentFinalRow[] = [];
    try { tieGroups = JSON.parse(result.tieGroupsJson || '[]'); } catch { tieGroups = []; }
    try { finalRanking = JSON.parse(result.finalRankingJson || '[]'); } catch { finalRanking = []; }
    setTournament({
      status: result.tournamentStatus === 'finalized' ? 'finalized' : result.tournamentStatus === 'ended' ? 'ended' : 'open',
      tieGroups,
      notice: result.tournamentNotice || '',
      finalRanking,
    });
    return result.matches || [];
  }

  async function authenticateParticipant(
    codeInput = participantCode
  ) {
    if (!selectedMeeting || !idToken || !codeInput.trim()) {
      setParticipantStatus('参加者用コードを入力してください。');
      return;
    }

    const code = codeInput.trim().toUpperCase();

    setParticipantLoading(true);
    setParticipantStatus('');

    try {
      const loadedParticipants = await fetchParticipants(
        selectedMeeting,
        idToken,
        'participant',
        code
      );

      const loadedMatches = await fetchMatches(
        selectedMeeting,
        idToken,
        'participant',
        code
      );

      setParticipants(loadedParticipants);
      setMatches(loadedMatches);
      setParticipantCode(code);
      setParticipantAuthenticated(true);
      setActiveAccessType('participant');
      saveAccess(accountUid, selectedMeeting.id, 'participant', code);
      setParticipantStatus('認証しました。試合結果の入力・確認ができます。');
      setMatchesStatus('');
    } catch (error) {
      setParticipantAuthenticated(false);
      setParticipantStatus(
        error instanceof Error ? error.message : '認証に失敗しました'
      );
      clearAccess(accountUid, selectedMeeting.id, 'participant');
    } finally {
      setParticipantLoading(false);
    }
  }

  async function addParticipant(asGuest = false) {
    const name = asGuest ? participantName.trim() : displayName.trim();

    if (!selectedMeeting || !idToken) return;

    const code = currentCode();

    if (!code) {
      setParticipantStatus('先にコード認証をしてください。');
      return;
    }

    if (!name) {
      setParticipantStatus('参加者名を入力してください。');
      return;
    }

    setParticipantLoading(true);
    setParticipantStatus('');

    try {
      const response = await apiFetch(
        `/api/meetings/${encodeURIComponent(selectedMeeting.id)}/participants`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
            ...accessHeaders(activeAccessType, code),
          },
          body: JSON.stringify(asGuest ? { name, guest: true } : { self: true }),
        }
      );

      const result = await response.json() as {
        participant?: Participant;
        error?: string;
      };

      if (!response.ok || !result.participant) {
        const messages: Record<string, string> = {
          DUPLICATE_PARTICIPANT: '同じ名前の参加者がすでに登録されています。',
          SELF_REGISTRATION_REQUIRED: 'ご自身のアカウントから登録してください。',
          PROFILE_REQUIRED: '表示名を設定してください。',
          PARTICIPANT_LIMIT_REACHED: '参加者は最大16人までです。',
          INVALID_PARTICIPANT_CODE: '参加者用コードが違います。',
        };

        throw new Error(
          messages[result.error || ''] ||
          result.error ||
          '参加者を登録できませんでした'
        );
      }

      setParticipants(current => current.some(player => player.id === result.participant!.id)
        ? current.map(player => player.id === result.participant!.id ? result.participant! : player)
        : [...current, result.participant!]);
      setParticipantName('');
      setParticipantStatus(asGuest ? '参加者を登録しました。' : '本人として参加登録しました。');
    } catch (error) {
      setParticipantStatus(
        error instanceof Error ? error.message : 'エラーが発生しました'
      );
    } finally {
      setParticipantLoading(false);
    }
  }

  async function checkAdminCode(codeInput = adminCode) {
    if (!selectedMeeting || !idToken || !codeInput.trim()) {
      setAdminStatus('管理用コードを入力してください。');
      return;
    }

    const code = codeInput.trim().toUpperCase();

    setAdminLoading(true);
    setAdminStatus('');

    try {
      const response = await apiFetch(
        `/api/meetings/${encodeURIComponent(selectedMeeting.id)}/admin-check`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ adminCode: code }),
        }
      );

      const result = await response.json() as {
        authorized?: boolean;
        error?: string;
      };

      if (!response.ok || !result.authorized) {
        throw new Error(
          result.error === 'INVALID_ADMIN_CODE'
            ? '管理者コードが違います。'
            : result.error || '管理者認証に失敗しました'
        );
      }

      const loadedParticipants = await fetchParticipants(
        selectedMeeting,
        idToken,
        'admin',
        code
      );

      const loadedMatches = await fetchMatches(
        selectedMeeting,
        idToken,
        'admin',
        code
      );

      setAdminCode(code);
      setAdminAuthenticated(true);
      setActiveAccessType('admin');
      setParticipants(loadedParticipants);
      setMatches(loadedMatches);
      saveAccess(accountUid, selectedMeeting.id, 'admin', code);
      setAdminStatus('管理者認証に成功しました。');
      setMatchesStatus('');
    } catch (error) {
      setAdminAuthenticated(false);
      setAdminStatus(
        error instanceof Error ? error.message : '認証に失敗しました'
      );
      clearAccess(accountUid, selectedMeeting.id, 'admin');
    } finally {
      setAdminLoading(false);
    }
  }

  async function loadMatches(
    code = currentCode(),
    type = activeAccessType
  ) {
    if (!selectedMeeting || !idToken || !code) return;

    setMatchesLoading(true);
    setMatchesStatus('');

    try {
      const loaded = await fetchMatches(
        selectedMeeting,
        idToken,
        type,
        code
      );
      setMatches(loaded);
    } catch (error) {
      setMatchesStatus(
        error instanceof Error ? error.message : '試合履歴の取得に失敗しました'
      );
    } finally {
      setMatchesLoading(false);
    }
  }

  async function endTournament() {
    if (!selectedMeeting || !idToken || !adminAuthenticated) return;
    if (!window.confirm('大会を終了します。終了後は新しい試合・参加者の追加ができなくなります。よろしいですか？')) return;
    setTournamentBusy(true);
    setTournamentStatusMessage('');
    try {
      const response = await apiFetch(`/api/meetings/${encodeURIComponent(selectedMeeting.id)}/tournament/end`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}`, 'X-Admin-Code': adminCode.trim().toUpperCase() },
      });
      const result = await response.json() as { tournamentStatus?: string; tieGroupsJson?: string; tournamentNotice?: string; finalRankingJson?: string; error?: string; count?: number };
      if (!response.ok) {
        if (result.error === 'UNFINISHED_MATCHES') throw new Error(`未完了の試合が${result.count || ''}件あります。すべての試合を完了してから終了してください。`);
        if (result.error === 'NO_MATCHES') throw new Error('試合記録がありません。試合を登録してから終了してください。');
        throw new Error(result.error || '大会を終了できませんでした。');
      }
      let tieGroups: TournamentTieGroup[] = [];
      try { tieGroups = JSON.parse(result.tieGroupsJson || '[]'); } catch { tieGroups = []; }
      setTournament({ status: 'ended', tieGroups, notice: result.tournamentNotice || '', finalRanking: [] });
      setTournamentStatusMessage('大会を終了しました。参加者全員にアプリ内で案内が表示されます。');
      await loadMatches(adminCode.trim().toUpperCase(), 'admin');
    } catch (error) {
      setTournamentStatusMessage(error instanceof Error ? error.message : '大会終了に失敗しました。');
    } finally { setTournamentBusy(false); }
  }

  async function finalizeTournament() {
    if (!selectedMeeting || !idToken || !adminAuthenticated) return;
    if (!window.confirm('現在入力されているスタッツで最終順位を確定します。未入力のスタッツは0として扱います。よろしいですか？')) return;
    setTournamentBusy(true);
    setTournamentStatusMessage('');
    try {
      const response = await apiFetch(`/api/meetings/${encodeURIComponent(selectedMeeting.id)}/tournament/finalize`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}`, 'X-Admin-Code': adminCode.trim().toUpperCase() },
      });
      const result = await response.json() as { tournamentStatus?: string; finalRankingJson?: string; error?: string };
      if (!response.ok) throw new Error(result.error || '最終順位を確定できませんでした。');
      let finalRanking: TournamentFinalRow[] = [];
      try { finalRanking = JSON.parse(result.finalRankingJson || '[]'); } catch { finalRanking = []; }
      setTournament(current => ({ ...current, status: 'finalized', finalRanking }));
      setTournamentStatusMessage('最終順位を確定しました。');
      await loadMatches(adminCode.trim().toUpperCase(), 'admin');
    } catch (error) {
      setTournamentStatusMessage(error instanceof Error ? error.message : '最終順位の確定に失敗しました。');
    } finally { setTournamentBusy(false); }
  }

  async function saveMatch() {
    if (!selectedMeeting || !idToken) return;
    if (tournament.status !== 'open') { setMatchStatus('大会終了後は新しい試合を登録できません。'); return; }
    const code = currentCode();
    if (!code) {
      setMatchStatus('先に参加者用コードまたは管理用コードで認証してください。');
      return;
    }
    const selectedA = matchType === 'singles' ? [playerAId] : teamAIds;
    const selectedB = matchType === 'singles' ? [playerBId] : teamBIds;
    const allIds = [...selectedA, ...selectedB];
    if (allIds.some(id => !id || !participants.some(p => p.id === id && !p.accountDeleted)) || new Set(allIds).size !== allIds.length) {
      setMatchStatus(matchType === 'singles'
        ? '対戦する2人を選択してください。'
        : '重複しない4人をA・B各チームに選択してください。');
      return;
    }
    const firstTwoSameWinner = Boolean(legs[0]?.winnerId) && legs[0].winnerId === legs[1]?.winnerId;
    if (!legs[0]?.winnerId || !legs[1]?.winnerId) {
      setMatchStatus('第1・第2レッグの勝者を選択してください。');
      return;
    }
    if (!firstTwoSameWinner && !legs[2]?.winnerId) {
      setMatchStatus('1勝1敗のため、第3レッグの勝者を選択してください。');
      return;
    }
    for (const legValues of Object.values(newMatchAwards)) {
      for (const playerValues of Object.values(legValues)) {
        for (const raw of Object.values(playerValues)) {
          const value = String(raw ?? '').trim();
          if (value !== '' && (!Number.isInteger(Number(value)) || Number(value) < 0)) {
            setMatchStatus('アワード回数は0以上の整数で入力してください。');
            return;
          }
        }
      }
    }
    setMatchSaving(true);
    setMatchStatus('');
    try {
      const response = await apiFetch(
        `/api/meetings/${encodeURIComponent(selectedMeeting.id)}/matches`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
            ...accessHeaders(activeAccessType, code),
          },
          body: JSON.stringify({
            matchType,
            playerAId: selectedA[0],
            playerBId: selectedB[0],
            teamAIds: selectedA,
            teamBIds: selectedB,
            boardNumber: boardNumber ? Number(boardNumber) : null,
            handicap,
            legs: legs.map((leg, index) => ({
              gameType: leg.gameType,
              winnerId: index === 2 && firstTwoSameWinner ? '' : leg.winnerId,
              playerAStat: matchType === 'singles' && !(index === 2 && firstTwoSameWinner) && leg.playerAStat !== '' ? Number(leg.playerAStat) : null,
              playerBStat: matchType === 'singles' && !(index === 2 && firstTwoSameWinner) && leg.playerBStat !== '' ? Number(leg.playerBStat) : null,
              playerStats: index === 2 && firstTwoSameWinner ? {} : Object.fromEntries(
                Object.entries(leg.playerStats || {}).filter(([id, value]) => allIds.includes(id) && value !== '').map(([id, value]) => [id, Number(value)])
              ),
              playerAwards: index === 2 && firstTwoSameWinner ? {} : Object.fromEntries(allIds.map(id => [id, Object.fromEntries(
                Object.entries(newMatchAwards[String(index + 1)]?.[id] || {})
                  .filter(([award, value]) => selectedAwardOptions.includes(award) && value !== '')
                  .map(([award, value]) => [award, Number(value)])
              )])),
            })),
          }),
        }
      );
      const result = await response.json() as { match?: Match; error?: string };
      if (!response.ok || !result.match) throw new Error(result.error || '試合を保存できませんでした');
      setMatchStatus('試合を保存しました。');
      setPlayerAId(''); setPlayerBId('');
      setTeamAIds(['', '']); setTeamBIds(['', '']);
      setBoardNumber(''); setHandicap(false); setMatchType('singles'); setNewMatchAwards({});
      setLegs([newLeg(), newLeg(), newLeg()]);
      await loadMatches(code, activeAccessType);
    } catch (error) {
      setMatchStatus(error instanceof Error ? error.message : '試合の保存に失敗しました');
    } finally { setMatchSaving(false); }
  }

  function updateLeg(
    index: number,
    key: keyof Leg,
    value: string
  ) {
    setLegs(current =>
      current.map((leg, i) =>
        i === index ? { ...leg, [key]: value } : leg
      )
    );
  }

  function updatePlayerLegStat(index: number, playerId: string, value: string) {
    setLegs(current => current.map((leg, i) => i === index
      ? { ...leg, playerStats: { ...(leg.playerStats || {}), [playerId]: value } }
      : leg));
  }

  function toggleSelectedAward(award: string) {
    setSelectedAwardOptions(current => current.includes(award)
      ? current.filter(item => item !== award)
      : [...current, award]);
  }

  function updateNewMatchAward(legNumber: string, playerId: string, award: string, value: string) {
    setNewMatchAwards(current => ({
      ...current,
      [legNumber]: {
        ...(current[legNumber] || {}),
        [playerId]: {
          ...(current[legNumber]?.[playerId] || {}),
          [award]: value,
        },
      },
    }));
  }

  function draftForMatch(match: Match) {
    const ids: string[] = match.matchType === 'doubles'
      ? [...safeJsonArray(match.teamAIdsJson), ...safeJsonArray(match.teamBIdsJson)]
      : [match.playerAId, match.playerBId];
    const stats: Record<string, Record<string, string>> = {};
    const awards: Record<string, Record<string, Record<string, string>>> = {};
    ids.forEach(id => { stats[id] = {}; awards[id] = {}; });
    for (let n = 1; n <= 3; n++) {
      const stored = safeJsonObject(match[`leg${n}PlayerStatsJson`]);
      const storedAwards = safeJsonObject(match[`leg${n}PlayerAwardsJson`]);
      ids.forEach(id => {
        const legacy = match.matchType === 'doubles' ? undefined
          : match[id === match.playerAId ? `leg${n}AStat` : `leg${n}BStat`];
        const value = stored[id] ?? legacy;
        if (value !== undefined && value !== null && value !== '') stats[id][String(n)] = String(value);
        const playerAwardCounts = storedAwards[id] && typeof storedAwards[id] === 'object'
          ? storedAwards[id] as Record<string, unknown> : {};
        awards[id][String(n)] = {};
        Object.entries(playerAwardCounts).forEach(([award, count]) => {
          awards[id][String(n)][award] = String(count);
        });
      });
    }
    return { stats, awards };
  }

  function ensureRecordDraft(match: Match) {
    setRecordDrafts(current => current[match.id] ? current : { ...current, [match.id]: draftForMatch(match) });
  }

  function updateRecordStat(matchId: string, playerId: string, legNumber: string, value: string) {
    setRecordDrafts(current => {
      const draft = current[matchId];
      if (!draft) return current;
      return { ...current, [matchId]: { ...draft, stats: { ...draft.stats, [playerId]: { ...(draft.stats[playerId] || {}), [legNumber]: value } } } };
    });
  }

  function updateRecordAward(matchId: string, playerId: string, legNumber: string, award: string, value: string) {
    setRecordDrafts(current => {
      const draft = current[matchId];
      if (!draft) return current;
      return { ...current, [matchId]: { ...draft, awards: {
        ...draft.awards,
        [playerId]: {
          ...(draft.awards[playerId] || {}),
          [legNumber]: { ...(draft.awards[playerId]?.[legNumber] || {}), [award]: value },
        },
      } } };
    });
  }

  async function saveIndividualRecord(match: Match) {
    if (!selectedMeeting || !idToken) return;
    const draft = recordDrafts[match.id] || draftForMatch(match);
    const code = currentCode();
    if (!code) return;
    setRecordSavingId(match.id);
    setRecordStatus(current => ({ ...current, [match.id]: '' }));
    try {
      const playerRecords: Record<string, { stats: Record<string, number | null>; awards: Record<string, Record<string, number | null>> }> = {};
      Object.keys(draft.stats).filter(playerId => activeAccessType === 'admin' || participants.some(p => p.id === playerId && p.isSelf)).forEach(playerId => {
        const stats: Record<string, number | null> = {};
        Object.entries(draft.stats[playerId] || {}).forEach(([leg, value]) => {
          const textValue = String(value ?? '').trim();
          if (textValue !== '' && (!Number.isFinite(Number(textValue)) || Number(textValue) < 0)) {
            throw new Error('スタッツは0以上の数値で入力してください。');
          }
          stats[leg] = textValue === '' ? null : Number(textValue);
        });
        const awards: Record<string, Record<string, number | null>> = {};
        Object.entries(draft.awards[playerId] || {}).forEach(([leg, values]) => {
          awards[leg] = {};
          Object.entries(values || {}).forEach(([award, raw]) => {
            const textValue = String(raw ?? '').trim();
            if (textValue !== '' && (!Number.isInteger(Number(textValue)) || Number(textValue) < 0)) {
              throw new Error('アワード回数は0以上の整数で入力してください。');
            }
            awards[leg][award] = textValue === '' ? null : Number(textValue);
          });
        });
        playerRecords[playerId] = { stats, awards };
      });
      if (!Object.keys(playerRecords).length) throw new Error('自分の記録のみ入力できます。');
      const response = await apiFetch(`/api/meetings/${encodeURIComponent(selectedMeeting.id)}/matches/${encodeURIComponent(match.id)}/individual-record`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}`, ...accessHeaders(activeAccessType, code) },
        body: JSON.stringify({ playerRecords }),
      });
      const result = await response.json() as { match?: Match; error?: string };
      if (!response.ok || !result.match) throw new Error(result.error === 'OWN_RECORD_ONLY' ? '自分の記録のみ入力できます。' : result.error === 'TOURNAMENT_CLOSED' ? '最終順位確定後は入力できません。' : result.error || '個人記録を保存できませんでした');
      setMatches(current => current.map(item => item.id === match.id ? result.match! : item));
      setRecordStatus(current => ({ ...current, [match.id]: '個人記録を保存しました。' }));
    } catch (error) {
      setRecordStatus(current => ({ ...current, [match.id]: error instanceof Error ? error.message : '保存に失敗しました' }));
    } finally {
      setRecordSavingId('');
    }
  }

  async function loadMasterMeetings() {
    if (!idToken) {
      setMasterStatus('認証が完了していません。');
      return;
    }

    if (!masterKey.trim()) {
      setMasterStatus('マスターキーを入力してください。');
      return;
    }

    setMasterLoading(true);
    setMasterStatus('');

    try {
      const response = await apiFetch('/api/master/meetings', {
        headers: {
          Authorization: `Bearer ${idToken}`,
          'X-Master-Key': masterKey.trim(),
        },
      });

      const result = await response.json() as {
        meetings?: Meeting[];
        error?: string;
      };

      if (!response.ok) {
        throw new Error(
          result.error === 'INVALID_MASTER_KEY'
            ? 'マスターキーが違います。'
            : result.error || 'マスター管理の認証に失敗しました'
        );
      }

      setMasterMeetings(result.meetings || []);
      setMasterAuthenticated(true);
      setMasterStatus(
        `認証成功。全${(result.meetings || []).length}件の練習会を取得しました。`
      );
    } catch (error) {
      setMasterAuthenticated(false);
      setMasterMeetings([]);
      setMasterStatus(
        error instanceof Error ? error.message : 'エラーが発生しました'
      );
    } finally {
      setMasterLoading(false);
    }
  }

  async function deleteMasterMeeting(meeting: Meeting) {
    if (!idToken || !masterKey) return;

    const confirmed = window.confirm(
      `「${meeting.title}」を削除します。\n参加者・試合データも削除されます。この操作は取り消せません。`
    );

    if (!confirmed) return;

    setDeletingMeetingId(meeting.id);
    setMasterStatus('');

    try {
      const response = await apiFetch(
        `/api/master/meetings/${encodeURIComponent(meeting.id)}`,
        {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${idToken}`,
            'X-Master-Key': masterKey.trim(),
          },
        }
      );

      const result = await response.json() as {
        deleted?: boolean;
        error?: string;
      };

      if (!response.ok || !result.deleted) {
        throw new Error(
          result.error || '練習会を削除できませんでした'
        );
      }

      setMasterMeetings(current =>
        current.filter(item => item.id !== meeting.id)
      );
      setMeetings(current =>
        current.filter(item => item.id !== meeting.id)
      );

      if (selectedMeeting?.id === meeting.id) {
        setSelectedMeeting(null);
      }

      setMasterStatus(`「${meeting.title}」を削除しました。`);
    } catch (error) {
      setMasterStatus(
        error instanceof Error ? error.message : '削除に失敗しました'
      );
    } finally {
      setDeletingMeetingId('');
    }
  }

  function openMeeting(meeting: Meeting) {
    setSelectedMeeting(meeting);
    try { setSelectedAwardOptions(JSON.parse(meeting.selectedAwardsJson || '[]')); } catch { setSelectedAwardOptions([]); }
    setParticipantCode(readAccess(accountUid, meeting.id, 'participant'));
    setAdminCode(readAccess(accountUid, meeting.id, 'admin'));
    setParticipantName('');
    setParticipants([]);
    setParticipantStatus('');
    setParticipantAuthenticated(false);
    setAdminStatus('');
    setAdminAuthenticated(false);
    setActiveAccessType('participant');
    setMatches([]);
    setMatchesStatus('');
    setMatchStatus('');
    setTournament({ status: 'open', tieGroups: [], notice: '', finalRanking: [] });
    setTournamentStatusMessage('');
    setNewMatchAwards({});
    // Keep the award options loaded from the selected meeting.
    setRecordDrafts({});
    setRecordStatus({});
    setPlayerAId('');
    setPlayerBId('');
    setBoardNumber('');
    setHandicap(false);
    setLegs([newLeg(), newLeg(), newLeg()]);
  }

  function closeMeeting() {
    setSelectedMeeting(null);
    setParticipantAuthenticated(false);
    setAdminAuthenticated(false);
    setParticipants([]);
    setMatches([]);
    setTournament({ status: 'open', tieGroups: [], notice: '', finalRanking: [] });
    setTournamentStatusMessage('');
  }

  function logoutAccess(type: AccessType) {
    if (!selectedMeeting) return;

    clearAccess(accountUid, selectedMeeting.id, type);

    if (type === 'participant') {
      setParticipantCode('');
      setParticipantAuthenticated(false);
      setParticipantStatus('参加者コードの保存を解除しました。');
    } else {
      setAdminCode('');
      setAdminAuthenticated(false);
      setAdminStatus('管理者コードの保存を解除しました。');
    }

    if (
      (type === 'participant' && activeAccessType === 'participant') ||
      (type === 'admin' && activeAccessType === 'admin')
    ) {
      if (type === 'admin' && participantAuthenticated) {
        setActiveAccessType('participant');
      } else if (type === 'participant' && adminAuthenticated) {
        setActiveAccessType('admin');
      } else {
        setMatches([]);
        setParticipants([]);
      }
    }
  }

  // 保存済みコードは、練習会を開くたびにサーバーで再認証する
  useEffect(() => {
    if (!selectedMeeting || !idToken) return;

    let active = true;

    async function restoreAccess() {
      const savedAdmin = readAccess(accountUid, selectedMeeting!.id, 'admin');
      const savedParticipant = readAccess(accountUid,
        selectedMeeting!.id,
        'participant'
      );

      if (savedAdmin) {
        try {
          const response = await apiFetch(
            `/api/meetings/${encodeURIComponent(selectedMeeting!.id)}/admin-check`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${idToken}`,
              },
              body: JSON.stringify({ adminCode: savedAdmin }),
            }
          );

          const result = await response.json() as {
            authorized?: boolean;
          };

          if (active && response.ok && result.authorized) {
            const loadedParticipants = await fetchParticipants(
              selectedMeeting!,
              idToken,
              'admin',
              savedAdmin
            );
            const loadedMatches = await fetchMatches(
              selectedMeeting!,
              idToken,
              'admin',
              savedAdmin
            );

            if (active) {
              setAdminCode(savedAdmin);
              setAdminAuthenticated(true);
              setActiveAccessType('admin');
              setParticipants(loadedParticipants);
              setMatches(loadedMatches);
              setAdminStatus('保存済みの管理者コードを再認証しました。');
            }
            return;
          }
        } catch {
          // 無効な保存コードは解除して次の認証を試す
        }

        clearAccess(accountUid, selectedMeeting!.id, 'admin');
      }

      if (savedParticipant) {
        try {
          const loadedParticipants = await fetchParticipants(
            selectedMeeting!,
            idToken,
            'participant',
            savedParticipant
          );
          const loadedMatches = await fetchMatches(
            selectedMeeting!,
            idToken,
            'participant',
            savedParticipant
          );

          if (active) {
            setParticipantCode(savedParticipant);
            setParticipantAuthenticated(true);
            setActiveAccessType('participant');
            setParticipants(loadedParticipants);
            setMatches(loadedMatches);
            setParticipantStatus('保存済みの参加者コードを再認証しました。');
          }
        } catch {
          clearAccess(accountUid, selectedMeeting!.id, 'participant');
        }
      }
    }

    restoreAccess();

    return () => {
      active = false;
    };
  }, [selectedMeeting, idToken]);

  const completedMatches = matches.filter(match => match.completed);
  const hasAccess = participantAuthenticated || adminAuthenticated;

  const playerStats = participants.map(player => {
    let played = 0, wins = 0, losses = 0, legsWon = 0, legsLost = 0;
    const oneZeroOne: number[] = [];
    const cricket: number[] = [];
    const awardCounts: Record<string, number> = {};
    completedMatches.forEach(match => {
      const teamA: string[] = match.matchType === 'doubles' ? safeJsonArray(match.teamAIdsJson) : [match.playerAId];
      const teamB: string[] = match.matchType === 'doubles' ? safeJsonArray(match.teamBIdsJson) : [match.playerBId];
      const isA = teamA.includes(player.id), isB = teamB.includes(player.id);
      if (!isA && !isB) return;
      played++;
      const won = isA ? Number(match.aLegWins) > Number(match.bLegWins) : Number(match.bLegWins) > Number(match.aLegWins);
      if (won) wins++; else losses++;
      legsWon += Number(isA ? match.aLegWins : match.bLegWins) || 0;
      legsLost += Number(isA ? match.bLegWins : match.aLegWins) || 0;
      for (let i = 1; i <= 3; i++) {
        const legAwards = safeJsonObject(match[`leg${i}PlayerAwardsJson`]);
        const playerAwards = legAwards[player.id] && typeof legAwards[player.id] === 'object'
          ? legAwards[player.id] as Record<string, unknown> : {};
        Object.entries(playerAwards).forEach(([award, count]) => {
          const numericCount = Number(count);
          if (Number.isFinite(numericCount) && numericCount > 0) awardCounts[award] = (awardCounts[award] || 0) + numericCount;
        });
        const game = String(match[`leg${i}Game`] || '');
        let raw: unknown;
        const stats = safeJsonObject(match[`leg${i}PlayerStatsJson`]);
        raw = stats[player.id];
        if ((raw === undefined || raw === null || raw === '') && match.matchType !== 'doubles') {
          raw = match[isA ? `leg${i}AStat` : `leg${i}BStat`];
        }
        if (raw !== undefined && raw !== null && raw !== '') {
          const stat = Number(raw);
          if (Number.isFinite(stat)) {
            if (game === '501' || game === '701') oneZeroOne.push(stat);
            if (game === 'Cricket') cricket.push(stat);
          }
        }
      }
    });
    const legTotal = legsWon + legsLost;
    return { id: player.id, name: player.name, played, wins, losses, legsWon, legsLost,
      legRate: legTotal ? legsWon / legTotal * 100 : 0, winRate: played ? wins / played * 100 : 0,
      oneZeroOne, cricket, awardCounts };
  }).sort((a,b) => b.legRate-a.legRate || b.legsWon-a.legsWon);

  const finalRankById = new Map<string, TournamentFinalRow>(tournament.finalRanking.map(row => [row.id, row] as [string, TournamentFinalRow]));
  const preliminaryRankById = new Map<string, number>();
  let preliminaryRank = 0;
  playerStats.forEach((player, index) => {
    const previous = playerStats[index - 1];
    if (index === 0 || !previous || Math.abs(player.legRate - previous.legRate) > 1e-9 || player.legsWon !== previous.legsWon) preliminaryRank = index + 1;
    preliminaryRankById.set(player.id, preliminaryRank);
  });
  const displayedPlayerStats = tournament.status === 'finalized'
    ? [...playerStats].sort((a, b) => (finalRankById.get(a.id)?.rank ?? 999) - (finalRankById.get(b.id)?.rank ?? 999))
    : playerStats;

  function safeJsonArray(value: unknown): string[] {
    try { const parsed = JSON.parse(String(value || '[]')); return Array.isArray(parsed) ? parsed.map(String) : []; }
    catch { return []; }
  }
  function safeJsonObject(value: unknown): Record<string, unknown> {
    try { const parsed = JSON.parse(String(value || '{}')); return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}; }
    catch { return {}; }
  }

  function opponentStats(playerId: string) {
    return participants.filter(opponent => opponent.id !== playerId).map(opponent => {
      let played = 0, wins = 0, losses = 0;
      completedMatches.forEach(match => {
        const teamA: string[] = match.matchType === 'doubles' ? safeJsonArray(match.teamAIdsJson) : [match.playerAId];
        const teamB: string[] = match.matchType === 'doubles' ? safeJsonArray(match.teamBIdsJson) : [match.playerBId];
        const playerSide = teamA.includes(playerId) ? 'A' : teamB.includes(playerId) ? 'B' : '';
        const opponentSide = teamA.includes(opponent.id) ? 'A' : teamB.includes(opponent.id) ? 'B' : '';
        if (!playerSide || !opponentSide || playerSide === opponentSide) return;
        played++;
        const won = playerSide === 'A' ? Number(match.aLegWins) > Number(match.bLegWins) : Number(match.bLegWins) > Number(match.aLegWins);
        if (won) wins++; else losses++;
      });
      return { ...opponent, played, wins, losses };
    }).filter(opponent => opponent.played > 0);
  }

  const activeParticipants = participants.filter(player => !player.accountDeleted);

  function participantLabel(player: Participant) {
    if (player.isSelf) return `${player.name}（自分）`;
    return participants.filter(p => p.name === player.name).length > 1
      ? `${player.name}（${player.id.slice(-4)}）` : player.name;
  }

  const selectedPlayerA = participants.find(
    player => player.id === playerAId
  );
  const selectedPlayerB = participants.find(
    player => player.id === playerBId
  );
  const selectedTeamA = teamAIds.map(id => participants.find(player => player.id === id)).filter(Boolean) as Participant[];
  const selectedTeamB = teamBIds.map(id => participants.find(player => player.id === id)).filter(Boolean) as Participant[];
  const selectedDoublesIds = [...teamAIds, ...teamBIds].filter(Boolean);

  return (
    <main style={{
      maxWidth: 760,
      margin: '0 auto',
      padding: 16,
      fontFamily: 'sans-serif',
      color: '#222',
    }}>
      <h1 style={{ fontSize: 24 }}>Darts Practice Manager</h1>

      <p style={{
        fontSize: 13,
        color: authError ? '#c62828' : '#16803c',
      }}>
        {authStatus}
        {authError ? `：${authError}` : ''}
      </p>

      <section style={{
        marginTop: 20,
        border: '1px solid #ddd',
        borderRadius: 12,
        padding: 16,
      }}>
        <h2 style={{ fontSize: 19, marginTop: 0 }}>練習会一覧</h2>

        <button
          onClick={() => setShowCreate(value => !value)}
          style={buttonStyle}
        >
          {showCreate ? '作成画面を閉じる' : '新しい練習会を作成'}
        </button>

        {showCreate && (
          <div style={{ marginTop: 16 }}>
            <input
              value={title}
              onChange={event => setTitle(event.target.value)}
              placeholder="練習会名"
              maxLength={80}
              style={inputStyle}
            />
            <details style={{ marginBottom: 14 }}>
              <summary style={{ fontSize: 14, fontWeight: 'bold' }}>大会全体で集計するアワードを設定（任意）</summary>
              <p style={{ fontSize: 12, color: '#666' }}>選択したアワードは、この大会のすべての試合で共通になります。初期状態はすべて集計対象外です。</p>
              {awardOptions.map(award => <label key={award} style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
                <input type="checkbox" checked={createAwardOptions.includes(award)} onChange={() => setCreateAwardOptions(current => current.includes(award) ? current.filter(item => item !== award) : [...current, award])} />{award}
              </label>)}
            </details>
            <button
              onClick={createMeeting}
              disabled={saving || !idToken}
              style={buttonStyle}
            >
              {saving ? '作成中...' : '練習会を作成する'}
            </button>
          </div>
        )}

        {createdAccess && (
          <div style={{
            marginTop: 16,
            padding: 14,
            background: '#fff8df',
            borderRadius: 8,
            overflowWrap: 'anywhere',
          }}>
            <strong>練習会を作成しました：{createdAccess.title}</strong>
            <p>参加者用コード</p>
            <strong style={{ fontSize: 22 }}>
              {createdAccess.participantCode}
            </strong>
            <p>管理者用コード</p>
            <strong style={{ fontSize: 22 }}>
              {createdAccess.adminCode}
            </strong>
            <p style={{ fontSize: 12, color: '#765' }}>
              コードを控えてください。管理者用コードは参加者に共有しないでください。
            </p>
            <button
              onClick={() => setCreatedAccess(null)}
              style={{ ...buttonStyle, background: '#555' }}
            >
              閉じる
            </button>
          </div>
        )}

        {meetings.length === 0 ? (
          <p style={{ color: '#888', marginTop: 18 }}>
            練習会はまだありません。
          </p>
        ) : (
          meetings.map(meeting => (
            <article key={meeting.id} style={{
              border: '1px solid #ddd',
              borderRadius: 8,
              padding: 12,
              marginTop: 12,
            }}>
              <strong>{meeting.title}</strong>
              <p style={{
                fontSize: 12,
                color: '#888',
                margin: '6px 0 10px',
              }}>
                作成日：{meeting.createdAt}
              </p>
              <button
                onClick={() => openMeeting(meeting)}
                style={buttonStyle}
              >
                この練習会を開く
              </button>
            </article>
          ))
        )}
      </section>



      {selectedMeeting && (
        <section style={{
          marginTop: 28,
          border: '2px solid #1769aa',
          borderRadius: 12,
          padding: 18,
        }}>
          <h2 style={{ fontSize: 20, marginTop: 0 }}>
            {selectedMeeting.title}
          </h2>

          <section style={{
            background: '#f4f5f7',
            padding: 15,
            borderRadius: 10,
            marginBottom: 20,
          }}>
            <h3 style={{ marginTop: 0 }}>参加者用コード</h3>
            <p style={{ fontSize: 14, color: '#666' }}>
              参加者用コードで認証すると、参加者登録・試合結果入力・履歴・成績を利用できます。
            </p>
            <input
              value={participantCode}
              onChange={event => setParticipantCode(event.target.value)}
              placeholder="参加者用コード"
              autoComplete="off"
              style={inputStyle}
            />
            <button
              onClick={() => authenticateParticipant()}
              disabled={participantLoading}
              style={{ ...buttonStyle, background: '#222' }}
            >
              {participantLoading ? '確認中...' : '参加者用コードで認証'}
            </button>

            {participantStatus && (
              <p style={{ fontSize: 14, color: '#1769aa' }}>
                {participantStatus}
              </p>
            )}

            {participantAuthenticated && (
              <button
                onClick={() => logoutAccess('participant')}
                style={{
                  ...buttonStyle,
                  background: '#777',
                  marginTop: 6,
                }}
              >
                参加者コードの保存を解除
              </button>
            )}
          </section>



          {hasAccess && (
            <>
              <p style={{
                padding: 10,
                background: '#e8f3eb',
                borderRadius: 8,
                fontSize: 14,
              }}>
                認証中：
                {activeAccessType === 'admin'
                  ? '管理者コード'
                  : '参加者コード'}
                （この端末では30日間保存）
              </p>

              {tournament.status !== 'open' && (
                <section style={{ border: '1px solid #d69b36', background: '#fff8e8', padding: 14, borderRadius: 10, marginBottom: 18 }}>
                  <strong>{tournament.status === 'finalized' ? '大会の最終順位が確定しました' : '大会終了・スタッツ入力のお願い'}</strong>
                  {tournament.notice && <p style={{ margin: '8px 0 0', lineHeight: 1.7 }}>{tournament.notice}</p>}
                  {tournament.status === 'ended' && tournament.tieGroups.length > 0 && <p style={{ margin: '8px 0 0', fontSize: 13, color: '#66552f' }}>該当する参加者は、試合履歴から各試合のスタッツを入力してください。入力しない場合は0として集計されます。</p>}
                  {tournament.status === 'ended' && <button onClick={() => loadMatches()} disabled={matchesLoading} style={{ ...buttonStyle, background: '#555', marginTop: 10 }}>{matchesLoading ? '確認中...' : '大会情報を更新'}</button>}
                </section>
              )}

              {adminAuthenticated && tournament.status === 'open' && (
                <section style={{ border: '1px solid #bbb', padding: 14, borderRadius: 10, marginBottom: 18 }}>
                  <h3 style={{ marginTop: 0 }}>大会管理</h3>
                  <p style={{ fontSize: 13, color: '#666' }}>すべての試合が完了したら大会を終了してください。終了後は新しい試合・参加者の追加ができなくなります。</p>
                  <button onClick={endTournament} disabled={tournamentBusy} style={{ ...buttonStyle, background: '#8b3d32' }}>{tournamentBusy ? '処理中...' : '大会を終了する'}</button>
                </section>
              )}

              {adminAuthenticated && tournament.status === 'ended' && (
                <section style={{ border: '1px solid #bbb', padding: 14, borderRadius: 10, marginBottom: 18 }}>
                  <h3 style={{ marginTop: 0 }}>最終順位の確定</h3>
                  <p style={{ fontSize: 13, color: '#666' }}>スタッツの入力が終わったら確定してください。未入力は0として扱います。</p>
                  <button onClick={finalizeTournament} disabled={tournamentBusy} style={{ ...buttonStyle, background: '#176b45' }}>{tournamentBusy ? '処理中...' : '最終順位を確定する'}</button>
                </section>
              )}
              {tournamentStatusMessage && <p style={{ color: tournamentStatusMessage.includes('失敗') || tournamentStatusMessage.includes('ありません') ? '#c62828' : '#16803c', fontSize: 13 }}>{tournamentStatusMessage}</p>}

              <section style={{
                border: '1px solid #bbb',
                padding: 15,
                borderRadius: 10,
                marginBottom: 20,
              }}>
                <h3 style={{ marginTop: 0 }}>参加者登録・一覧</h3>

                <p style={{ fontSize: 13, color: '#666' }}>
                  登録済み参加者：{activeParticipants.length}/16人
                </p>

                {participants.some(player => player.isSelf) ? (
                  <p style={{ color: '#176b45' }}>本人として参加登録済みです。</p>
                ) : (
                  <button
                    onClick={() => void addParticipant()}
                    disabled={participantLoading || activeParticipants.length >= 16 || tournament.status !== 'open'}
                    style={buttonStyle}
                  >
                    {participantLoading ? '登録中...' : `${displayName} として参加する`}
                  </button>
                )}
                {activeAccessType === 'admin' && (
                  <details style={{ marginTop: 12 }}>
                    <summary>管理者用：未連携の参加者を追加</summary>
                    <p style={{ fontSize: 13, color: '#666' }}>アカウントを持たない参加者用です。この登録は個人アカウントには紐付きません。</p>
                    <input
                      value={participantName}
                      onChange={event => setParticipantName(event.target.value)}
                      placeholder="参加者名（20文字以内）"
                      maxLength={20}
                      style={inputStyle}
                    />
                    <button
                      onClick={() => void addParticipant(true)}
                      disabled={participantLoading || activeParticipants.length >= 16 || tournament.status !== 'open'}
                      style={buttonStyle}
                    >未連携の参加者を登録</button>
                  </details>
                )}

                {participants.length === 0 ? (
                  <p style={{ color: '#888' }}>
                    まだ参加者はいません。
                  </p>
                ) : (
                  <ol>
                    {participants.map(participant => (
                      <li key={participant.id} style={{ padding: 5 }}>
                        {participantLabel(participant)}
                      </li>
                    ))}
                  </ol>
                )}
              </section>

              <section style={{
                border: '1px solid #d8dee8',
                padding: 14,
                borderRadius: 14,
                marginBottom: 20,
                background: '#fff',
                boxShadow: '0 2px 8px rgba(20, 35, 60, 0.05)',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
                  <h3 style={{ margin: 0, fontSize: 19 }}>試合を登録</h3>
                  <span style={{ fontSize: 11, color: '#526174', background: '#edf2f8', padding: '5px 9px', borderRadius: 20 }}>2勝先取・最大3レグ</span>
                </div>
                <p style={{ color: '#687386', fontSize: 12, lineHeight: 1.6, margin: '5px 0 16px' }}>
                  対戦相手と各レグの結果を入力してください。スタッツ・アワードは任意で、試合後にも入力できます。
                </p>
                {tournament.status !== 'open' ? (
                  <p style={{ color: '#8b3d32' }}>大会終了後のため、新しい試合は登録できません。</p>
                ) : activeParticipants.length < 2 ? (
                  <p style={{ color: '#b3261e' }}>試合を登録するには、参加者を2人以上登録してください。</p>
                ) : <>
                  <div style={{ marginBottom: 16 }}>
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 700, marginBottom: 7 }}>① 試合形式</label>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                      {([{ value: 'singles', label: 'シングルス' }, { value: 'doubles', label: 'ダブルス（2対2）' }] as const).map(option => (
                        <button
                          type="button"
                          key={option.value}
                          disabled={option.value === 'doubles' && activeParticipants.length < 4}
                          onClick={() => setMatchType(option.value)}
                          style={{
                            width: '100%', padding: '12px 8px', borderRadius: 9,
                            border: matchType === option.value ? '2px solid #1769aa' : '1px solid #cbd3df',
                            background: matchType === option.value ? '#eaf3fb' : '#fff',
                            color: matchType === option.value ? '#14558b' : '#344054',
                            fontSize: 14, fontWeight: matchType === option.value ? 700 : 500,
                            opacity: option.value === 'doubles' && activeParticipants.length < 4 ? 0.45 : 1,
                          }}
                        >{option.label}</button>
                      ))}
                    </div>
                  </div>

                  <div style={{ background: '#f6f8fb', border: '1px solid #e4e9f0', borderRadius: 11, padding: 12, marginBottom: 14 }}>
                    <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10 }}>② 対戦選手</div>
                    {matchType === 'singles' ? <>
                      <label style={{ display: 'block', fontSize: 12, color: '#596579', marginBottom: 5 }}>プレイヤー A</label>
                      <select value={playerAId} onChange={event => { setPlayerAId(event.target.value); if (event.target.value === playerBId) setPlayerBId(''); }} style={{ ...inputStyle, marginBottom: 12, background: '#fff' }}>
                        <option value="">選手を選択してください</option>
                        {activeParticipants.map(player => <option key={player.id} value={player.id}>{participantLabel(player)}</option>)}
                      </select>
                      <label style={{ display: 'block', fontSize: 12, color: '#596579', marginBottom: 5 }}>プレイヤー B</label>
                      <select value={playerBId} onChange={event => setPlayerBId(event.target.value === playerAId ? '' : event.target.value)} style={{ ...inputStyle, marginBottom: 0, background: '#fff' }}>
                        <option value="">選手を選択してください</option>
                        {activeParticipants.filter(player => player.id !== playerAId).map(player => <option key={player.id} value={player.id}>{participantLabel(player)}</option>)}
                      </select>
                    </> : <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 10px' }}>
                      {[{label:'チームA・1人目', values:teamAIds, setter:setTeamAIds, index:0},{label:'チームA・2人目', values:teamAIds, setter:setTeamAIds, index:1},{label:'チームB・1人目', values:teamBIds, setter:setTeamBIds, index:0},{label:'チームB・2人目', values:teamBIds, setter:setTeamBIds, index:1}].map(item => (
                        <div key={item.label}>
                          <label style={{ display: 'block', fontSize: 12, color: '#596579', marginBottom: 5 }}>{item.label}</label>
                          <select value={item.values[item.index]} onChange={event => item.setter(current => current.map((value,i) => i === item.index ? event.target.value : value))} style={{ ...inputStyle, background: '#fff' }}>
                            <option value="">選手を選択</option>
                            {activeParticipants.filter(player => !selectedDoublesIds.includes(player.id) || item.values[item.index] === player.id).map(player => <option key={player.id} value={player.id}>{participantLabel(player)}</option>)}
                          </select>
                        </div>
                      ))}
                    </div>}
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, alignItems: 'end', marginBottom: 14 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 12, color: '#596579', marginBottom: 5 }}>使用台</label>
                      <select value={boardNumber} onChange={event => setBoardNumber(event.target.value)} style={{ ...inputStyle, marginBottom: 0 }}>
                        <option value="">未指定</option>
                        {[1, 2, 3, 4, 5].map(number => <option key={number} value={number}>{number}番台</option>)}
                      </select>
                    </div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 7, minHeight: 44, fontSize: 12, color: '#596579', margin: 0 }}>
                      <input type="checkbox" checked={handicap} onChange={event => setHandicap(event.target.checked)} />
                      ハンデあり（参考記録）
                    </label>
                  </div>

                  <div style={{ background: '#f6f8fb', border: '1px solid #e4e9f0', borderRadius: 11, padding: 11, marginBottom: 14 }}>
                    <div style={{ fontSize: 13, fontWeight: 700 }}>大会で設定された集計アワード</div>
                    <p style={{ fontSize: 12, color: '#687386', margin: '5px 0 0', lineHeight: 1.5 }}>
                      {selectedAwardOptions.length ? selectedAwardOptions.join(' ・ ') : 'この大会ではアワードを集計しません。'}
                    </p>
                  </div>

                  <div style={{ fontSize: 13, fontWeight: 700, margin: '18px 0 9px' }}>③ レグ結果</div>
                  {legs.map((leg, index) => (
                    index === 2 && Boolean(legs[0]?.winnerId) && legs[0].winnerId === legs[1]?.winnerId
                      ? null
                      : <div key={index} style={{
                        border: '1px solid #dce3ec', borderRadius: 12, padding: 12,
                        marginBottom: 11, background: '#fff',
                      }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                          <strong style={{ fontSize: 15 }}>LEG {index + 1}</strong>
                          <span style={{ fontSize: 11, color: '#687386', background: '#f0f3f7', padding: '4px 8px', borderRadius: 20 }}>ゲーム・勝者を選択</span>
                        </div>
                        <label style={{ display: 'block', fontSize: 12, color: '#596579', marginBottom: 5 }}>ゲーム種別</label>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 5, marginBottom: 12 }}>
                          {games.map(game => (
                            <button type="button" key={game} onClick={() => updateLeg(index, 'gameType', game)} style={{
                              padding: '10px 2px', borderRadius: 8,
                              border: leg.gameType === game ? '2px solid #1769aa' : '1px solid #cbd3df',
                              background: leg.gameType === game ? '#eaf3fb' : '#fff',
                              color: leg.gameType === game ? '#14558b' : '#344054',
                              fontSize: 12, fontWeight: leg.gameType === game ? 700 : 500,
                            }}>{game}</button>
                          ))}
                        </div>
                        <label style={{ display: 'block', fontSize: 12, color: '#596579', marginBottom: 5 }}>勝者</label>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                          {(matchType === 'singles'
                            ? [{ id: playerAId, name: selectedPlayerA?.name || 'プレイヤーA' }, { id: playerBId, name: selectedPlayerB?.name || 'プレイヤーB' }].filter(player => player.id)
                            : [{ id: 'A', name: `チームA${selectedTeamA.length ? `：${selectedTeamA.map(p => p.name).join('・')}` : ''}` }, { id: 'B', name: `チームB${selectedTeamB.length ? `：${selectedTeamB.map(p => p.name).join('・')}` : ''}` }]
                          ).map(player => (
                            <button type="button" key={player.id} onClick={() => updateLeg(index, 'winnerId', player.id)} style={{
                              padding: '12px 7px', borderRadius: 9,
                              border: leg.winnerId === player.id ? '2px solid #16803c' : '1px solid #cbd3df',
                              background: leg.winnerId === player.id ? '#eaf6ee' : '#fff',
                              color: leg.winnerId === player.id ? '#176b35' : '#344054',
                              fontSize: 12, fontWeight: leg.winnerId === player.id ? 700 : 500,
                            }}>{player.name}</button>
                          ))}
                        </div>

                        <details style={{ marginTop: 12, borderTop: '1px solid #edf0f4', paddingTop: 9 }}>
                          <summary style={{ fontSize: 13, fontWeight: 'bold', color: '#315a7d', padding: '4px 0' }}>＋ スタッツ入力（任意・後から入力可）</summary>
                          <div style={{ paddingTop: 9 }}>
                            {(matchType === 'singles'
                              ? [{id:playerAId,name:selectedPlayerA?.name || 'プレイヤーA'},{id:playerBId,name:selectedPlayerB?.name || 'プレイヤーB'}].filter(p => p.id)
                              : [...selectedTeamA, ...selectedTeamB]
                            ).map(player => <div key={player.id} style={{ marginBottom: 8 }}>
                              <label style={{ display: 'block', fontSize: 12, marginBottom: 4 }}>{player.name}{leg.gameType === 'Cricket' ? ' Cricketスタッツ（80%）' : leg.gameType === 'Count Up' ? ' カウントアップスタッツ' : ' 01スタッツ（80%）'}</label>
                              <input type="number" min="0" step="0.01" value={matchType === 'singles' ? (player.id === playerAId ? leg.playerAStat : leg.playerBStat) : (leg.playerStats?.[player.id] || '')} onChange={event => matchType === 'singles' ? updateLeg(index, player.id === playerAId ? 'playerAStat' : 'playerBStat', event.target.value) : updatePlayerLegStat(index, player.id, event.target.value)} placeholder="未入力可" style={{ ...inputStyle, marginBottom: 0 }} />
                            </div>)}
                          </div>
                        </details>
                        {selectedAwardOptions.length > 0 && <details style={{ marginTop: 9, borderTop: '1px solid #edf0f4', paddingTop: 9 }}>
                          <summary style={{ fontSize: 13, fontWeight: 'bold', color: '#315a7d', padding: '4px 0' }}>＋ アワード回数入力（任意）</summary>
                          <div style={{ paddingTop: 9 }}>
                            {(matchType === 'singles'
                              ? [{id:playerAId,name:selectedPlayerA?.name || 'プレイヤーA'},{id:playerBId,name:selectedPlayerB?.name || 'プレイヤーB'}].filter(p => p.id)
                              : [...selectedTeamA, ...selectedTeamB]
                            ).map(player => <div key={player.id} style={{ marginTop: 8, padding: 9, background: '#f6f8fb', borderRadius: 9 }}>
                              <strong style={{ fontSize: 13 }}>{player.name}</strong>
                              {selectedAwardOptions.map(award => <div key={award} style={{ marginTop: 8 }}>
                                <label style={{ display: 'block', fontSize: 12, marginBottom: 4 }}>{award}</label>
                                <input type="number" min="0" step="1" value={newMatchAwards[String(index + 1)]?.[player.id]?.[award] || ''} onChange={event => updateNewMatchAward(String(index + 1), player.id, award, event.target.value)} placeholder="回数（未入力は0）" style={{ ...inputStyle, marginBottom: 0 }} />
                              </div>)}
                            </div>)}
                          </div>
                        </details>}
                      </div>
                  ))}

                  <button onClick={saveMatch} disabled={matchSaving} style={{ ...buttonStyle, padding: 15, borderRadius: 11, fontSize: 16, fontWeight: 700, marginTop: 5, boxShadow: '0 2px 5px rgba(23, 105, 170, 0.2)' }}>
                    {matchSaving ? '保存中...' : 'この試合を保存'}
                  </button>
                  {matchStatus && <p style={{ color: matchStatus.includes('保存しました') ? '#16803c' : '#c62828', fontSize: 13, marginBottom: 0 }}>{matchStatus}</p>}
                </>}
              </section>

              <section style={{
                border: '1px solid #bbb',
                padding: 15,
                borderRadius: 10,
                marginBottom: 20,
              }}>
                <h3 style={{ marginTop: 0 }}>試合履歴</h3>
                <button
                  onClick={() => loadMatches()}
                  disabled={matchesLoading}
                  style={{ ...buttonStyle, background: '#444' }}
                >
                  {matchesLoading ? '読み込み中...' : '試合履歴を更新'}
                </button>

                {matchesStatus && (
                  <p style={{ color: '#c62828' }}>
                    {matchesStatus}
                  </p>
                )}

                {matches.length === 0 ? (
                  <p style={{ color: '#888' }}>
                    まだ試合記録はありません。
                  </p>
                ) : (
                  matches.map(match => (
                    <article key={match.id} style={{
                      borderTop: '1px solid #ddd',
                      padding: '12px 0',
                    }}>
                      <strong>
                        {match.matchType === 'doubles'
                          ? `${safeJsonArray(match.teamANamesJson).join('・')} vs ${safeJsonArray(match.teamBNamesJson).join('・')}`
                          : `${match.playerAName} vs ${match.playerBName}`}
                      </strong>
                      {match.matchType === 'doubles' && <div style={{fontSize:12,color:'#666'}}>ダブルス（各選手のスタッツを個別集計）</div>}

                      <p style={{
                        margin: '6px 0',
                        fontSize: 14,
                      }}>
                        {match.aLegWins} - {match.bLegWins} レッグ
                        {match.completed ? '（試合終了）' : '（未決着）'}
                      </p>

                      <p style={{
                        margin: '4px 0',
                        fontSize: 12,
                        color: '#777',
                      }}>
                        {match.boardNumber
                          ? `${match.boardNumber}番台・`
                          : ''}
                        {match.handicap ? 'ハンデあり・' : ''}
                        {new Date(match.createdAt).toLocaleString('ja-JP')}
                      </p>

                      {[1, 2, 3].map(number => (
                        <p key={number} style={{
                          margin: '4px 0',
                          fontSize: 13,
                        }}>
                          {number === 3 &&
                          Number(match.aLegWins) + Number(match.bLegWins) === 2 &&
                          !match[`leg3WinnerId`]
                            ? '第3レッグ：実施なし'
                            : <>
                                第{number}レッグ：
                                {String(match[`leg${number}Game`] || '')} ／
                                {match.matchType === 'doubles'
                                  ? match[`leg${number}WinnerId`] === 'A'
                                    ? `チームA（${safeJsonArray(match.teamANamesJson).join('・')}）`
                                    : match[`leg${number}WinnerId`] === 'B'
                                      ? `チームB（${safeJsonArray(match.teamBNamesJson).join('・')}）`
                                      : '勝者未設定'
                                  : match[`leg${number}WinnerId`] === match.playerAId
                                    ? match.playerAName
                                    : match[`leg${number}WinnerId`] === match.playerBId
                                      ? match.playerBName : '勝者未設定'}
                              </>}
                        </p>
                      ))}
                      <details style={{ marginTop: 10 }} onToggle={event => { if ((event.currentTarget as HTMLDetailsElement).open) ensureRecordDraft(match); }}>
                        <summary>スタッツ・アワードを追加／修正</summary>
                        {(() => {
                          const draft = recordDrafts[match.id] || draftForMatch(match);
                          const ids: string[] = match.matchType === 'doubles' ? [...safeJsonArray(match.teamAIdsJson), ...safeJsonArray(match.teamBIdsJson)] : [match.playerAId, match.playerBId];
                          const names = match.matchType === 'doubles' ? [...safeJsonArray(match.teamANamesJson), ...safeJsonArray(match.teamBNamesJson)] : [match.playerAName, match.playerBName];
                          return <div style={{ marginTop: 10 }}>
                            {ids.map((playerId, playerIndex) => (activeAccessType === 'admin' || participants.some(p => p.id === playerId && p.isSelf)) && <div key={playerId} style={{ padding: 10, marginBottom: 10, background: '#f7f7f7', borderRadius: 8 }}>
                              <strong>{names[playerIndex]}</strong>
                              {[1,2,3].filter(n => !!match[`leg${n}Game`] && !(n === 3 && !match[`leg3WinnerId`] && Number(match.aLegWins) + Number(match.bLegWins) === 2)).map(n => <div key={n} style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid #ddd' }}>
                                <strong>第{n}レッグ・{String(match[`leg${n}Game`])}</strong>
                                <label>{String(match[`leg${n}Game`]) === 'Cricket' ? 'Cricketスタッツ（80%）' : String(match[`leg${n}Game`]) === 'Count Up' ? 'カウントアップスタッツ' : '01スタッツ（80%）'}</label>
                                <input type="number" min="0" step="0.01" value={draft.stats[playerId]?.[String(n)] || ''} onChange={event => updateRecordStat(match.id, playerId, String(n), event.target.value)} placeholder="未入力可" style={inputStyle} />
                                {(selectedAwardOptions.length > 0 ? selectedAwardOptions : safeJsonArray(match.selectedAwardsJson)).length > 0 && <>
                                  <p style={{ fontSize: 13, fontWeight: 'bold' }}>アワード回数</p>
                                  {(selectedAwardOptions.length > 0 ? selectedAwardOptions : safeJsonArray(match.selectedAwardsJson)).map(award => <div key={award} style={{ marginTop: 6 }}>
                                    <label>{award}</label>
                                    <input type="number" min="0" step="1" value={draft.awards[playerId]?.[String(n)]?.[award] || ''} onChange={event => updateRecordAward(match.id, playerId, String(n), award, event.target.value)} placeholder="0" style={inputStyle} />
                                  </div>)}
                                </>}
                              </div>)}
                            </div>)}
                            <button onClick={() => saveIndividualRecord(match)} disabled={recordSavingId === match.id || (activeAccessType !== 'admin' && !ids.some(id => participants.some(p => p.id === id && p.isSelf)))} style={buttonStyle}>{recordSavingId === match.id ? '保存中...' : '個人記録を保存'}</button>
                            {recordStatus[match.id] && <p style={{ color: recordStatus[match.id].includes('保存しました') ? '#16803c' : '#c62828' }}>{recordStatus[match.id]}</p>}
                          </div>;
                        })()}
                      </details>
                    </article>
                  ))
                )}
              </section>

              <section style={{
                border: '1px solid #bbb',
                padding: 15,
                borderRadius: 10,
              }}>
                <h3 style={{ marginTop: 0 }}>成績・ランキング</h3>
                <p style={{ fontSize: 13, color: '#666' }}>
                  完了した試合のみ集計します。順位はレグ勝率 → 勝ちレグ数 → スタッツ（独自の計算により算出）の順で決定します。
                </p>

                <p>
                  完了試合数：
                  <strong>{completedMatches.length}</strong> 試合
                </p>

                {playerStats.length === 0 ? (
                  <p style={{ color: '#888' }}>参加者がいません。</p>
                ) : (
                  displayedPlayerStats.map((player, index) => (
                    <article key={player.id} style={{
                      borderTop: '1px solid #ddd',
                      padding: '12px 0',
                    }}>
                      <strong>
                        {tournament.status === 'finalized' ? `${finalRankById.get(player.id)?.rank ?? index + 1}位` : `${preliminaryRankById.get(player.id) ?? index + 1}位`}　{player.name}
                      </strong>

                      <p style={{ margin: '6px 0', fontSize: 14 }}>
                        試合：{player.played}試合
                        （{player.wins}勝{player.losses}敗）
                      </p>

                      <p style={{ margin: '6px 0', fontSize: 14 }}>
                        レッグ：{player.legsWon}勝{player.legsLost}敗
                      </p>

                      <p style={{ margin: '6px 0', fontSize: 14 }}>
                        レッグ勝率：
                        {player.legsWon + player.legsLost
                          ? `${player.legRate.toFixed(1)}%`
                          : '—'}
                      </p>

                      <p style={{ margin: '6px 0', fontSize: 14 }}>
                        試合勝率：
                        {player.played
                          ? `${player.winRate.toFixed(1)}%`
                          : '—'}
                      </p>

                      <p style={{ margin: '6px 0', fontSize: 14 }}>
                        01平均：{average(player.oneZeroOne)}
                        （{player.oneZeroOne.length}件）
                      </p>

                      <p style={{ margin: '6px 0', fontSize: 14 }}>
                        Cricket MPR：{average(player.cricket)}
                        （{player.cricket.length}件）
                      </p>

                      <details style={{ marginTop: 8 }}>
                        <summary>アワード獲得数</summary>
                        {Object.keys(player.awardCounts).length === 0 ? <p style={{ color: '#888' }}>獲得記録はありません。</p> : awardOptions.filter(award => player.awardCounts[award]).map(award => <p key={award} style={{ fontSize: 13, margin: '4px 0' }}>{award}：{player.awardCounts[award]}回</p>)}
                      </details>

                      <details style={{ marginTop: 8 }}>
                        <summary>対戦相手別の成績</summary>
                        {opponentStats(player.id).length === 0 ? (
                          <p style={{ color: '#888' }}>
                            対戦記録はありません。
                          </p>
                        ) : (
                          opponentStats(player.id).map(opponent => (
                            <p key={opponent.id} style={{ fontSize: 13 }}>
                              {opponent.name}：
                              {opponent.wins}勝{opponent.losses}敗
                              （{opponent.played}試合）
                            </p>
                          ))
                        )}
                      </details>
                    </article>
                  ))
                )}
              </section>
            </>
          )}

          <section style={{
            background: '#f4f5f7',
            padding: 15,
            borderRadius: 10,
            marginBottom: 20,
          }}>
            <h3 style={{ marginTop: 0 }}>管理者認証</h3>
            <p style={{ fontSize: 14, color: '#666' }}>
              管理者コードでは参加者用機能に加えて、管理者機能を利用できます。
            </p>
            <input
              type="password"
              value={adminCode}
              onChange={event => setAdminCode(event.target.value)}
              placeholder="管理者用コード"
              autoComplete="off"
              style={inputStyle}
            />
            <button
              onClick={() => checkAdminCode()}
              disabled={adminLoading}
              style={{ ...buttonStyle, background: '#333' }}
            >
              {adminLoading ? '確認中...' : '管理者コードで認証'}
            </button>

            {adminStatus && (
              <p style={{
                fontSize: 14,
                color: adminAuthenticated ? '#16803c' : '#c62828',
              }}>
                {adminStatus}
              </p>
            )}

            {adminAuthenticated && (
              <button
                onClick={() => logoutAccess('admin')}
                style={{
                  ...buttonStyle,
                  background: '#777',
                  marginTop: 6,
                }}
              >
                管理者コードの保存を解除
              </button>
            )}
          </section>

          <button
            onClick={closeMeeting}
            style={{
              marginTop: 18,
              width: '100%',
              padding: 10,
              background: 'white',
              border: '1px solid #bbb',
              borderRadius: 8,
            }}
          >
            練習会一覧に戻る
          </button>
        </section>
      )}

      <details style={{ marginTop: 32 }}>
        <summary style={{
          padding: 14,
          border: "1px solid #bbb",
          borderRadius: 8,
          background: "#f4f5f7",
          fontWeight: "bold",
          cursor: "pointer",
        }}>
          マスター管理（必要なときだけ開く）
        </summary>
        <div style={{ paddingTop: 8 }}>
          <section style={{
        marginTop: 32,
        border: '2px solid #555',
        borderRadius: 12,
        padding: 18,
      }}>
        <h2 style={{ fontSize: 19, marginTop: 0 }}>マスター管理</h2>
        <p style={{ fontSize: 14, color: '#666' }}>
          マスターキーで全練習会を管理します。通常の管理者コードとは別のキーです。
          マスターキーは端末に保存されません。
        </p>
        <input
          type="password"
          value={masterKey}
          onChange={event => setMasterKey(event.target.value)}
          placeholder="マスターキー"
          autoComplete="off"
          style={inputStyle}
        />
        <button
          onClick={loadMasterMeetings}
          disabled={masterLoading || !idToken}
          style={{ ...buttonStyle, background: '#333' }}
        >
          {masterLoading ? '確認中...' : 'マスター認証・全件表示'}

        </button>

        {masterStatus && (
          <p style={{
            fontSize: 14,
            color: masterAuthenticated ? '#16803c' : '#c62828',
          }}>
            {masterStatus}
          </p>
        )}

        {masterAuthenticated && (
          <div style={{ marginTop: 20 }}>
            <h3>全練習会（{masterMeetings.length}件）</h3>
            {masterMeetings.length === 0 ? (
              <p style={{ color: '#888' }}>練習会はありません。</p>
            ) : (
              masterMeetings.map(meeting => (
                <article key={meeting.id} style={{
                  border: '1px solid #ddd',
                  borderRadius: 8,
                  padding: 12,
                  marginBottom: 10,
                }}>
                  <strong>{meeting.title}</strong>
                  <p style={{
                    fontSize: 12,
                    color: '#888',
                    margin: '6px 0 10px',
                  }}>
                    作成日：{meeting.createdAt}
                  </p>
                  <button
                    onClick={() => deleteMasterMeeting(meeting)}
                    disabled={deletingMeetingId === meeting.id}
                    style={{
                      ...buttonStyle,
                      background: '#b3261e',
                      opacity: deletingMeetingId === meeting.id ? 0.6 : 1,
                    }}
                  >
                    {deletingMeetingId === meeting.id
                      ? '削除中...'
                      : 'この練習会を削除'}
                  </button>
                </article>
              ))
            )}
          </div>
        )}
          </section>
        </div>
      </details>

      <footer style={{
        marginTop: 40,
        color: '#999',
        fontSize: 12,
        textAlign: 'center',
      }}>
        Darts Practice Manager
      </footer>
    </main>
  );
}