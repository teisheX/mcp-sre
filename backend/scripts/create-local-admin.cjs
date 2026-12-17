require('dotenv').config();
const bcrypt = require('bcrypt');
const { Pool } = require('pg');

async function main() {
  const email = process.env.ADMIN_EMAIL;
  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD;
  const fullName = process.env.ADMIN_FULL_NAME || 'Administrador';

  if (!process.env.LOCAL_DATABASE_URL) throw new Error('LOCAL_DATABASE_URL não configurada.');
  if (!email || !password) throw new Error('Configure ADMIN_EMAIL e ADMIN_PASSWORD temporariamente no .env para criar o admin.');

  const pool = new Pool({ connectionString: process.env.LOCAL_DATABASE_URL });
  const hash = await bcrypt.hash(password, 12);

  await pool.query(
    `insert into public.users (email, username, full_name, role, password_hash, active)
     values ($1, $2, $3, 'admin', $4, true)
     on conflict (email) do update
       set username = excluded.username,
           full_name = excluded.full_name,
           role = 'admin',
           password_hash = excluded.password_hash,
           active = true`,
    [email, username, fullName, hash],
  );

  await pool.end();
  console.log('Administrador local criado/atualizado com sucesso. Remova ADMIN_PASSWORD do .env depois disso.');
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
