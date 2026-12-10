// HTTP errors that routes can throw; the error middleware turns them into JSON.
export class AppError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}
export const badRequest = (msg, details) => new AppError(400, msg, details);
export const notFound = (msg = 'Not found') => new AppError(404, msg);
export const forbidden = (msg = 'Not allowed') => new AppError(403, msg);

/**
 * A failed send, labelled so the queue knows what to do:
 *  auth  – access revoked/expired: pause, ask the person to sign in again
 *  limit – the mailbox hit its daily sending limit: pause until tomorrow
 *  rate  – too fast right now: try again next tick
 *  bad   – this address/message will never work: mark failed
 *  retry – temporary problem: try again, up to MAX_ATTEMPTS
 */
export class SendError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}
export const SEND_ERROR_KINDS = ['auth', 'limit', 'rate', 'bad', 'retry'];

// Maps a Google API error to one of the labels above.
export function classifyGmailError(err) {
  const status = err?.code ?? err?.status ?? err?.response?.status;
  const data = err?.response?.data;
  const reason = data?.error?.errors?.[0]?.reason || data?.error?.status || '';
  const message = `${err?.message || ''} ${data?.error?.message || ''} ${data?.error_description || ''}`.toLowerCase();

  if (message.includes('invalid_grant') || status === 401 || reason === 'authError') return 'auth';
  if (status === 403 && /insufficient|permission|scope/.test(message + reason.toLowerCase())) return 'auth';
  if (/daily (user )?sending (quota|limit)|sending limit exceeded|dailylimitexceeded/.test(message + reason.toLowerCase())) return 'limit';
  if (status === 429 || /ratelimitexceeded|userratelimitexceeded|rate limit/.test(message + reason.toLowerCase())) return 'rate';
  if (status === 400 || /invalid to header|invalid recipient|recipient address rejected/.test(message)) return 'bad';
  return 'retry';
}
