
import { useEffect, useState } from 'react';
import { signInAnonymously, getIdToken } from 'firebase/auth';
import { auth } from './firebase';

type Meeting = {
  id: string;
  title: string;
  createdAt: string;
};

type CreatedAccess = {
  title: string;
  participantCode: string;
  adminCode: string;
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

  useEffect(() => {
    let active = true;

    async function connect() {
      try {
        const credential = await signInAnonymously(auth);
        const token = await getIdToken(credential.user);

        const response = await fetch('/api/session', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });

        const sessionResult = await response.json() as {
          authenticated?: boolean;
          error?: string;
        };

        if (!response.ok || !sessionResult.authenticated) {
          throw new Error(sessionResult.error || '認証確認に失敗しました');
        }

        const meetingsResponse = await fetch('/api/meetings', {
          headers: {
            Authorization: `Bearer ${token}`,
          },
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
      setAuthError(
        error instanceof Error ? error.message : '不明なエラー'
      );
    } finally {
      setSaving(false);
    }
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
          <p style={{ color: '#c62828', marginBottom: 0 }}>
            {authError}
          </p>
        )}
      </section>

      {createdAccess && (
        <section style={{
          border: '2px solid #1769aa',
          padding: 16,
          borderRadius: 12,
          marginBottom: 24,
        }}>
          <h2 style={{ fontSize: 19, marginTop: 0 }}>
            練習会を作成しました
          </h2>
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
            このコードは作成時に表示されます。忘れないように控えてください。
          </p>
          <button
            onClick={() => setCreatedAccess(null)}
            style={{
              padding: 10,
              border: '1px solid #bbb',
              borderRadius: 8,
              background: 'white',
              width: '100%',
            }}
          >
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
        <h2 style={{ fontSize: 19, marginTop: 0 }}>
          練習会の管理
        </h2>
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
            <label style={{ display: 'block', marginBottom: 8 }}>
              練習会名
            </label>
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="例：12月ダーツ練習会"
              style={{
                boxSizing: 'border-box',
                width: '100%',
                padding: 12,
                border: '1px solid #bbb',
                borderRadius: 8,
                fontSize: 16,
                marginBottom: 12,
              }}
            />
            <button
              onClick={createMeeting}
              disabled={saving}
              style={{
                background: '#1769aa',
                color: 'white',
                border: 0,
                borderRadius: 8,
                padding: 12,
                width: '100%',
                fontSize: 15,
                opacity: saving ? 0.5 : 1,
              }}
            >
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
            <article
              key={meeting.id}
              style={{
                border: '1px solid #ddd',
                borderRadius: 10,
                padding: 16,
                marginBottom: 12,
              }}
            >
              <strong>{meeting.title}</strong>
              <p style={{
                color: '#888',
                fontSize: 13,
                marginBottom: 0,
              }}>
                作成日：{meeting.createdAt}
              </p>
            </article>
          ))
        )}
      </section>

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
