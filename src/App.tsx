
import { useState } from 'react';

type Page = 'home' | 'meeting';

export default function App() {
  const [page, setPage] = useState<Page>('home');
  const [meetingName, setMeetingName] = useState('');
  const [meetings, setMeetings] = useState<string[]>([]);

  const createMeeting = () => {
    const name = meetingName.trim();
    if (!name) return;
    setMeetings((current) => [...current, name]);
    setMeetingName('');
    setPage('meeting');
  };

  return (
    <main style={{
      maxWidth: 760,
      margin: '0 auto',
      padding: 20,
      fontFamily: 'sans-serif',
      color: '#222'
    }}>
      <h1>🎯 Dart Practice Manager</h1>
      <p>ダーツ練習会管理</p>

      {page === 'home' ? (
        <>
          <h2>練習会一覧</h2>
          <input
            value={meetingName}
            onChange={(e) => setMeetingName(e.target.value)}
            placeholder="練習会の名前"
            style={{ padding: 12, width: '70%' }}
          />
          <button onClick={createMeeting} style={{ padding: 12 }}>
            新しい練習会を作成
          </button>

          <h3>過去の練習会</h3>
          {meetings.length === 0 ? (
            <p>まだ練習会はありません。</p>
          ) : meetings.map((name, index) => (
            <button
              key={index}
              onClick={() => setPage('meeting')}
              style={{
                display: 'block',
                width: '100%',
                padding: 14,
                marginBottom: 8,
                textAlign: 'left'
              }}
            >
              {name}
            </button>
          ))}
        </>
      ) : (
        <>
          <button onClick={() => setPage('home')}>← 練習会一覧へ戻る</button>
          <h2>練習会ダッシュボード</h2>
          <p>練習会の基本画面です。</p>
          <p>次の工程で参加者・試合・成績の機能を追加します。</p>
        </>
      )}
    </main>
  );
}
