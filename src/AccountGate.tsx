import { useEffect, useRef, useState } from 'react';
import {
  createUserWithEmailAndPassword, EmailAuthProvider, onIdTokenChanged,
  reauthenticateWithCredential, reload, sendEmailVerification, sendPasswordResetEmail,
  signInWithEmailAndPassword, signOut, updatePassword, updateProfile, verifyBeforeUpdateEmail,
} from 'firebase/auth';
import type { User } from 'firebase/auth';
import { auth } from './firebase';
import PracticeApp from './App';
import { accountApi, AccountApiError } from './accountApi';
import type { PracticeAccess } from './accountApi';

type Account = { uid: string; email: string; displayName: string; emailVerified: boolean; token: string };
type Mode = 'login' | 'register' | 'reset';

const inputStyle = { boxSizing: 'border-box' as const, width: '100%', padding: 12, border: '1px solid #bbb', borderRadius: 8, fontSize: 16, margin: '6px 0 12px' };
const buttonStyle = { width: '100%', padding: 12, border: 0, borderRadius: 8, fontSize: 15, background: '#1769aa', color: 'white', marginBottom: 8 };
const panelStyle = { border: '1px solid #ddd', borderRadius: 12, padding: 16, marginBottom: 16 };
const linkStyle = { ...buttonStyle, background: '#555' };

function VerificationMailNotice() {
  return <aside style={{ padding: '12px', margin: '12px 0', background: '#fff8e6', border: '1px solid #e5c77c', borderRadius: 8, fontSize: 14, lineHeight: 1.5, color: '#644a0c' }}>
    <strong>認証メールが届かない場合</strong>
    <p style={{ margin: '4px 0 0' }}>迷惑メールフォルダに振り分けられている可能性があります。受信トレイと併せてご確認ください。</p>
  </aside>;
}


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
    PREVIEW_TEST_ONLY: 'テスト専用アカウントです。本番用のメールアドレスで登録・ログインしてください。',
    PREVIEW_TEST_ACCOUNT_REQUIRED: 'テスト用アカウント（メールアドレスの@直前に+dart-preview-1などを付けたもの）を使用してください。',
    PREVIEW_PRODUCTION_ACCOUNT: '本番の記録に紐付いているアカウントはテスト環境では使えません。',
    SESSION_INVALID: 'ログイン状態が無効です。再ログインしてください。',
    RECENT_LOGIN_REQUIRED: '本人確認の有効時間を過ぎました。もう一度パスワードを入力してください。',
    AUTH_MANAGEMENT_UNAVAILABLE: '認証サーバーの管理設定を確認できません。管理者にお問い合わせください。',
    AUTH_REVOKE_FAILED: '全端末ログアウトに失敗しました。時間をおいて再度お試しください。',
    AUTH_DELETE_FAILED: '記録の処理後、認証アカウントの削除に失敗しました。削除処理を再開してください。',
    TOURNAMENT_CLEANUP_REQUIRED: '大会側の記録の処理が必要です。管理者にお問い合わせください。',
    ACCOUNT_DELETING: 'アカウントの削除処理中です。',
    RETRY_OPERATION: '別の端末の操作と重なりました。再度お試しください。',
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
  const [access, setAccess] = useState<{ uid: string; state: PracticeAccess } | null>(null);
  const [accessError, setAccessError] = useState('');
  const accessGeneration = useRef(0);

  function updateAccess(uid: string, state: PracticeAccess) {
    if (auth.currentUser?.uid !== uid) return;
    accessGeneration.current++;
    setAccess({ uid, state });
    setAccessError('');
  }

  async function checkAccess(uid: string) {
    const generation = ++accessGeneration.current;
    try {
      const status = await accountApi<{ state: PracticeAccess }>(uid, 'status');
      if (generation !== accessGeneration.current || auth.currentUser?.uid !== uid) return;
      if (!['active', 'withdrawn', 'deleting'].includes(status.state)) throw new AccountApiError('ACCOUNT_OPERATION_FAILED');
      setAccess({ uid, state: status.state });
      setAccessError('');
    } catch (e) {
      if (generation !== accessGeneration.current || auth.currentUser?.uid !== uid) return;
      setAccess(null);
      if (e instanceof AccountApiError && e.code === 'SESSION_INVALID') {
        await signOut(auth);
        setNotice('ログイン状態が無効になりました。再度ログインしてください。');
      } else setAccessError(errorMessage(e));
    }
  }

  useEffect(() => {
    if (!account || !account.emailVerified || !account.displayName.trim() || account.displayName.trim().length > 20) {
      setAccess(null);
      accessGeneration.current++;
      return;
    }
    void checkAccess(account.uid);
    function onVisible() {
      if (document.visibilityState === 'visible') void checkAccess(account!.uid);
    }
    document.addEventListener('visibilitychange', onVisible);
    return () => { document.removeEventListener('visibilitychange', onVisible); };
  }, [account?.uid, account?.token, account?.emailVerified, account?.displayName]);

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
      setAccount(null); setAccess(null); setPassword(''); setDisplayName(''); setMode('login');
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
          {mode === 'register' && <VerificationMailNotice />}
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
          <VerificationMailNotice />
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

  if (!access || access.uid !== account.uid) {
    return <main style={{ maxWidth: 480, margin: '24px auto', padding: 16, fontFamily: 'sans-serif' }}>
      <h1 style={{ fontSize: 24 }}>Darts Practice Manager</h1>
      <section style={panelStyle}>
        {accessError ? <><p role="alert">{accessError}</p><button style={buttonStyle} onClick={() => void checkAccess(account.uid)}>再確認</button></> : <p>アカウント状態を確認しています…</p>}
        <button style={linkStyle} onClick={logout}>ログアウト</button>
      </section>
    </main>;
  }

  return <>
    <div style={{ maxWidth: 760, margin: '16px auto 0', padding: '0 16px', fontFamily: 'sans-serif' }}>
      {access.state !== 'deleting' && <AccountSettings key={account.uid} account={account} refresh={refresh} logout={logout} />}
      <LifecycleControls key={account.uid} account={account} state={access.state} onState={state => updateAccess(account.uid, state)} onLogout={async message => {
        await signOut(auth);
        setAccount(null); setAccess(null); setMode('login'); setNotice(message);
      }} />
      {feedback}
      {access.state === 'withdrawn' && <section style={panelStyle}>
        <strong>練習会アプリは退会済みです。</strong>
        <p>過去の記録・登録名は残っています。共通アカウントや大会アプリは引き続き利用できます。</p>
      </section>}
    </div>
    {access.state === 'active' && <PracticeApp key={account.uid} accountUid={account.uid} displayName={account.displayName} idToken={account.token} onAccountBlocked={() => void checkAccess(account.uid)} />}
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


function LifecycleControls({ account, state, onState, onLogout }: {
  account: Account;
  state: PracticeAccess;
  onState: (state: PracticeAccess) => void;
  onLogout: (message: string) => Promise<void>;
}) {
  const [action, setAction] = useState<'withdraw' | 'delete' | null>(null);
  const [password, setPassword] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [failed, setFailed] = useState(false);
  const [progress, setProgress] = useState('');
  const redButton = { ...buttonStyle, background: '#a52d28' };
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  async function run(task: (user: User) => Promise<void>) {
    const user = auth.currentUser;
    if (!user || user.uid !== account.uid || busy) return;
    setBusy(true); setFailed(false); setFeedback('');
    try { await task(user); }
    catch (error) { setFailed(true); setFeedback(errorMessage(error)); }
    finally { setBusy(false); setPassword(''); setConfirmed(false); setProgress(''); }
  }

  async function revokeAll() {
    if (!window.confirm('すべての端末からログアウトします。再利用にはログインが必要です。よろしいですか？')) return;
    await run(async () => {
      await accountApi(account.uid, 'logout-all', 'POST');
      await onLogout('すべての端末のログインを無効化しました。');
    });
  }

  async function withdrawOrDelete() {
    const selected = state === 'deleting' ? 'delete' : action;
    if (!selected || !password || !confirmed) return;
    await run(async user => {
      if (!user.email) throw new AccountApiError('SESSION_INVALID');
      await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
      await user.getIdToken(true);
      if (selected === 'withdraw') {
        const result = await accountApi<{ state: PracticeAccess }>(account.uid, 'withdraw', 'POST');
        if (result.state !== 'withdrawn') throw new AccountApiError('ACCOUNT_OPERATION_FAILED');
        onState('withdrawn');
        setAction(null);
        setFeedback('練習会アプリのみ退会しました。');
        return;
      }

      // An interrupted deletion is never described as completed. Resume from
      // the durable server cursor; bound each run to keep requests predictable.
      let conflicts = 0;
      for (let n = 0; n < 60; n++) {
        if (!mounted.current || auth.currentUser?.uid !== account.uid) return;
        const result = await accountApi<{ done: boolean; retry?: boolean; stage: string }>(account.uid, 'delete', 'POST');
        if (result.done) {
          // Old access codes are not usable after deletion, but remove this
          // account's saved copies on the current device as well.
          try {
            const prefix = `dart-access-${account.uid}-`;
            Object.keys(localStorage).filter(key => key.startsWith(prefix)).forEach(key => localStorage.removeItem(key));
          } catch { /* storage unavailable */ }
          await onLogout('共通アカウントを削除しました。過去の成績は匿名化して残しました。');
          return;
        }
        if (result.retry && result.stage === 'locked') {
          if (++conflicts >= 5) throw new AccountApiError('RETRY_OPERATION');
          continue;
        }
        onState('deleting');
        conflicts = result.retry ? conflicts + 1 : 0;
        if (conflicts >= 5) throw new AccountApiError('RETRY_OPERATION');
        setProgress('記録を匿名化しています。途中で中断しても再開できます。');
      }
      setFeedback('処理は途中まで保存されています。もう一度本人確認をして続行してください。');
    });
  }

  const deletion = state === 'deleting' || action === 'delete';
  const showConfirm = state === 'deleting' || action !== null;
  return <details style={panelStyle} open={state === 'deleting' || undefined}>
    <summary style={{ cursor: 'pointer', fontWeight: 'bold', color: state === 'deleting' ? '#a52d28' : '#333' }}>
      {state === 'deleting' ? '共通アカウント削除処理中' : 'ログアウト・退会・アカウント削除'}
    </summary>
    {state !== 'deleting' && <>
      <p style={{ fontSize: 13 }}>紛失端末などを含め、全端末のログインを無効にできます。</p>
      <button style={linkStyle} disabled={busy} onClick={() => void revokeAll()}>全端末からログアウト</button>
      {state === 'active' && <button style={linkStyle} disabled={busy} onClick={() => { setAction('withdraw'); setConfirmed(false); setPassword(''); }}>練習会アプリのみ退会</button>}
      <button style={redButton} disabled={busy} onClick={() => { setAction('delete'); setConfirmed(false); setPassword(''); }}>共通アカウントを削除</button>
    </>}
    {showConfirm && <section style={{ ...panelStyle, marginTop: 10 }}>
      <strong>{deletion ? (state === 'deleting' ? '削除処理の再開' : '共通アカウントの削除') : '練習会アプリのみ退会'}</strong>
      <p style={{ fontSize: 14 }}>{deletion
        ? '両アプリの共通ログインが削除され、過去記録の名前は「削除されたユーザー」になります。成績は残ります。この操作は取り消せません。'
        : '練習会アプリの利用を停止します。過去の記録と登録名は残り、大会アプリと共通アカウントには影響しません。'}</p>
      <form onSubmit={event => { event.preventDefault(); void withdrawOrDelete(); }}>
        <label>現在のパスワード<input type="password" required autoComplete="current-password" style={inputStyle} value={password} onChange={event => setPassword(event.target.value)} disabled={busy} /></label>
        <label style={{ display: 'flex', gap: 8, marginBottom: 12 }}><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} disabled={busy} />内容を確認しました。</label>
        <button type="submit" disabled={busy || !password || !confirmed} style={deletion ? redButton : buttonStyle}>{busy ? '処理中…' : deletion ? state === 'deleting' ? '削除処理を再開する' : '削除を開始する' : '退会する'}</button>
      </form>
      {state !== 'deleting' && <button style={linkStyle} disabled={busy} onClick={() => { setAction(null); setPassword(''); setConfirmed(false); }}>キャンセル</button>}
    </section>}
    {progress && <p role="status">{progress}</p>}
    {feedback && <p role={failed ? 'alert' : 'status'} style={{ color: failed ? '#b3261e' : '#176b45' }}>{feedback}</p>}
  </details>;
}
