import { OAuth2Client } from 'google-auth-library';
import { config } from '../config.js';

export const callbackUrl = () => `${config.appUrl}/auth/google/callback`;
export const SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';

export function oauthClient(refreshToken) {
  const client = new OAuth2Client({
    clientId: config.google.clientId,
    clientSecret: config.google.clientSecret,
    redirectUri: callbackUrl(),
  });
  if (refreshToken) client.setCredentials({ refresh_token: refreshToken });
  return client;
}

export function authUrl({ state, forceConsent, chooseAccount, loginHint }) {
  return oauthClient().generateAuthUrl({
    access_type: 'offline', // we need a refresh token to send while the person is away
    scope: config.google.scopes,
    state,
    include_granted_scopes: true,
    // Google only returns a refresh token on the consent screen.
    // chooseAccount: connecting another mailbox, so always offer the account picker too.
    prompt: chooseAccount ? 'consent select_account' : forceConsent ? 'consent' : 'select_account',
    login_hint: loginHint || undefined,
    hd: config.allowedDomain || undefined, // pre-selects the Workspace account
  });
}

// Exchanges the code and returns the verified identity plus tokens.
export async function exchangeCode(code) {
  const client = oauthClient();
  const { tokens } = await client.getToken(code);
  const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: config.google.clientId });
  const p = ticket.getPayload();
  return {
    googleId: p.sub,
    email: p.email?.toLowerCase(),
    emailVerified: p.email_verified,
    hostedDomain: p.hd?.toLowerCase(),
    name: p.name || p.email,
    picture: p.picture,
    refreshToken: tokens.refresh_token || null,
    // Google's consent screen lets people untick "Send email on your behalf"; without it we can't send.
    canSend: String(tokens.scope || '').split(' ').includes(SEND_SCOPE),
  };
}
