// Writes a 3-file Supabase migrations folder (with a policy the importer must skip) for the browser e2e.
import { mkdirSync, writeFileSync } from 'node:fs';
import { shopV1, shopV2, shopV3 } from '../helpers.mjs';
import { withNames } from '../../src/core/names.js';
import { emptySchema } from '../../src/core/model.js';
import { migrationFile } from '../../src/core/sqlgen.js';

const out = process.argv[2] || 'tests/e2e/.fixture';
const S1 = withNames(shopV1()), S2 = withNames(shopV2(S1)), S3 = withNames(shopV3(S2));
const dir = `${out}/myshop/supabase/migrations`;
mkdirSync(dir, { recursive: true });
writeFileSync(`${dir}/20261101090000_init.sql`, `${migrationFile(emptySchema(), S1, 'supabase').text}\ncreate policy "own rows" on public.profiles for select using (auth.uid() = id);\n`);
writeFileSync(`${dir}/20261110090000_reviews.sql`, migrationFile(S1, S2, 'supabase').text);
writeFileSync(`${dir}/20261120090000_tidy.sql`, migrationFile(S2, S3, 'supabase').text);
console.log(dir);
