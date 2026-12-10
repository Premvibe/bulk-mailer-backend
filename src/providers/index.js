import { config } from '../config.js';
import * as gmail from './gmail.js';
import * as fake from './fake.js';
import { SendError } from '../lib/errors.js';

// Picks how a sender's mail goes out. Adding SES in v1.6 = add providers/ses.js
// with the same send() and one line here.
export function providerFor(sender) {
  if (config.sendMode === 'fake') return fake;
  if (sender.provider === 'gmail') return gmail;
  return {
    send: async () => {
      throw new SendError('auth', `Provider "${sender.provider}" is not set up yet`);
    },
  };
}
