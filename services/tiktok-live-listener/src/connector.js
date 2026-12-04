// The only file that touches tiktok-live-connector, so everything else can be tested with a fake connection.
//
// tiktok-live-connector is UNOFFICIAL: it reverse engineers TikTok's webcast service, TikTok's Terms of Service
// forbid that, it can break any day, and it is AGPL-3.0-only. Its own README says it is not production ready.

/** Event names of the connector (WebcastEvent / ControlEvent in 2.5.0). A test checks them against the real enums. */
export const EV = { CHAT: 'chat', GIFT: 'gift', STREAM_END: 'streamEnd', CONNECTED: 'connected', DISCONNECTED: 'disconnected', ERROR: 'error', DECODED: 'decodedData' };

/** A connection for one streamer: { on, connect(): Promise<{ roomId }>, disconnect(): Promise<void> }. */
export async function createConnection(uniqueId, { signApiKey } = {}) {
  const { TikTokLiveConnection } = await import('tiktok-live-connector');
  return new TikTokLiveConnection(uniqueId, {
    // Skip the chat backlog that comes with the first sign response: old "!addme" lines are not new commands.
    processInitialData: false,
    ...(signApiKey ? { signApiKey } : {}),
  });
}

const nameOf = err => err?.constructor?.name ?? err?.name ?? '';
/** connect() rejects with UserOfflineError when the streamer is not live. */
export const isOfflineError = err => nameOf(err) === 'UserOfflineError' || err?.name === 'UserOfflineError';
/** The sign server asked us to slow down. */
export const isRateLimitError = err => nameOf(err) === 'SignatureRateLimitError' || err?.name === 'SignatureRateLimitError';
/** The uniqueId can never work: retrying is pointless. */
export const isFatalError = err => nameOf(err) === 'InvalidUniqueIdError' || err?.name === 'InvalidUniqueIdError';
