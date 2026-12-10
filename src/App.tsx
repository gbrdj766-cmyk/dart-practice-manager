
import { useState } from 'react';

type Meeting = {
  id: number;
  title: string;
  createdAt: string;
};

export default function App() {
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [title, setTitle] = useState('');
  const [showCreate, setShowCreate] = useState(false);

  function createMeeting() {
    const name = title.trim();

    if (!name) {
      alert('練習会名を入力してください。');
      return;
    }

    setMeetings((current) => [
      ...current,
      {
        id: Date.now(),
        title: name,
        createdAt: new Date().toLocaleDateString('ja-JP'),
      },
    ]);

    setTitle('');
    setShowCreate(false);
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
          style={{
            background: '#222',
            color: 'white',
            border: 0,
            borderRadius: 8,
            padding: '12px 18px',
            fontSize: 15,
            width: '100%',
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
              style={{
                background: '#1769aa',
                color: 'white',
                border: 0,
                borderRadius: 8,
                padding: 12,
                width: '100%',
                fontSize: 15,
              }}
            >
              作成する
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
