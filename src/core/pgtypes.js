// Every PostgreSQL data type worth offering (PostgreSQL docs, chapter 8), plus the extension
// types Supabase users reach for. Each entry: name, group, a one-line description, search
// aliases, optional `param` (what the parentheses hold) and `ext` (extension it needs).

export const PG_TYPES = [
  // Numbers
  { name: 'smallint', group: 'Numbers', desc: 'Whole number, ±32,767 (2 bytes)', aliases: ['int2', 'short'] },
  { name: 'integer', group: 'Numbers', desc: 'Whole number, ±2.1 billion (4 bytes)', aliases: ['int', 'int4'] },
  { name: 'bigint', group: 'Numbers', desc: 'Whole number, ±9.2 quintillion (8 bytes). Use for ids and counters', aliases: ['int8', 'long'] },
  { name: 'numeric', group: 'Numbers', desc: 'Exact decimal. Use for money and quantities that must add up', aliases: ['decimal', 'money', 'price'], param: 'precision, scale', example: 'numeric(12,2)' },
  { name: 'real', group: 'Numbers', desc: 'Approximate decimal, about 6 digits (4 bytes)', aliases: ['float4', 'float'] },
  { name: 'double precision', group: 'Numbers', desc: 'Approximate decimal, about 15 digits (8 bytes)', aliases: ['float8', 'double', 'float'] },
  { name: 'money', group: 'Numbers', desc: 'Currency amount in the server locale (numeric is usually better)', aliases: ['currency'] },
  { name: 'smallserial', group: 'Numbers', desc: 'Auto-incrementing smallint (legacy; prefer identity)', aliases: ['serial2'] },
  { name: 'serial', group: 'Numbers', desc: 'Auto-incrementing integer (legacy; prefer identity)', aliases: ['serial4', 'autoincrement'] },
  { name: 'bigserial', group: 'Numbers', desc: 'Auto-incrementing bigint (legacy; prefer identity)', aliases: ['serial8', 'autoincrement'] },
  // Text
  { name: 'text', group: 'Text', desc: 'Text of any length. The usual choice in Postgres', aliases: ['string', 'str'] },
  { name: 'varchar', group: 'Text', desc: 'Text with a maximum length', aliases: ['character varying', 'string'], param: 'max length', example: 'varchar(255)' },
  { name: 'char', group: 'Text', desc: 'Fixed-length text, padded with spaces (e.g. country codes)', aliases: ['character', 'bpchar'], param: 'length', example: 'char(2)' },
  { name: 'citext', group: 'Text', desc: 'Case-insensitive text (emails, usernames)', aliases: ['email', 'case'], ext: 'citext' },
  // Date and time
  { name: 'timestamptz', group: 'Date & time', desc: 'Exact moment in time, stored in UTC. Recommended for timestamps', aliases: ['timestamp with time zone', 'datetime', 'created_at'] },
  { name: 'timestamp', group: 'Date & time', desc: 'Date and time without a time zone (wall-clock time)', aliases: ['timestamp without time zone', 'datetime'] },
  { name: 'date', group: 'Date & time', desc: 'Calendar date, no time', aliases: ['day', 'birthday'] },
  { name: 'time', group: 'Date & time', desc: 'Time of day, no date', aliases: ['time without time zone', 'clock'] },
  { name: 'timetz', group: 'Date & time', desc: 'Time of day with a time zone (rarely useful)', aliases: ['time with time zone'] },
  { name: 'interval', group: 'Date & time', desc: 'Length of time, e.g. 3 days 4 hours', aliases: ['duration', 'period'] },
  // Logic and identity
  { name: 'boolean', group: 'Logic & ids', desc: 'true or false (also NULL when unknown)', aliases: ['bool', 'flag', 'yes', 'no'] },
  { name: 'uuid', group: 'Logic & ids', desc: 'Universally unique id, e.g. default gen_random_uuid()', aliases: ['guid', 'id'] },
  // Structured
  { name: 'jsonb', group: 'JSON & structured', desc: 'JSON stored in binary form: indexable and fast. Recommended', aliases: ['json', 'object', 'document'] },
  { name: 'json', group: 'JSON & structured', desc: 'JSON stored as text, keeps key order and whitespace', aliases: ['object'] },
  { name: 'xml', group: 'JSON & structured', desc: 'XML document, checked to be well-formed', aliases: [] },
  { name: 'hstore', group: 'JSON & structured', desc: 'Flat key → value text pairs', aliases: ['map', 'dictionary'], ext: 'hstore' },
  { name: 'ltree', group: 'JSON & structured', desc: 'Tree path like Top.Science.Astronomy', aliases: ['path', 'hierarchy', 'tree'], ext: 'ltree' },
  // Binary
  { name: 'bytea', group: 'Binary & bits', desc: 'Raw bytes (small files, hashes). Prefer Storage for big files', aliases: ['blob', 'binary', 'bytes'] },
  { name: 'bit', group: 'Binary & bits', desc: 'Fixed-length string of bits', aliases: [], param: 'length', example: 'bit(8)' },
  { name: 'bit varying', group: 'Binary & bits', desc: 'Variable-length string of bits', aliases: ['varbit'], param: 'max length', example: 'bit varying(64)' },
  // Network
  { name: 'inet', group: 'Network', desc: 'IPv4 or IPv6 address, optionally with a subnet', aliases: ['ip', 'address'] },
  { name: 'cidr', group: 'Network', desc: 'IPv4 or IPv6 network, e.g. 10.0.0.0/8', aliases: ['subnet', 'network'] },
  { name: 'macaddr', group: 'Network', desc: 'MAC address (6 bytes)', aliases: ['mac'] },
  { name: 'macaddr8', group: 'Network', desc: 'MAC address (8 bytes, EUI-64)', aliases: ['mac'] },
  // Search
  { name: 'tsvector', group: 'Full-text search', desc: 'Searchable document for full-text search', aliases: ['search', 'fts'] },
  { name: 'tsquery', group: 'Full-text search', desc: 'Full-text search query', aliases: ['search', 'fts'] },
  // Ranges
  { name: 'int4range', group: 'Ranges', desc: 'Range of integers, e.g. [1,10)', aliases: ['range'] },
  { name: 'int8range', group: 'Ranges', desc: 'Range of bigints', aliases: ['range'] },
  { name: 'numrange', group: 'Ranges', desc: 'Range of numerics', aliases: ['range'] },
  { name: 'daterange', group: 'Ranges', desc: 'Range of dates, e.g. a booking', aliases: ['range', 'booking', 'period'] },
  { name: 'tsrange', group: 'Ranges', desc: 'Range of timestamps (no time zone)', aliases: ['range'] },
  { name: 'tstzrange', group: 'Ranges', desc: 'Range of moments in time', aliases: ['range', 'booking', 'period'] },
  // Geometry
  { name: 'point', group: 'Geometry', desc: 'Point (x, y) on a plane', aliases: ['coordinate', 'xy'] },
  { name: 'line', group: 'Geometry', desc: 'Infinite straight line on a plane, e.g. {A,B,C}', aliases: [] },
  { name: 'lseg', group: 'Geometry', desc: 'Line segment between two points', aliases: ['segment'] },
  { name: 'box', group: 'Geometry', desc: 'Rectangle given by two opposite corners', aliases: ['rectangle'] },
  { name: 'path', group: 'Geometry', desc: 'Open or closed path through several points', aliases: [] },
  { name: 'polygon', group: 'Geometry', desc: 'Closed shape with any number of corners', aliases: ['shape'] },
  { name: 'circle', group: 'Geometry', desc: 'Circle given by a centre point and radius', aliases: [] },
  { name: 'geography', group: 'Geometry', desc: 'Place on Earth (lat/long) with PostGIS', aliases: ['location', 'gps', 'latlng', 'map'], ext: 'postgis' },
  { name: 'geometry', group: 'Geometry', desc: 'Planar shape with PostGIS', aliases: ['shape', 'gis'], ext: 'postgis' },
  // AI
  { name: 'vector', group: 'AI & embeddings', desc: 'Embedding vector for similarity search (pgvector)', aliases: ['embedding', 'ai', 'ml', 'pgvector'], param: 'dimensions', example: 'vector(1536)', ext: 'vector' },
];

const base = (t) => String(t).trim().toLowerCase().replace(/(\[\])+$/, '').replace(/\(.*\)$/, '').trim();

export const typeInfo = (type) => PG_TYPES.find((x) => x.name === base(type)) || null;

/** The extension a type needs, if any (e.g. vector → "vector"). */
export const extensionFor = (type) => typeInfo(type)?.ext || null;

/**
 * Search the catalogue. Ranked: exact name, name prefix, alias, then description words.
 * `enums` (project enum names) come first when they match.
 */
export function searchTypes(query, enums = []) {
  const q = String(query || '').trim().toLowerCase().replace(/(\[\])+$/, '');
  const qb = q.replace(/\(.*$/, '').trim();
  const score = (t) => {
    if (!qb) return 1;
    if (t.name === qb) return 100;
    if (t.aliases.some((a) => a === qb)) return 90; // int8 means bigint, not int8range
    if (t.name.startsWith(qb)) return 80 - t.name.length / 100;
    if (t.aliases.some((a) => a.startsWith(qb))) return 60;
    if (t.name.includes(qb)) return 50;
    if (t.desc.toLowerCase().includes(qb)) return 20;
    return 0;
  };
  const enumHits = enums.filter((e) => !qb || e.toLowerCase().includes(qb)).map((name) => ({ name, group: 'Your enums', desc: 'Enum defined in this project', aliases: [], score: 90 }));
  const hits = PG_TYPES.map((t) => ({ ...t, score: score(t) })).filter((t) => t.score > 0);
  if (qb) hits.sort((a, b) => b.score - a.score);
  return [...enumHits, ...hits];
}
