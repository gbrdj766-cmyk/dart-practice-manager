import { useEffect, useState } from 'react';
import {
  createUserWithEmailAndPassword, EmailAuthProvider, onIdTokenChanged,
  reauthenticateWithCredential, reload, sendEmailVerification, sendPasswordResetEmail,
  signInWithEmailAndPassword, signOut, updatePassword, updateProfile, verifyBeforeUpdateEmail,
} from 'firebase/auth';
import type { User } from 'firebase/auth';
import { auth } from './firebase';
import PracticeApp from './App';

type Account = { uid: string; email: string; displayName: string; emailVerified: boolean; token: string };
type Mode = 'login' | 'register' | 'reset';

const inputStyle = { boxSizing: 'border-box' as const, width: '100%', padding: 12, border: '1px solid #bbb', borderRadius: 8, fontSize: 16, margin: '6px 0 12px' };
const buttonStyle = { width: '100%', padding: 12, border: 0, borderRadius: 8, fontSize: 15, background: '#1769aa', color: 'white', marginBottom: 8 };
const panelStyle = { border: '1px solid #ddd', borderRadius: 12, padding: 16, marginBottom: 16 };
const linkStyle = { ...buttonStyle, background: '#555' };

function errorMessage(error: unknown) {
  const code = typeof error === 'object' && error && 'code' in error ? String(error.code) : '';
  const messages: Record<string, string> = {
    'auth/invalid-email': 'メールアドレスの形式を確認してください。',
    'auth/invalid-credential': 'メールアドレスまたはパスワードをご確認ください。',
    'auth/wrong-password': 'メールアドレスまたはパスワードをご確認ください。',
    'auth/user-not-found': 'メールアドレスまたはパスワードをご確認ください。',
    'auth/email-already-in-use': 'このアドレスでは登録できません。ログインまたはパスワード再設定をお試しください。',
    'auth/weak-password': 'パスワードをより長く、安全なものにしてください。',
    'auth/too-many-requests': '操作が多すぎます。少し時間をおいてお試しください。',
    'auth/network-request-failed': '通信できませんでした。接続をご確認ください。',
    'auth/operation-not-allowed': 'メール認証の利用設定が完了していません。管理者にお問い合わせください。',
    'auth/requires-recent-login': '安全のため再ログインしてからお試しください。',
    'auth/user-disabled': 'このアカウントは利用できません。',
  };
  return messages[code] || '操作を完了できませんでした。再度お試しください。';
}

async function snapshot(user: User): Promise<Account> {
  return {
    uid: user.uid, email: user.email || '', displayName: user.displayName || '',
    emailVerified: user.emailVerified, token: await user.getIdToken(),
  };
}

export default function AccountGate() {
  const [account, setAccount] = useState<Account | null>(null);
  const [ready, setReady] = useState(false);
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    let generation = 0;
    const unsubscribe = onIdTokenChanged(auth, async user => {
      const current = ++generation;
      try {
        const next = user && !user.isAnonymous ? await snapshot(user) : null;
        if (active && current === generation) {
          setAccount(next);
          setReady(true);
        }
      } catch {
        if (active && current === generation) {
          setAccount(null);
          setError('ログイン状態を確認できませんでした。もう一度ログインしてください。');
          setReady(true);
        }
      }
    });
    return () => { active = false; unsubscribe(); };
  }, []);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try { await action(); } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  async function refresh() {
    const user = auth.currentUser;
    if (!user || user.isAnonymous) return;
    await reload(user);
    await user.getIdToken(true);
    if (auth.currentUser?.uid === user.uid) setAccount(await snapshot(user));
  }

  function changeMode(next: Mode) {
    setMode(next); setError(''); setNotice(''); setPassword('');
  }

  async function submit() {
    await run(async () => {
      const address = email.trim();
      if (!address) return;
      if (mode === 'reset') {
        try { await sendPasswordResetEmail(auth, address); }
        catch (e) {
          // アドレスの登録有無を画面から判別できないようにする
          if (!(typeof e === 'object' && e && 'code' in e && e.code === 'auth/user-not-found')) throw e;
        }
        setNotice('登録されているアドレスであれば、再設定メールが届きます。');
        return;
      }
      if (mode === 'register') {
        const { user } = await createUserWithEmailAndPassword(auth, address, password);
        setPassword('');
        await sendEmailVerification(user);
        setNotice('確認メールを送信しました。メール内のリンクを開いてください。');
      } else {
        await signInWithEmailAndPassword(auth, address, password);
        setPassword('');
        await refresh();
      }
    });
  }

  function logout() {
    void run(async () => {
      await signOut(auth);
      setAccount(null); setPassword(''); setDisplayName(''); setMode('login');
    });
  }

  if (!ready) return <main style={{ padding: 20 }}>ログイン状態を確認しています…</main>;

  const feedback = <>{error && <p role="alert" style={{ color: '#b3261e' }}>{error}</p>}{notice && <p role="status" style={{ color: '#176b45' }}>{notice}</p>}</>;

  if (!account || !account.emailVerified || !account.displayName.trim() || account.displayName.trim().length > 20) {
    return <main style={{ maxWidth: 480, margin: '24px auto', padding: 16, fontFamily: 'sans-serif', color: '#222' }}>
      <h1 style={{ fontSize: 24 }}>Darts Practice Manager</h1>
      <section style={panelStyle}>
        <h2 style={{ fontSize: 20, marginTop: 0 }}>{!account ? mode === 'login' ? 'ログイン' : mode === 'register' ? '共通アカウント登録' : 'パスワード再設定' : !account.emailVerified ? 'メールアドレス確認' : '表示名を設定'}</h2>
        {!account ? <>
          <p style={{ fontSize: 14, color: '#555' }}>練習会・大会アプリで共通のアカウントを使用します。</p>
          <form onSubmit={e => { e.preventDefault(); void submit(); }}>
            <label>メールアドレス<input type="email" required autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} style={inputStyle} /></label>
            {mode !== 'reset' && <label>パスワード<input type="password" required minLength={mode === 'register' ? 6 : undefined} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} value={password} onChange={e => setPassword(e.target.value)} style={inputStyle} /></label>}
            <button type="submit" style={buttonStyle} disabled={busy}>{busy ? '処理中…' : mode === 'login' ? 'ログイン' : mode === 'register' ? '登録する' : '再設定メールを送る'}</button>
          </form>
          {mode === 'login' ? <>
            <button style={linkStyle} disabled={busy} onClick={() => changeMode('register')}>新規登録</button>
            <button style={linkStyle} disabled={busy} onClick={() => changeMode('reset')}>パスワードを忘れた場合</button>
          </> : <button style={linkStyle} disabled={busy} onClick={() => changeMode('login')}>ログインに戻る</button>}
        </> : !account.emailVerified ? <>
          <p>{account.email} に送信された確認メールを開き、認証を完了してください。</p>
          <button style={buttonStyle} disabled={busy} onClick={() => void run(async () => {
            await refresh();
            if (!auth.currentUser?.emailVerified) setNotice('まだメール認証が完了していません。確認メールをご確認ください。');
          })}>認証が完了したことを確認</button>
          <button style={linkStyle} disabled={busy} onClick={() => void run(async () => {
            if (!auth.currentUser) return;
            await sendEmailVerification(auth.currentUser);
            setNotice('確認メールを再送しました。');
          })}>確認メールを再送する</button>
          <button style={linkStyle} disabled={busy} onClick={logout}>ログアウト</button>
        </> : <>
          <p>両アプリで使う名前です。後で自由に変更できます。</p>
          <form onSubmit={e => { e.preventDefault(); void run(async () => {
            const name = displayName.trim();
            if (!name || name.length > 20 || !auth.currentUser) return;
            await updateProfile(auth.currentUser, { displayName: name });
            await refresh();
          }); }}>
            <label>表示名<input required maxLength={20} value={displayName} onChange={e => setDisplayName(e.target.value)} style={inputStyle} /></label>
            <button style={buttonStyle} disabled={busy || !displayName.trim()}>保存する</button>
          </form>
          <button style={linkStyle} disabled={busy} onClick={logout}>ログアウト</button>
        </>}
        {feedback}
      </section>
    </main>;
  }

  return <>
    <div style={{ maxWidth: 760, margin: '16px auto 0', padding: '0 16px', fontFamily: 'sans-serif' }}>
      <AccountSettings key={account.uid} account={account} refresh={refresh} logout={logout} />
      {feedback}
    </div>
    <PracticeApp key={account.uid} accountUid={account.uid} displayName={account.displayName} idToken={account.token} />
  </>;
}

function AccountSettings({ account, refresh, logout }: { account: Account; refresh: () => Promise<void>; logout: () => void }) {
  const [name, setName] = useState(account.displayName);
  const [newEmail, setNewEmail] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => setName(account.displayName), [account.displayName]);

  async function run(action: (user: User) => Promise<string>) {
    const user = auth.currentUser;
    if (!user || user.uid !== account.uid || busy) return;
    setBusy(true); setFeedback(''); setFailed(false);
    try {
      setFeedback(await action(user));
    } catch (e) { setFeedback(errorMessage(e)); setFailed(true); }
    finally { setBusy(false); setCurrentPassword(''); }
  }

  async function reauthenticate(user: User) {
    if (!user.email || !currentPassword) throw new Error('再認証が必要です。');
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, currentPassword));
  }

  return <details style={panelStyle}>
    <summary style={{ cursor: 'pointer', fontWeight: 'bold' }}>アカウント設定　{account.displayName}</summary>
    <p style={{ fontSize: 13, overflowWrap: 'anywhere' }}>{account.email}</p>
    <form onSubmit={e => { e.preventDefault(); void run(async user => {
      const value = name.trim();
      if (!value || value.length > 20) return '表示名は1〜20文字で入力してください。';
      await updateProfile(user, { displayName: value }); await refresh();
      return '共通の表示名を変更しました。過去の参加記録の名前は変わりません。';
    }); }}>
      <label>表示名<input required maxLength={20} style={inputStyle} value={name} onChange={e => setName(e.target.value)} /></label>
      <button disabled={busy || !name.trim() || name.trim() === account.displayName} style={buttonStyle}>表示名を変更</button>
    </form>
    <details>
      <summary>メールアドレス・パスワード変更</summary>
      <p style={{ fontSize: 13 }}>本人確認のため現在のパスワードを入力してください。</p>
      <label>現在のパスワード<input type="password" autoComplete="current-password" style={inputStyle} value={currentPassword} onChange={e => setCurrentPassword(e.target.value)} /></label>
      <form onSubmit={e => { e.preventDefault(); void run(async user => {
        await reauthenticate(user);
        await verifyBeforeUpdateEmail(user, newEmail.trim());
        setNewEmail('');
        return '新しいメールアドレスに確認メールを送りました。認証が終わるまでアドレスは変わりません。';
      }); }}>
        <label>新しいメールアドレス<input required type="email" style={inputStyle} value={newEmail} onChange={e => setNewEmail(e.target.value)} /></label>
        <button disabled={busy || !currentPassword || !newEmail.trim()} style={buttonStyle}>確認メールを送信</button>
      </form>
      <form onSubmit={e => { e.preventDefault(); void run(async user => {
        await reauthenticate(user); await updatePassword(user, newPassword); setNewPassword(''); await refresh();
        return 'パスワードを変更しました。';
      }); }}>
        <label>新しいパスワード<input required type="password" minLength={6} autoComplete="new-password" style={inputStyle} value={newPassword} onChange={e => setNewPassword(e.target.value)} /></label>
        <button disabled={busy || !currentPassword || newPassword.length < 6} style={buttonStyle}>パスワードを変更</button>
      </form>
      <button style={linkStyle} disabled={busy} onClick={() => void run(async () => { await refresh(); return 'アカウント情報を更新しました。'; })}>認証後の情報を更新</button>
    </details>
    {feedback && <p role={failed ? 'alert' : 'status'} style={{ color: failed ? '#b3261e' : '#176b45' }}>{feedback}</p>}
    <button style={{ ...linkStyle, marginTop: 12 }} disabled={busy} onClick={logout}>ログアウト</button>
  </details>;
}
