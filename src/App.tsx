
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

      setMeetings((current) => [
        result.meeting!,
        ...current.filter((meeting) => meeting.id !== result.meeting!.id),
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

      setParticipants((current) => [...current, result.participant!]);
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
    } catch (error) {
      setAdminAuthenticated(false);
      setAdminStatus(error instanceof Error ? error.message : 'エラーが発生しました');
    } finally {
      setAdminLoading(false);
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
      `「${meeting.title}」を削除します。\n参加者データも削除されます。この操作は取り消せません。`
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

      setMasterMeetings((current) =>
        current.filter((item) => item.id !== meeting.id)
      );
      setMeetings((current) =>
        current.filter((item) => item.id !== meeting.id)
      );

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
  }

  function closeMeeting() {
    setSelectedMeeting(null);
    setParticipantAuthenticated(false);
    setAdminAuthenticated(false);
  }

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
        {authError && (
          <p style={{ color: '#c62828', marginBottom: 0 }}>{authError}</p>
        )}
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
              onChange={(event) => setTitle(event.target.value)}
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
          meetings.map((meeting) => (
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
          onChange={(event) => setMasterKey(event.target.value)}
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
              masterMeetings.map((meeting) => (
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
              onChange={(event) => setParticipantCode(event.target.value)}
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
              <p style={{ fontSize: 14, color: '#1769aa' }}>
                {participantStatus}
              </p>
            )}

            {participantAuthenticated && (
              <>
                <div style={{ marginTop: 20 }}>
                  <strong>参加者名（20文字以内）</strong>
                  <input
                    value={participantName}
                    onChange={(event) => setParticipantName(event.target.value)}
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
                    {participants.map((participant) => (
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
          }}>
            <h3 style={{ marginTop: 0 }}>管理者認証</h3>
            <p style={{ fontSize: 14, color: '#666' }}>
              管理者用コードを入力してください。
            </p>
            <input
              value={adminCode}
              onChange={(event) => setAdminCode(event.target.value)}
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

            {adminAuthenticated && (
              <p style={{ fontSize: 14 }}>
                管理者として認証されています。管理機能は次の段階で追加します。
              </p>
            )}
          </section>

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
