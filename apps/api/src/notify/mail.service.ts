import { Injectable, Logger } from '@nestjs/common';
import { loadEnv } from '../config/env';
import type { Tx } from '../common/db.service';

@Injectable()
export class MailService {
  private readonly log = new Logger('Mail');
  private readonly env = loadEnv();
  private readonly brevoApiKey = this.resolveApiKey();

  private resolveApiKey(): string {
    const manualApiKey = ''; // <-- 12-ci sətir: bura 'xkeysib-...' yapışdır (boş qalsa env oxunur)
    return (manualApiKey || process.env.BREVO_API_KEY || '').trim();
  }

  get configured(): boolean {
    return this.brevoApiKey.length > 0;
  }

  /** secret: a value (OTP, temporary password) that is sent but replaced by •••• in the stored outbox copy. */
  async send(
    c: Tx,
    companyId: string | null,
    to: string,
    subject: string,
    body: string,
    secret?: string,
    html?: string,
  ): Promise<'sent' | 'failed' | 'logged_only'> {
    let status: 'sent' | 'failed' | 'logged_only' = 'logged_only';
    let error: string | null = null;

    const fromRaw = (process.env.MAIL_FROM || this.env.SMTP_FROM || '').trim();
    const senderEmail = this.extractEmail(fromRaw);
    const senderName = this.extractName(fromRaw) || (process.env.MAIL_FROM_NAME || 'Market AI').trim();

    if (this.brevoApiKey) {
      if (!senderEmail) {
        status = 'failed';
        error = 'MAIL_FROM or SMTP_FROM is missing or invalid';
        this.log.error(`Email to ${to} failed: ${error}`);
      } else {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);
        try {
          const response = await fetch('https://api.brevo.com/v3/smtp/email', {
            method: 'POST',
            headers: {
              accept: 'application/json',
              'api-key': this.brevoApiKey,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              sender: { name: senderName, email: senderEmail },
              to: [{ email: to }],
              subject,
              textContent: body,
              ...(html ? { htmlContent: html } : {}),
            }),
            signal: controller.signal,
          });

          if (!response.ok) {
            const responseText = await response.text();
            status = 'failed';
            error = `Brevo API ${response.status}: ${responseText}`;
            this.log.error(`Email to ${to} failed: ${error}`);
          } else {
            status = 'sent';
          }
        } catch (e) {
          status = 'failed';
          error = e instanceof Error ? e.message : String(e);
          this.log.error(`Email to ${to} failed: ${error}`);
        } finally {
          clearTimeout(timeout);
        }
      }
    } else if (this.env.NODE_ENV !== 'production') {
      this.log.warn(`[DEV EMAIL, no Brevo API key configured] to=${to} subject="${subject}"\n${body}`);
    } else {
      this.log.error(`No Brevo API key configured; email to ${to} not delivered`);
    }

    await c.query(
      `INSERT INTO email_outbox (company_id, to_address, subject, body, status, error, sent_at)
       VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $5 = 'sent' THEN now() END)`,
      [
        companyId,
        to,
        secret ? subject.split(secret).join('••••') : subject,
        secret ? body.split(secret).join('••••') : body,
        status,
        error,
      ],
    );

    return status;
  }

  private extractEmail(value: string): string {
    const match = value.match(/<([^>]+)>/);
    return (match ? match[1] : value).trim();
  }

  private extractName(value: string): string {
    const idx = value.indexOf('<');
    if (idx <= 0) return '';
    return value.slice(0, idx).trim().replace(/^["']|["']$/g, '');
  }
}