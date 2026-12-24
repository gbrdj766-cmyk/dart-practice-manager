import { auth } from './firebase';
export type PracticeAccess = 'active' | 'withdrawn' | 'deleting';

export class AccountApiError extends Error {
  code: string;
  constructor(code: string) { super(code); this.code = code; }
}

export async function accountApi<T>(uid: string, path: string, method = 'GET'): Promise<T> {
  const user = auth.currentUser;
  if (!user || user.uid !== uid) throw new AccountApiError('SESSION_INVALID');
  const token = await user.getIdToken();
  if (auth.currentUser?.uid !== uid) throw new AccountApiError('SESSION_INVALID');
  const response = await fetch('/api/account/' + path, { method, headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
  const result = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new AccountApiError(result.error || 'ACCOUNT_OPERATION_FAILED');
  return result;
}
