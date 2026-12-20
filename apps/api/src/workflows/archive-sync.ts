import { Injectable, Logger, type OnModuleInit, type OnModuleDestroy } from '@nestjs/common';
import { Pool } from 'pg';
import { Db, one, rows } from '../common/db.service';

/** Independent general DB; local append-only journal remains durable even during outages.
 * Each history entry has a stable (source_id, history_id) idempotency key.
 * Remote writes precede the local receipt; a crash between them simply retries safely.
 */
@Injectable()
export class ArchiveSync implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(ArchiveSync.name);
  private remote: Pool | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  constructor(private readonly db: Db) {}
  onModuleInit() {
    const url = process.env.ARCHIVE_DATABASE_URL?.trim();
    if (!url) return;
    if (url === process.env.DATABASE_URL?.trim()) {
      this.log.warn('ARCHIVE_DATABASE_URL must point to a separate database');
      return;
    }
    this.remote = new Pool({
      connectionString: url,
      max: 1,
      connectionTimeoutMillis: 5000,
      query_timeout: 15000,
    });
    this.timer = setInterval(() => void this.sync(), 30000);
    this.timer.unref();
    void this.sync();
  }
  private async sync() {
    const remote = this.remote;
    if (!remote || this.running) return;
    this.running = true;
    try {
      // No application API reads this database; set up its dedicated append-only history table.
      await remote.query(`CREATE TABLE IF NOT EXISTS market_product_history (
    source_id uuid NOT NULL,history_id bigint NOT NULL,company_id uuid NOT NULL,entity_type text NOT NULL,
    entity_id uuid NOT NULL,operation text NOT NULL,snapshot jsonb NOT NULL,recorded_at timestamptz NOT NULL,
    PRIMARY KEY(source_id,history_id)
   )`);
      await remote.query(
        'CREATE TABLE IF NOT EXISTS market_archive_destination(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),destination_id uuid NOT NULL DEFAULT gen_random_uuid())',
      );
      await remote.query(
        'INSERT INTO market_archive_destination(singleton) VALUES(true) ON CONFLICT DO NOTHING',
      );
      const destination = (
        await remote.query('SELECT destination_id FROM market_archive_destination')
      ).rows[0].destination_id;
      const batch = await this.db.platform(async (c) => {
        const source = await one(c, 'SELECT instance_id FROM market_archive.source_instance');
        const pending = await rows(
          c,
          `SELECT h.* FROM market_archive.product_history h
      LEFT JOIN market_archive.replication_receipts r ON r.history_id=h.id AND r.destination_id=$1 WHERE r.history_id IS NULL ORDER BY h.id LIMIT 200`,
          [destination],
        );
        return { source: source.instance_id, pending };
      });
      if (!batch.pending.length) return;
      for (const h of batch.pending) {
        await remote.query(
          `INSERT INTO market_product_history(source_id,history_id,company_id,entity_type,entity_id,operation,snapshot,recorded_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(source_id,history_id) DO NOTHING`,
          [
            batch.source,
            h.id,
            h.company_id,
            h.entity_type,
            h.entity_id,
            h.operation,
            JSON.stringify(h.snapshot),
            h.recorded_at,
          ],
        );
      }
      await this.db.platform(async (c) => {
        await c.query(
          'INSERT INTO market_archive.replication_receipts(history_id,destination_id) SELECT unnest($1::bigint[]),$2 ON CONFLICT DO NOTHING',
          [batch.pending.map((h) => h.id), destination],
        );
      });
    } catch {
      this.log.warn(
        'General archive synchronization failed; local history retained and will retry.',
      );
    } finally {
      this.running = false;
    }
  }
  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    const remote = this.remote;
    this.remote = null;
    if (remote) await remote.end();
  }
}
