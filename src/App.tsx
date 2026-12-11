
import { useEffect, useState } from 'react';
import { signInAnonymously, getIdToken } from 'firebase/auth';
import { auth } from './firebase';

type Meeting = {
  id: string;
  title: string;
  createdAt: string;
  ownerUid?: string;
};

type Participant = {
  id: string;
  name: string;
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
};

type Match = {
  id: string;
  playerAId: string;
  playerAName: string;
  playerBId: string;
  playerBName: string;
  handicap?: boolean;
  boardNumber?: number;
  completed: boolean;
  aLegWins: number;
  bLegWins: number;
  createdAt: string;
  updatedAt: string;
  [key: string]: unknown;
};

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

function newLeg(): Leg {
  return {
    gameType: '501',
    winnerId: '',
    playerAStat: '',
    playerBStat: '',
  };
}

function average(values: number[]): string {
  if (!values.length) return '—';
  return (values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2);
}

export default function App() {
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [title, setTitle] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [authStatus, setAuthStatus] = useState('認証を確認しています...');
  const [authError, setAuthError] = useState('');
  const [idToken, setIdToken] = useState('');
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

  const [masterKey, setMasterKey] = useState('');
  const [masterMeetings, setMasterMeetings] = useState<Meeting[]>([]);
  const [masterStatus, setMasterStatus] = useState('');
  const [masterAuthenticated, setMasterAuthenticated] = useState(false);
  const [masterLoading, setMasterLoading] = useState(false);
  const [deletingMeetingId, setDeletingMeetingId] = useState('');

  const [playerAId, setPlayerAId] = useState('');
  const [playerBId, setPlayerBId] = useState('');
  const [boardNumber, setBoardNumber] = useState('');
  const [handicap, setHandicap] = useState(false);
  const [legs, setLegs] = useState<Leg[]>([newLeg(), newLeg(), newLeg()]);
  const [matchStatus, setMatchStatus] = useState('');
  const [matchSaving, setMatchSaving] = useState(false);
  const [matches, setMatches] = useState<Match[]>([]);
  const [matchesLoading, setMatchesLoading] = useState(false);
  const [matchesStatus, setMatchesStatus] = useState('');

  useEffect(() => {
    let active = true;

    async function connect() {
      try {
        const credential = await signInAnonymously(auth);
        const token = await getIdToken(credential.user);

        const response = await fetch('/api/session', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });

        const sessionResult = await response.json() as {
          authenticated?: boolean;
          error?: string;
        };

        if (!response.ok || !sessionResult.authenticated) {
          throw new Error(sessionResult.error || '認証確認に失敗しました');
        }

        const meetingsResponse = await fetch('/api/meetings', {
          headers: { Authorization: `Bearer ${token}` },
        });

        const meetingsResult = await meetingsResponse.json() as {
          meetings?: Meeting[];
          error?: string;
        };

        if (!meetingsResponse.ok) {
          throw new Error(meetingsResult.error || '練習会一覧を取得できませんでした');
        }

        if (active) {
          setIdToken(token);
          setMeetings(meetingsResult.meetings || []);
          setAuthStatus('認証済み・Firestore接続済み');
          setAuthError('');
        }
      } catch (error) {
        if (active) {
          setAuthStatus('接続できませんでした');
          setAuthError(error instanceof Error ? error.message : '不明なエラー');
        }
      }
    }

    connect();

    return () => {
      active = false;
    };
  }, []);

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
      const response = await fetch('/api/meetings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ title: name }),
      });

      const result = await response.json() as {
        meeting?: Meeting;
        participantCode?: string;
        adminCode?: string;
        error?: string;
      };

      if (!response.ok || !result.meeting) {
        throw new Error(result.error || '練習会を作成できませんでした');
      }

      setMeetings(current => [
        result.meeting!,
        ...current.filter(meeting => meeting.id !== result.meeting!.id),
      ]);

      setCreatedAccess({
        title: result.meeting.title,
        participantCode: result.participantCode || '',
        adminCode: result.adminCode || '',
      });

      setTitle('');
      setShowCreate(false);
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : '不明なエラー');
    } finally {
      setSaving(false);
    }
  }

  async function loadParticipants() {
    if (!selectedMeeting || !idToken || !participantCode.trim()) {
      setParticipantStatus('参加者用コードを入力してください。');
      return;
    }

    setParticipantLoading(true);
    setParticipantStatus('');

    try {
      const response = await fetch(
        `/api/meetings/${encodeURIComponent(selectedMeeting.id)}/participants`,
        {
          headers: {
            Authorization: `Bearer ${idToken}`,
            'X-Participant-Code': participantCode.trim().toUpperCase(),
          },
        }
      );

      const result = await response.json() as {
        participants?: Participant[];
        error?: string;
      };

      if (!response.ok) {
        if (result.error === 'INVALID_PARTICIPANT_CODE') {
          throw new Error('参加者用コードが違います。');
        }
        throw new Error(result.error || '参加者一覧を取得できませんでした');
      }

      setParticipants(result.participants || []);
      setParticipantAuthenticated(true);
      setParticipantStatus('認証しました。参加者を登録できます。');
    } catch (error) {
      setParticipantAuthenticated(false);
      setParticipants([]);
      setParticipantStatus(error instanceof Error ? error.message : 'エラーが発生しました');
    } finally {
      setParticipantLoading(false);
    }
  }

  async function addParticipant() {
    const name = participantName.trim();

    if (!selectedMeeting || !idToken) return;

    if (!name) {
      setParticipantStatus('参加者名を入力してください。');
      return;
    }

    setParticipantLoading(true);
    setParticipantStatus('');

    try {
      const response = await fetch(
        `/api/meetings/${encodeURIComponent(selectedMeeting.id)}/participants`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
            'X-Participant-Code': participantCode.trim().toUpperCase(),
          },
          body: JSON.stringify({ name }),
        }
      );

      const result = await response.json() as {
        participant?: Participant;
        error?: string;
      };

      if (!response.ok || !result.participant) {
        if (result.error === 'DUPLICATE_PARTICIPANT') {
          throw new Error('同じ名前の参加者がすでに登録されています。');
        }
        if (result.error === 'PARTICIPANT_LIMIT_REACHED') {
          throw new Error('参加者は最大16人までです。');
        }
        if (result.error === 'INVALID_PARTICIPANT_CODE') {
          throw new Error('参加者用コードが違います。');
        }
        throw new Error(result.error || '参加者を登録できませんでした');
      }

      setParticipants(current => [...current, result.participant!]);
      setParticipantName('');
      setParticipantStatus('参加者を登録しました。');
    } catch (error) {
      setParticipantStatus(error instanceof Error ? error.message : 'エラーが発生しました');
    } finally {
      setParticipantLoading(false);
    }
  }

  async function checkAdminCode() {
    if (!selectedMeeting || !idToken || !adminCode.trim()) {
      setAdminStatus('管理用コードを入力してください。');
      return;
    }

    setAdminLoading(true);
    setAdminStatus('');

    try {
      const response = await fetch(
        `/api/meetings/${encodeURIComponent(selectedMeeting.id)}/admin-check`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            adminCode: adminCode.trim().toUpperCase(),
          }),
        }
      );

      const result = await response.json() as {
        authorized?: boolean;
        error?: string;
      };

      if (!response.ok || !result.authorized) {
        if (result.error === 'INVALID_ADMIN_CODE') {
          throw new Error('管理用コードが違います。');
        }
        throw new Error(result.error || '管理者認証に失敗しました');
      }

      setAdminAuthenticated(true);
      setAdminStatus('管理者認証に成功しました。');
      await loadMatches(adminCode.trim().toUpperCase());
    } catch (error) {
      setAdminAuthenticated(false);
      setAdminStatus(error instanceof Error ? error.message : 'エラーが発生しました');
    } finally {
      setAdminLoading(false);
    }
  }

  async function loadMatches(code = adminCode.trim().toUpperCase()) {
    if (!selectedMeeting || !idToken || !code) return;

    setMatchesLoading(true);
    setMatchesStatus('');

    try {
      const response = await fetch(
        `/api/meetings/${encodeURIComponent(selectedMeeting.id)}/matches`,
        {
          headers: {
            Authorization: `Bearer ${idToken}`,
            'X-Admin-Code': code,
          },
        }
      );

      const result = await response.json() as {
        matches?: Match[];
        error?: string;
      };

      if (!response.ok) {
        throw new Error(result.error || '試合履歴を取得できませんでした');
      }

      setMatches(result.matches || []);
      setMatchesStatus('');
    } catch (error) {
      setMatchesStatus(error instanceof Error ? error.message : '試合履歴の取得に失敗しました');
    } finally {
      setMatchesLoading(false);
    }
  }

  async function saveMatch() {
    if (!selectedMeeting || !idToken || !adminCode.trim()) return;

    if (!playerAId || !playerBId || playerAId === playerBId) {
      setMatchStatus('対戦する2人を選択してください。');
      return;
    }

    if (legs.some(leg => !leg.winnerId)) {
      setMatchStatus('3レッグすべての勝者を選択してください。');
      return;
    }

    setMatchSaving(true);
    setMatchStatus('');

    try {
      const response = await fetch(
        `/api/meetings/${encodeURIComponent(selectedMeeting.id)}/matches`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
            'X-Admin-Code': adminCode.trim().toUpperCase(),
          },
          body: JSON.stringify({
            playerAId,
            playerBId,
            boardNumber: boardNumber ? Number(boardNumber) : null,
            handicap,
            legs: legs.map(leg => ({
              gameType: leg.gameType,
              winnerId: leg.winnerId,
              playerAStat: leg.playerAStat === '' ? null : Number(leg.playerAStat),
              playerBStat: leg.playerBStat === '' ? null : Number(leg.playerBStat),
            })),
          }),
        }
      );

      const result = await response.json() as {
        match?: Match;
        error?: string;
      };

      if (!response.ok || !result.match) {
        throw new Error(result.error || '試合を保存できませんでした');
      }

      setMatchStatus('試合を保存しました。');
      setPlayerAId('');
      setPlayerBId('');
      setBoardNumber('');
      setHandicap(false);
      setLegs([newLeg(), newLeg(), newLeg()]);
      await loadMatches();
    } catch (error) {
      setMatchStatus(error instanceof Error ? error.message : '試合の保存に失敗しました');
    } finally {
      setMatchSaving(false);
    }
  }

  function updateLeg(index: number, key: keyof Leg, value: string) {
    setLegs(current => current.map((leg, i) =>
      i === index ? { ...leg, [key]: value } : leg
    ));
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
      const response = await fetch('/api/master/meetings', {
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
        if (result.error === 'INVALID_MASTER_KEY') {
          throw new Error('マスターキーが違います。');
        }
        throw new Error(result.error || 'マスター管理の認証に失敗しました');
      }

      setMasterMeetings(result.meetings || []);
      setMasterAuthenticated(true);
      setMasterStatus(`認証成功。全${(result.meetings || []).length}件の練習会を取得しました。`);
    } catch (error) {
      setMasterAuthenticated(false);
      setMasterMeetings([]);
      setMasterStatus(error instanceof Error ? error.message : 'エラーが発生しました');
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
      const response = await fetch(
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
        throw new Error(result.error || '練習会を削除できませんでした');
      }

      setMasterMeetings(current => current.filter(item => item.id !== meeting.id));
      setMeetings(current => current.filter(item => item.id !== meeting.id));

      if (selectedMeeting?.id === meeting.id) {
        setSelectedMeeting(null);
      }

      setMasterStatus(`「${meeting.title}」を削除しました。`);
    } catch (error) {
      setMasterStatus(error instanceof Error ? error.message : '削除に失敗しました');
    } finally {
      setDeletingMeetingId('');
    }
  }

  function openMeeting(meeting: Meeting) {
    setSelectedMeeting(meeting);
    setParticipantCode('');
    setParticipantName('');
    setParticipants([]);
    setParticipantStatus('');
    setParticipantAuthenticated(false);
    setAdminCode('');
    setAdminStatus('');
    setAdminAuthenticated(false);
    setMatches([]);
    setMatchesStatus('');
    setMatchStatus('');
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
  }

  const completedMatches = matches.filter(match => match.completed);

  const playerStats = participants.map(player => {
    let played = 0;
    let wins = 0;
    let losses = 0;
    let legsWon = 0;
    let legsLost = 0;
    const oneZeroOne: number[] = [];
    const cricket: number[] = [];

    completedMatches.forEach(match => {
      const isA = match.playerAId === player.id;
      const isB = match.playerBId === player.id;
      if (!isA && !isB) return;

      played++;
      const won = isA ? match.aLegWins > match.bLegWins : match.bLegWins > match.aLegWins;
      if (won) wins++;
      else losses++;

      legsWon += isA ? match.aLegWins : match.bLegWins;
      legsLost += isA ? match.bLegWins : match.aLegWins;

      for (let i = 1; i <= 3; i++) {
        const game = String(match[`leg${i}Game`] || '');
        const statKey = isA ? `leg${i}AStat` : `leg${i}BStat`;
        const stat = Number(match[statKey]);

        if (match[statKey] !== undefined && match[statKey] !== null && Number.isFinite(stat)) {
          if (game === '501' || game === '701') oneZeroOne.push(stat);
          if (game === 'Cricket') cricket.push(stat);
        }
      }
    });

    const legTotal = legsWon + legsLost;

    return {
      id: player.id,
      name: player.name,
      played,
      wins,
      losses,
      legsWon,
      legsLost,
      legRate: legTotal ? legsWon / legTotal * 100 : 0,
      winRate: played ? wins / played * 100 : 0,
      oneZeroOne,
      cricket,
    };
  }).sort((a, b) => b.legRate - a.legRate || b.wins - a.wins);

  const opponentStats = (playerId: string) => {
    return participants
      .filter(opponent => opponent.id !== playerId)
      .map(opponent => {
        let played = 0;
        let wins = 0;
        let losses = 0;

        completedMatches.forEach(match => {
          const isA = match.playerAId === playerId && match.playerBId === opponent.id;
          const isB = match.playerBId === playerId && match.playerAId === opponent.id;

          if (!isA && !isB) return;

          played++;
          const won = isA
            ? match.aLegWins > match.bLegWins
            : match.bLegWins > match.aLegWins;

          if (won) wins++;
          else losses++;
        });

        return { ...opponent, played, wins, losses };
      })
      .filter(item => item.played > 0);
  };

  return (
    <main style={{
      maxWidth: 720,
      margin: '0 auto',
      padding: 20,
      fontFamily: 'sans-serif',
      color: '#222',
    }}>
      <header style={{ marginBottom: 28 }}>
        <h1 style={{ fontSize: 26, marginBottom: 6 }}>
          Darts Practice Manager
        </h1>
        <p style={{ color: '#666', margin: 0 }}>
          ダーツ練習会 管理アプリ
        </p>
      </header>

      <section style={{
        background: '#f4f5f7',
        padding: 14,
        borderRadius: 10,
        marginBottom: 24,
        fontSize: 14,
      }}>
        <strong>接続状態：</strong>
        <span>{authStatus}</span>
        {authError && <p style={{ color: '#c62828', marginBottom: 0 }}>{authError}</p>}
      </section>

      {createdAccess && (
        <section style={{
          border: '2px solid #1769aa',
          padding: 16,
          borderRadius: 12,
          marginBottom: 24,
        }}>
          <h2 style={{ fontSize: 19, marginTop: 0 }}>練習会を作成しました</h2>
          <p>{createdAccess.title}</p>
          <p>参加者用コード</p>
          <p style={{ fontSize: 22, fontWeight: 'bold', letterSpacing: 2 }}>
            {createdAccess.participantCode || '取得できませんでした'}
          </p>
          <p>管理者用コード</p>
          <p style={{ fontSize: 22, fontWeight: 'bold', letterSpacing: 2 }}>
            {createdAccess.adminCode || '取得できませんでした'}
          </p>
          <p style={{ fontSize: 13, color: '#666' }}>
            コードを忘れないように控えてください。
          </p>
          <button onClick={() => setCreatedAccess(null)} style={{
            padding: 10,
            border: '1px solid #bbb',
            borderRadius: 8,
            background: 'white',
            width: '100%',
          }}>
            閉じる
          </button>
        </section>
      )}

      <section style={{
        background: '#f4f5f7',
        padding: 20,
        borderRadius: 12,
        marginBottom: 24,
      }}>
        <h2 style={{ fontSize: 19, marginTop: 0 }}>練習会の管理</h2>
        <p style={{ color: '#666', fontSize: 14 }}>
          練習会を作成して、参加者や対戦結果を管理します。
        </p>
        <button
          onClick={() => setShowCreate(!showCreate)}
          disabled={!idToken}
          style={{
            background: '#222',
            color: 'white',
            border: 0,
            borderRadius: 8,
            padding: '12px 18px',
            fontSize: 15,
            width: '100%',
            opacity: idToken ? 1 : 0.5,
          }}
        >
          ＋ 新しい練習会を作成
        </button>

        {showCreate && (
          <div style={{ marginTop: 18 }}>
            <label style={{ display: 'block', marginBottom: 8 }}>練習会名</label>
            <input
              value={title}
              onChange={event => setTitle(event.target.value)}
              placeholder="例：12月ダーツ練習会"
              style={inputStyle}
            />
            <button onClick={createMeeting} disabled={saving} style={buttonStyle}>
              {saving ? '保存中...' : '作成する'}
            </button>
          </div>
        )}
      </section>

      <section>
        <h2 style={{ fontSize: 19 }}>練習会一覧</h2>
        {meetings.length === 0 ? (
          <p style={{
            color: '#888',
            textAlign: 'center',
            padding: 32,
            background: '#fafafa',
            borderRadius: 10,
          }}>
            まだ練習会はありません。
          </p>
        ) : (
          meetings.map(meeting => (
            <article key={meeting.id} style={{
              border: '1px solid #ddd',
              borderRadius: 10,
              padding: 16,
              marginBottom: 12,
            }}>
              <strong>{meeting.title}</strong>
              <p style={{ color: '#888', fontSize: 13, marginBottom: 10 }}>
                作成日：{meeting.createdAt}
              </p>
              <button onClick={() => openMeeting(meeting)} style={buttonStyle}>
                参加者・管理者メニュー
              </button>
            </article>
          ))
        )}
      </section>

      <section style={{
        marginTop: 32,
        border: '2px solid #555',
        borderRadius: 12,
        padding: 18,
      }}>
        <h2 style={{ fontSize: 19, marginTop: 0 }}>マスター管理</h2>
        <p style={{ fontSize: 14, color: '#666' }}>
          マスターキーで全練習会を管理します。通常の管理者コードとは別のキーです。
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
                  <p style={{ fontSize: 12, color: '#888', margin: '6px 0 10px' }}>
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
                    {deletingMeetingId === meeting.id ? '削除中...' : 'この練習会を削除'}
                  </button>
                </article>
              ))
            )}
          </div>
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
            <h3 style={{ marginTop: 0 }}>参加者登録</h3>
            <p style={{ fontSize: 14, color: '#666' }}>
              参加者用コードを入力して認証してください。
            </p>
            <input
              value={participantCode}
              onChange={event => setParticipantCode(event.target.value)}
              placeholder="参加者用コード"
              autoComplete="off"
              style={inputStyle}
            />
            <button
              onClick={loadParticipants}
              disabled={participantLoading}
              style={{ ...buttonStyle, background: '#222' }}
            >
              {participantLoading ? '確認中...' : '参加者用コードを確認'}
            </button>

            {participantStatus && (
              <p style={{ fontSize: 14, color: '#1769aa' }}>{participantStatus}</p>
            )}

            {participantAuthenticated && (
              <>
                <div style={{ marginTop: 20 }}>
                  <strong>参加者名（20文字以内）</strong>
                  <input
                    value={participantName}
                    onChange={event => setParticipantName(event.target.value)}
                    placeholder="参加者の名前"
                    maxLength={20}
                    style={{ ...inputStyle, marginTop: 8 }}
                  />
                  <button
                    onClick={addParticipant}
                    disabled={participantLoading || participants.length >= 16}
                    style={buttonStyle}
                  >
                    参加者を登録する
                  </button>
                </div>

                <h3 style={{ marginTop: 24 }}>
                  登録済み参加者（{participants.length}/16人）
                </h3>
                {participants.length === 0 ? (
                  <p style={{ color: '#888' }}>まだ参加者はいません。</p>
                ) : (
                  <ol>
                    {participants.map(participant => (
                      <li key={participant.id} style={{ padding: 5 }}>
                        {participant.name}
                      </li>
                    ))}
                  </ol>
                )}
              </>
            )}
          </section>

          <section style={{
            background: '#f4f5f7',
            padding: 15,
            borderRadius: 10,
            marginBottom: 20,
          }}>
            <h3 style={{ marginTop: 0 }}>管理者認証</h3>
            <p style={{ fontSize: 14, color: '#666' }}>
              管理者用コードを入力してください。
            </p>
            <input
              value={adminCode}
              onChange={event => setAdminCode(event.target.value)}
              placeholder="管理者用コード"
              autoComplete="off"
              style={inputStyle}
            />
            <button
              onClick={checkAdminCode}
              disabled={adminLoading}
              style={{ ...buttonStyle, background: '#333' }}
            >
              {adminLoading ? '確認中...' : '管理者コードを確認'}
            </button>

            {adminStatus && (
              <p style={{
                fontSize: 14,
                color: adminAuthenticated ? '#16803c' : '#c62828',
              }}>
                {adminStatus}
              </p>
            )}
          </section>

          {adminAuthenticated && (
            <>
              <section style={{
                border: '1px solid #bbb',
                padding: 15,
                borderRadius: 10,
                marginBottom: 20,
              }}>
                <h3 style={{ marginTop: 0 }}>試合記録</h3>
                <p style={{ color: '#666', fontSize: 13 }}>
                  3レッグ分の結果を入力して保存します。未入力のスタッツは集計対象外です。
                </p>

                {participants.length < 2 ? (
                  <p style={{ color: '#b3261e' }}>
                    試合を登録するには、参加者を2人以上登録してください。
                  </p>
                ) : (
                  <>
                    <label>プレイヤーA</label>
                    <select
                      value={playerAId}
                      onChange={event => {
                        setPlayerAId(event.target.value);
                        if (event.target.value === playerBId) setPlayerBId('');
                      }}
                      style={inputStyle}
                    >
                      <option value="">選択してください</option>
                      {participants.map(player => (
                        <option key={player.id} value={player.id}>{player.name}</option>
                      ))}
                    </select>

                    <label>プレイヤーB</label>
                    <select
                      value={playerBId}
                      onChange={event => {
                        setPlayerBId(event.target.value);
                        if (event.target.value === playerAId) setPlayerAId('');
                      }}
                      style={inputStyle}
                    >
                      <option value="">選択してください</option>
                      {participants.filter(player => player.id !== playerAId).map(player => (
                        <option key={player.id} value={player.id}>{player.name}</option>
                      ))}
                    </select>

                    <label>使用台</label>
                    <select
                      value={boardNumber}
                      onChange={event => setBoardNumber(event.target.value)}
                      style={inputStyle}
                    >
                      <option value="">未指定</option>
                      {[1, 2, 3, 4, 5].map(number => (
                        <option key={number} value={number}>{number}番台</option>
                      ))}
                    </select>

                    <label style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      margin: '8px 0 18px',
                    }}>
                      <input
                        type="checkbox"
                        checked={handicap}
                        onChange={event => setHandicap(event.target.checked)}
                      />
                      ハンデあり（参考記録）
                    </label>

                    {legs.map((leg, index) => (
                      <div key={index} style={{
                        border: '1px solid #ddd',
                        borderRadius: 8,
                        padding: 12,
                        marginBottom: 12,
                      }}>
                        <h4 style={{ marginTop: 0 }}>第{index + 1}レッグ</h4>

                        <label>ゲーム種別</label>
                        <select
                          value={leg.gameType}
                          onChange={event => updateLeg(index, 'gameType', event.target.value)}
                          style={inputStyle}
                        >
                          {games.map(game => (
                            <option key={game} value={game}>{game}</option>
                          ))}
                        </select>

                        <label>勝者</label>
                        <select
                          value={leg.winnerId}
                          onChange={event => updateLeg(index, 'winnerId', event.target.value)}
                          style={inputStyle}
                        >
                          <option value="">選択してください</option>
                          {playerAId && (
                            <option value={playerAId}>
                              {participants.find(player => player.id === playerAId)?.name || 'A'}
                            </option>
                          )}
                          {playerBId && (
                            <option value={playerBId}>
                              {participants.find(player => player.id === playerBId)?.name || 'B'}
                            </option>
                          )}
                        </select>

                        <p style={{ fontSize: 13, fontWeight: 'bold' }}>
                          スタッツ（任意入力）
                        </p>
                        <label>
                          {participants.find(player => player.id === playerAId)?.name || 'プレイヤーA'}
                          {leg.gameType === 'Cricket' ? ' MPR' : ' スタッツ'}
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={leg.playerAStat}
                          onChange={event => updateLeg(index, 'playerAStat', event.target.value)}
                          placeholder="未入力可"
                          style={inputStyle}
                        />
                        <label>
                          {participants.find(player => player.id === playerBId)?.name || 'プレイヤーB'}
                          {leg.gameType === 'Cricket' ? ' MPR' : ' スタッツ'}
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={leg.playerBStat}
                          onChange={event => updateLeg(index, 'playerBStat', event.target.value)}
                          placeholder="未入力可"
                          style={inputStyle}
                        />
                      </div>
                    ))}

                    <button
                      onClick={saveMatch}
                      disabled={matchSaving}
                      style={buttonStyle}
                    >
                      {matchSaving ? '保存中...' : 'この試合を保存'}
                    </button>

                    {matchStatus && (
                      <p style={{ color: matchStatus.includes('保存しました') ? '#16803c' : '#c62828' }}>
                        {matchStatus}
                      </p>
                    )}
                  </>
                )}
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
                  <p style={{ color: '#c62828' }}>{matchesStatus}</p>
                )}

                {matches.length === 0 ? (
                  <p style={{ color: '#888' }}>まだ試合記録はありません。</p>
                ) : (
                  matches.map(match => (
                    <article key={match.id} style={{
                      borderTop: '1px solid #ddd',
                      padding: '12px 0',
                    }}>
                      <strong>
                        {match.playerAName} vs {match.playerBName}
                      </strong>
                      <p style={{ margin: '6px 0', fontSize: 14 }}>
                        {match.aLegWins} - {match.bLegWins} レッグ
                        {match.completed ? '（試合終了）' : '（未決着）'}
                      </p>
                      <p style={{ margin: '4px 0', fontSize: 12, color: '#777' }}>
                        {match.boardNumber ? `${match.boardNumber}番台・` : ''}
                        {match.handicap ? 'ハンデあり・' : ''}
                        {new Date(match.createdAt).toLocaleString('ja-JP')}
                      </p>
                      {[1, 2, 3].map(number => (
                        <p key={number} style={{ margin: '4px 0', fontSize: 13 }}>
                          第{number}レッグ：
                          {String(match[`leg${number}Game`] || '')} ／
                          {match[`leg${number}WinnerId`] === match.playerAId
                            ? match.playerAName
                            : match[`leg${number}WinnerId`] === match.playerBId
                              ? match.playerBName
                              : '勝者未設定'}
                        </p>
                      ))}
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
                  完了した試合のみ集計します。順位はレッグ勝率順です。
                </p>
                <p>
                  完了試合数：<strong>{completedMatches.length}</strong> 試合
                </p>

                {playerStats.length === 0 ? (
                  <p style={{ color: '#888' }}>参加者がいません。</p>
                ) : (
                  playerStats.map((player, index) => (
                    <article key={player.id} style={{
                      borderTop: '1px solid #ddd',
                      padding: '12px 0',
                    }}>
                      <strong>
                        {index + 1}位　{player.name}
                      </strong>
                      <p style={{ margin: '6px 0', fontSize: 14 }}>
                        試合：{player.played}試合（{player.wins}勝{player.losses}敗）
                      </p>
                      <p style={{ margin: '6px 0', fontSize: 14 }}>
                        レッグ：{player.legsWon}勝{player.legsLost}敗
                      </p>
                      <p style={{ margin: '6px 0', fontSize: 14 }}>
                        レッグ勝率：{player.legsWon + player.legsLost
                          ? `${player.legRate.toFixed(1)}%`
                          : '—'}
                      </p>
                      <p style={{ margin: '6px 0', fontSize: 14 }}>
                        試合勝率：{player.played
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
                        <summary>対戦相手別の成績</summary>
                        {opponentStats(player.id).length === 0 ? (
                          <p style={{ color: '#888' }}>対戦記録はありません。</p>
                        ) : (
                          opponentStats(player.id).map(opponent => (
                            <p key={opponent.id} style={{ fontSize: 13 }}>
                              {opponent.name}：{opponent.wins}勝{opponent.losses}敗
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

          <button onClick={closeMeeting} style={{
            marginTop: 18,
            width: '100%',
            padding: 10,
            background: 'white',
            border: '1px solid #bbb',
            borderRadius: 8,
          }}>
            練習会一覧に戻る
          </button>
        </section>
      )}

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
