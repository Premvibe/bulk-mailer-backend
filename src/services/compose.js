import { config } from '../config.js';
import { escapeHtml, merge, textToHtml } from '../lib/merge.js';
import { sign } from '../lib/crypto.js';
import { newMessageId } from '../lib/mime.js';
import { domainOf } from '../lib/emails.js';

export const unsubscribeUrl = (messageId) => `${config.appUrl}/u/${sign(String(messageId))}`;

/**
 * Turns a campaign + one recipient row into the fields every provider's send() takes.
 * Used by the queue and by "send a test to me", so tests look exactly like the real thing.
 */
export function composeEmail({ campaign, sender, to, row, messageId, subjectPrefix = '' }) {
  const fallbacks = campaign.fallbacks instanceof Map ? Object.fromEntries(campaign.fallbacks) : campaign.fallbacks || {};
  const unsubUrl = messageId ? unsubscribeUrl(messageId) : `${config.appUrl}/u/test`;
  const text = merge(campaign.body, row, fallbacks);
  const subject = subjectPrefix + merge(campaign.subject, row, fallbacks);
  const messageIdHeader = newMessageId(domainOf(sender.email) || 'localhost');

  if (campaign.style === 'personal') {
    // No HTML part and no List-Unsubscribe header: those are what mark mail as bulk.
    // People can still opt out with the link in the last line.
    return {
      from: sender.email,
      fromName: sender.name,
      replyTo: sender.email,
      to,
      subject,
      text: `${text}\n\n--\nIf you'd rather not get these emails, let me know or use this link: ${unsubUrl}`,
      html: null,
      unsubUrl: null,
      messageId: messageIdHeader,
    };
  }

  const footerText = `\n\n—\nDon't want these emails? Unsubscribe: ${unsubUrl}`;
  const footerHtml = `<p style="margin:2em 0 0;font-size:12px;color:#6b7280">Don't want these emails? <a href="${escapeHtml(unsubUrl)}">Unsubscribe</a></p>`;
  return {
    from: sender.email,
    fromName: sender.name,
    // Replies go back to the sending mailbox so staff see them in Gmail.
    replyTo: sender.email,
    to,
    subject,
    text: text + footerText,
    html: `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.6;color:#111">${textToHtml(text)}${footerHtml}</div>`,
    unsubUrl,
    messageId: messageIdHeader,
  };
}
