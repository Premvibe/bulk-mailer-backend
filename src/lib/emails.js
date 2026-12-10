// Deliberately simple: catches typos and junk without rejecting real but unusual addresses.
const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[a-z]{2,}$/i;

export const normalizeEmail = (s) => String(s ?? '').trim().toLowerCase();
export const isValidEmail = (s) => EMAIL.test(normalizeEmail(s)) && normalizeEmail(s).length <= 254;
export const domainOf = (email) => normalizeEmail(email).split('@')[1] || '';
