// Internal SQLite database (the app's own storage, not a user project's
// database — see modules/projects/service.js#scanDataFiles for those).
//
// Opened once, lazily, at `userData/homelab.db`. A tiny sequential
// migration runner keeps schema changes ordered and idempotent so later
// stages can add tables without ever hand-editing a shipped schema.

import Database from 'better-sqlite3'
import { app } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'

const DB_FILENAME = 'homelab.db'

/** @type {import('better-sqlite3').Database | null} */
let dbInstance = null

/**
 * Ordered list of migrations. Each migration runs at most once, tracked
 * by name in `schema_migrations`. Keep this array append-only — never
 * edit a migration that has already shipped.
 */
const MIGRATIONS = [
  {
    name: '001_initial',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS settings (
          key   TEXT PRIMARY KEY,
          value TEXT
        );

        CREATE TABLE IF NOT EXISTS projects (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          name        TEXT NOT NULL,
          directory   TEXT NOT NULL UNIQUE,
          icon        TEXT,
          color       TEXT,
          tech        TEXT,
          port        INTEGER,
          status      TEXT NOT NULL DEFAULT 'stopped',
          created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );
      `)
    }
  },
  {
    // Stage 3: persists user-selected runnable commands per project.
    // Execution itself (Stage 4) is out of scope here — this table only
    // stores *what* could be run. `command` + `args` are always modeled
    // separately (never a single shell string) so Stage 4 can spawn via
    // execFile/spawn without ever invoking a shell.
    name: '002_project_commands',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS project_commands (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          label       TEXT NOT NULL,
          source      TEXT NOT NULL CHECK (source IN ('npm-script', 'manual')),
          script_name TEXT,
          command     TEXT NOT NULL,
          args        TEXT NOT NULL DEFAULT '[]',
          cwd         TEXT,
          env         TEXT NOT NULL DEFAULT '{}',
          enabled     INTEGER NOT NULL DEFAULT 1,
          created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );

        CREATE INDEX IF NOT EXISTS idx_project_commands_project_id
          ON project_commands(project_id);
      `)
    }
  },
  {
    // Stage 4: optional HTTP health-check URL per command. Deliberately
    // separate from process status — a running child process is not the
    // same thing as "answers HTTP requests on some port". Nullable; most
    // commands will never set this.
    name: '003_command_health_url',
    up(db) {
      db.exec(`
        ALTER TABLE project_commands ADD COLUMN health_url TEXT;
      `)
    }
  },
  {
    // Stage 6: user-configurable "action" buttons — start server, restart,
    // backup, clear temp, run tests, any custom script. `project_id` NULL
    // means a global "Quick Action" reachable without opening a project.
    // Same safety invariant as project_commands: `command` + `args` are
    // always stored separately (args as a JSON array of strings) so the
    // runner can spawn via child_process.spawn with shell:false — never a
    // concatenated shell string.
    name: '004_actions',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS actions (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id  INTEGER REFERENCES projects(id) ON DELETE CASCADE,
          name        TEXT NOT NULL,
          icon        TEXT,
          description TEXT,
          command     TEXT NOT NULL,
          args        TEXT NOT NULL DEFAULT '[]',
          cwd         TEXT,
          env         TEXT NOT NULL DEFAULT '{}',
          confirm     INTEGER NOT NULL DEFAULT 0,
          show_output INTEGER NOT NULL DEFAULT 1,
          sort_order  INTEGER NOT NULL DEFAULT 0,
          created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );

        CREATE INDEX IF NOT EXISTS idx_actions_project_id
          ON actions(project_id);
      `)
    }
  },
  {
    // Stage 6.5: user-configurable trigger -> action automations.
    // `target_type`/`target_id` reference an EXISTING safe-exec row
    // (project_commands or actions) — deliberately no hard FK since a
    // single column pair spans two tables; existence is validated by
    // the service at create/update time instead, and a target deleted
    // later is handled gracefully by the scheduler (skip + log) rather
    // than by a constraint. This table never stores a raw command: it
    // only ever points at something that already went through the
    // project_commands/actions validation path.
    name: '005_automations',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS automations (
          id                INTEGER PRIMARY KEY AUTOINCREMENT,
          name              TEXT NOT NULL,
          enabled           INTEGER NOT NULL DEFAULT 1,
          trigger_type      TEXT NOT NULL CHECK (trigger_type IN ('app-launch', 'boot', 'schedule')),
          schedule_kind     TEXT CHECK (schedule_kind IS NULL OR schedule_kind IN ('interval', 'daily')),
          interval_minutes  INTEGER,
          daily_time        TEXT,
          target_type       TEXT NOT NULL CHECK (target_type IN ('command', 'action')),
          target_id         INTEGER NOT NULL,
          last_run_at       TEXT,
          created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );

        CREATE INDEX IF NOT EXISTS idx_automations_trigger_type
          ON automations(trigger_type);
      `)
    }
  },
  {
    // Stage 10 (projmon): per-project resource-governor settings. Added
    // as columns directly on `projects` (rather than a side table)
    // because they are 1:1 with a project and this matches the existing
    // style of plain ALTER TABLE migrations (see 003_command_health_url).
    //   priority    — higher = more important/protected longer by the
    //                 governor (candidates are sorted priority ASC, so
    //                 lower-priority projects are stopped first).
    //   ram_limit_mb — nullable soft per-project RSS limit in MB; NULL
    //                 means "no soft limit configured".
    //   auto_manage — 1 means the governor is allowed to auto-stop this
    //                 project's commands; defaults to 0 (opt-in only,
    //                 never silently manages an existing project).
    name: '006_project_resource_settings',
    up(db) {
      db.exec(`
        ALTER TABLE projects ADD COLUMN priority INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE projects ADD COLUMN ram_limit_mb INTEGER;
        ALTER TABLE projects ADD COLUMN auto_manage INTEGER NOT NULL DEFAULT 0;
      `)
    }
  },
  {
    // Stage 10 (projmon): per-project monitoring history + global
    // governor settings (the latter reuse the existing `settings`
    // key/value table rather than a new table, exactly like the
    // `theme` setting in core/config.js).
    //
    // project_peaks: one row per project, all-time high-water marks.
    //   peak_rss_bytes/peak_cpu track independently (separate maxima,
    //   separate timestamps) since the highest-memory sample and the
    //   highest-CPU sample are not necessarily the same tick.
    //
    // project_daily_reports: one row per (project, day) rolled up as
    // samples arrive — see modules/projmon/sampler.js for exactly what
    // updates each field.
    name: '007_monitoring_history',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS project_peaks (
          project_id    INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
          peak_rss_bytes INTEGER,
          peak_rss_at   TEXT,
          peak_cpu      REAL,
          peak_cpu_at   TEXT,
          updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );

        CREATE TABLE IF NOT EXISTS project_daily_reports (
          project_id        INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          day                TEXT NOT NULL,
          peak_rss_bytes     INTEGER,
          peak_cpu           REAL,
          uptime_seconds     INTEGER NOT NULL DEFAULT 0,
          restarts           INTEGER NOT NULL DEFAULT 0,
          unexpected_exits   INTEGER NOT NULL DEFAULT 0,
          samples            INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (project_id, day)
        );

        CREATE INDEX IF NOT EXISTS idx_project_daily_reports_project_id
          ON project_daily_reports(project_id);
      `)

      // Seed governor default settings into the existing key/value
      // `settings` table, exactly like the legacy `theme` seeding above
      // — INSERT OR IGNORE so re-running (or a user who already set a
      // value some other way) never clobbers an existing value.
      const seedStmt = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)')
      seedStmt.run('governor.enabled', 'false')
      seedStmt.run('governor.mode', 'ask')
      seedStmt.run('governor.mem_threshold_percent', '90')
      seedStmt.run('governor.poll_ms', '2000')
    }
  },
  {
    name: "008_url_monitors",
    up(db) {
      db.exec("CREATE TABLE IF NOT EXISTS url_monitors (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, url TEXT NOT NULL, interval_seconds INTEGER NOT NULL DEFAULT 30, enabled INTEGER NOT NULL DEFAULT 1, last_status TEXT, last_checked_at TEXT, last_http_status INTEGER, last_response_ms INTEGER, last_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)");
      db.exec("CREATE TABLE IF NOT EXISTS url_monitor_events (id INTEGER PRIMARY KEY AUTOINCREMENT, monitor_id INTEGER, status TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL)");
    }
  },
  {
    // "Production mode": when on, a project's commands run from a
    // frozen deploy snapshot (see modules/deploy/service.js) instead of
    // the live, editable project directory — edits to the source folder
    // never affect what's running until the user explicitly deploys.
    // `production_db_source_path` optionally designates one of the
    // project's own .db/.sqlite/.sqlite3 files (found via the existing
    // data-file tree) as the database that gets its own frozen,
    // WAL-safe snapshot on each deploy, separate from whatever the user
    // is actively poking at in the SQLite explorer.
    name: '009_production_mode',
    up(db) {
      db.exec(`
        ALTER TABLE projects ADD COLUMN production_mode INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE projects ADD COLUMN production_db_source_path TEXT;
        ALTER TABLE projects ADD COLUMN last_deployed_at TEXT;
      `)
    }
  },
  {
    // Deploy copy filter opt-ins: by default a deploy does NOT bring
    // the project's JSON data files or SQLite databases into the
    // snapshot (data stays out unless the user explicitly accepts
    // it). package.json/package-lock.json are always copied — without
    // them the snapshot cannot run npm at all.
    name: '010_deploy_include_data_files',
    up(db) {
      db.exec(`
        ALTER TABLE projects ADD COLUMN deploy_include_json INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE projects ADD COLUMN deploy_include_sqlite INTEGER NOT NULL DEFAULT 0;
      `)
    }
  },
  {
    // Chat do Boby por projeto: histórico local, some junto com o
    // projeto. As chaves da API ficam criptografadas na tabela
    // settings, uma por provedor: chaveiro do sistema quando ele
    // existe de verdade, senão AES-256-GCM local com a chave-mestra
    // fora do banco (ver modules/agent/key-storage.js).
    name: '011_agent_chat',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS agent_messages (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          role       TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
          content    TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );
        CREATE INDEX IF NOT EXISTS idx_agent_messages_project
          ON agent_messages(project_id, id);
      `)
    }
  },
  {
    // Pastas extras do deploy: pasta irmã que o projeto referencia
    // (ex.: serverCenter serve ../siteweb). Sem ela na cópia isolada
    // o ../siteweb não resolve e a página dá Cannot GET. Cada extra
    // é copiada como irmã do snapshot (deployments/<id>/siteweb).
    name: '012_deploy_extra_folders',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS deploy_extra_folders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          source_path TEXT NOT NULL,
          name TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          UNIQUE(project_id, name)
        );
      `)
    }
  },
  {
    // Pasta irmã referenciada no código (../siteweb) entra AUTOMÁTICA
    // no deploy — réplica perfeita não pede clique. Esta tabela é só
    // o opt-out: nome que o usuário excluiu de propósito.
    name: '013_deploy_extra_folder_exclusions',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS deploy_extra_folder_exclusions (
          project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          PRIMARY KEY (project_id, name)
        );
      `)
    }
  },
  {
    // Bloqueio facial do app: pessoas cadastradas (quantas quiser).
    // Só o template numérico, criptografado no mesmo esquema da
    // chave do Boby — foto nunca é salva. PIN (hash) e liga/desliga
    // ficam na tabela settings.
    name: '014_facelock_people',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS facelock_people (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          template_enc TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );
      `)
    }
  },
  {
    // Internet nativa (túnel) por projeto: desligado por padrão,
    // inclusive projeto importado. O Home Lab só localiza a porta
    // do servidor e entrega pro cm-tunnel por dentro (API
    // programática) — usuário nunca interage com o cm-tunnel.
    // Token do domínio próprio criptografado no mesmo esquema da
    // chave do Boby (key-storage.js), nunca texto puro, nunca tela.
    name: '015_internet_tunnel',
    up(db) {
      db.exec(`
        ALTER TABLE projects ADD COLUMN internet_enabled INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE projects ADD COLUMN internet_mode TEXT NOT NULL DEFAULT 'quick';
        ALTER TABLE projects ADD COLUMN internet_domain TEXT;
        ALTER TABLE projects ADD COLUMN internet_token_enc TEXT;
        ALTER TABLE projects ADD COLUMN internet_confirmed INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE projects ADD COLUMN internet_port INTEGER;
        ALTER TABLE projects ADD COLUMN internet_ignore_own INTEGER NOT NULL DEFAULT 0;
      `)
    }
  },
  {
    // WhatsApp da Boby: números autorizados a conversar/permitir
    // pelo zap (prova por código/PIN/rosto, conforme o usuário
    // escolheu nos Ajustes). Revogável a qualquer hora. A sessão
    // do aparelho conectado mora em userData (arquivos 600), não
    // aqui; configurações whatsapp.* ficam em settings.
    name: '016_whatsapp_boby',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS whatsapp_authorized (
          jid TEXT PRIMARY KEY,
          name TEXT,
          project_id INTEGER,
          authorized_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );
      `)
    }
  }
]

function getDbPath() {
  return path.join(app.getPath('userData'), DB_FILENAME)
}

/**
 * Migrates any pre-Stage-2 JSON preferences.json into the `settings`
 * table so the theme preference survives the switch to SQLite-backed
 * storage. Safe to call repeatedly — only runs if the old file exists
 * and the setting isn't already present.
 * @param {import('better-sqlite3').Database} db
 */
async function migrateLegacyPreferences(db) {
  const legacyPath = path.join(app.getPath('userData'), 'preferences.json')
  try {
    const raw = await fs.readFile(legacyPath, 'utf-8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed.theme === 'string') {
      const existing = db.prepare('SELECT value FROM settings WHERE key = ?').get('theme')
      if (!existing) {
        db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('theme', parsed.theme)
      }
    }
    // Leave the old file in place rather than deleting user data; it's
    // harmless once migrated and ignored going forward.
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('Failed to migrate legacy preferences.json:', err)
    }
  }
}

function runMigrations(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name       TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
  `)

  const alreadyApplied = new Set(
    db.prepare('SELECT name FROM schema_migrations').all().map((row) => row.name)
  )

  const applyStmt = db.prepare('INSERT INTO schema_migrations (name) VALUES (?)')

  for (const migration of MIGRATIONS) {
    if (alreadyApplied.has(migration.name)) continue
    const run = db.transaction(() => {
      migration.up(db)
      applyStmt.run(migration.name)
    })
    run()
  }
}

/**
 * Returns the singleton database connection, opening and migrating it
 * on first use.
 * @returns {import('better-sqlite3').Database}
 */
export function getDb() {
  if (dbInstance) return dbInstance

  const dbPath = getDbPath()
  dbInstance = new Database(dbPath)
  dbInstance.pragma('journal_mode = WAL')
  dbInstance.pragma('foreign_keys = ON')

  runMigrations(dbInstance)

  return dbInstance
}

/**
 * One-time startup hook: ensures the db is open/migrated and imports any
 * legacy JSON preferences. Call once during app bootstrap.
 */
export async function initDb() {
  const db = getDb()
  await migrateLegacyPreferences(db)
  return db
}

export function closeDb() {
  if (dbInstance) {
    dbInstance.close()
    dbInstance = null
  }
}
