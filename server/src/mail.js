'use strict';
/* Outgoing email. Uses Resend's HTTPS API when RESEND_API_KEY and MAIL_FROM are set; otherwise
   messages are not delivered and are recorded as "outbox" (and printed to the console in development). */

function createMailer({ apiKey, from, log = console.log } = {}) {
  const configured = !!(apiKey && from);
  return {
    configured,
    from: configured ? from : null,
    async send({ to, subject, text, replyTo }) {
      if (!configured) {
        log(`[mail outbox] to=${to} subject=${JSON.stringify(subject)}`);
        return { status: 'outbox' };
      }
      try {
        const r = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from, to: [to], subject, text, ...(replyTo ? { reply_to: replyTo } : {}) }),
          signal: AbortSignal.timeout(15000)
        });
        if (!r.ok) {
          const j = await r.json().catch(() => ({}));
          return { status: 'failed', error: j.message || `Email service returned ${r.status}` };
        }
        return { status: 'sent' };
      } catch (e) {
        return { status: 'failed', error: 'Could not reach the email service.' };
      }
    }
  };
}

module.exports = { createMailer };
