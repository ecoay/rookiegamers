/** One JSON line per record on stdout. Never pass secrets in; the listener only logs ids, counts and states. */
export const log = (level, msg, fields = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), level, msg, ...fields }));
export const logger = { info: (m, f) => log('info', m, f), warn: (m, f) => log('warn', m, f), error: (m, f) => log('error', m, f) };
