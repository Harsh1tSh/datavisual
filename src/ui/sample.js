// The sample project: a small Supabase shop with one saved version and a pending change,
// so a first-time visitor sees the canvas, the diff marks and the Changes panel at once.

import { newProject, newTable, newColumn, newEnum, newIndex, authUsersTable } from '../core/model.js';
import { saveVersion } from '../core/project.js';
import { autoLayout } from '../core/layout.js';

const ref = (s, table, column = 'id', onDelete = 'no action') => {
  const t = s.tables.find((x) => x.name === table);
  return { tableId: t.id, columnId: t.columns.find((c) => c.name === column).id, onDelete, onUpdate: 'no action' };
};

export function sampleProject() {
  const p = newProject('Sample shop');
  const s = p.draft;
  s.enums.push(newEnum({ name: 'order_status', values: ['pending', 'paid', 'shipped', 'refunded'] }));
  s.tables.push(authUsersTable());
  s.tables.push(newTable({ name: 'profiles', rls: true, color: 'violet', comment: 'Public profile for each signed-up user', columns: [
    { name: 'id', type: 'uuid', pk: true, nullable: false },
    { name: 'username', type: 'text', nullable: false, unique: true },
    { name: 'full_name', type: 'text' },
    { name: 'avatar_url', type: 'text' },
    { name: 'created_at', type: 'timestamptz', nullable: false, default: 'now()' },
  ] }));
  s.tables[1].columns[0].fk = ref(s, 'users', 'id', 'cascade');
  s.tables.push(newTable({ name: 'categories', rls: true, color: 'teal', columns: [
    { name: 'id', type: 'bigint', pk: true, nullable: false, identity: 'by default' },
    { name: 'name', type: 'text', nullable: false, unique: true },
    { name: 'parent_id', type: 'bigint' },
  ] }));
  s.tables[2].columns[2].fk = ref(s, 'categories', 'id', 'set null');
  s.tables.push(newTable({ name: 'products', rls: true, color: 'teal', columns: [
    { name: 'id', type: 'bigint', pk: true, nullable: false, identity: 'by default' },
    { name: 'category_id', type: 'bigint' },
    { name: 'name', type: 'text', nullable: false },
    { name: 'price', type: 'numeric(10,2)', nullable: false, default: '0' },
    { name: 'stock', type: 'integer', nullable: false, default: '0' },
    { name: 'attributes', type: 'jsonb', nullable: false, default: "'{}'" },
    { name: 'is_active', type: 'boolean', nullable: false, default: 'true' },
  ] }));
  const products = s.tables[3];
  products.columns[1].fk = ref(s, 'categories', 'id', 'set null');
  products.indexes.push(newIndex({ columnIds: [products.columns[1].id] }));
  s.tables.push(newTable({ name: 'orders', rls: true, color: 'amber', columns: [
    { name: 'id', type: 'uuid', pk: true, nullable: false, default: 'gen_random_uuid()' },
    { name: 'profile_id', type: 'uuid', nullable: false },
    { name: 'status', type: 'order_status', nullable: false, default: "'pending'" },
    { name: 'total', type: 'numeric(12,2)', nullable: false, default: '0' },
    { name: 'placed_at', type: 'timestamptz', nullable: false, default: 'now()' },
  ] }));
  const orders = s.tables[4];
  orders.columns[1].fk = ref(s, 'profiles', 'id', 'cascade');
  orders.indexes.push(newIndex({ columnIds: [orders.columns[1].id] }));
  s.tables.push(newTable({ name: 'order_items', rls: true, color: 'amber', columns: [
    { name: 'order_id', type: 'uuid', pk: true, nullable: false },
    { name: 'product_id', type: 'bigint', pk: true, nullable: false },
    { name: 'quantity', type: 'integer', nullable: false, default: '1' },
    { name: 'unit_price', type: 'numeric(10,2)', nullable: false },
  ] }));
  s.tables[5].columns[0].fk = ref(s, 'orders', 'id', 'cascade');
  s.tables[5].columns[1].fk = ref(s, 'products', 'id');
  autoLayout(s);
  saveVersion(p, 'initial_schema', new Date(Date.now() - 3 * 86400e3));

  // A pending change: reviews, plus a rename, so the diff is visible.
  const d = p.draft;
  const prof = d.tables.find((t) => t.name === 'profiles');
  prof.columns.find((c) => c.name === 'full_name').name = 'display_name';
  prof.columns.push(newColumn({ name: 'bio', type: 'text' }));
  const reviews = newTable({ name: 'reviews', rls: true, color: 'rose', columns: [
    { name: 'id', type: 'bigint', pk: true, nullable: false, identity: 'by default' },
    { name: 'product_id', type: 'bigint', nullable: false },
    { name: 'profile_id', type: 'uuid', nullable: false },
    { name: 'rating', type: 'smallint', nullable: false },
    { name: 'body', type: 'text' },
    { name: 'created_at', type: 'timestamptz', nullable: false, default: 'now()' },
  ], checks: [{ expr: 'rating between 1 and 5' }] });
  reviews.columns[1].fk = ref(d, 'products', 'id', 'cascade');
  reviews.columns[2].fk = ref(d, 'profiles', 'id', 'cascade');
  d.tables.push(reviews);
  autoLayout(d); // positions never count as changes
  return p;
}
